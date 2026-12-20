// A-6 Restriction by schema, A-7 restriction by code, A-8 rate limit.
import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import { startHub, mcpClient, setupNotes, setRules, textOf, sleep } from './helpers.ts';
import type { Client } from '@modelcontextprotocol/sdk/client/index.js';

const hub = await startHub('a06');
let client: Client;
let s: Awaited<ReturnType<typeof setupNotes>>;
before(async () => {
  await hub.signIn();
  s = await setupNotes(hub);
  client = await mcpClient(s.endpointUrl, s.key);
});
after(async () => { await client.close(); await hub.cleanup(); });

test('A-6: restriction by schema with a fixed value', async () => {
  await setRules(hub, s.connectionId, 'send_message', {
    rule_schema: {
      type: 'object',
      properties: {
        channel: { const: 'support' },
        text: { type: 'string', maxLength: 20, not: { pattern: '@all' } },
      },
      required: ['channel', 'text'],
      additionalProperties: false,
    },
  });
  const tool = (await client.listTools()).tools.find((t) => t.name === 'notes_send_message')!;
  assert.deepEqual(Object.keys(tool.inputSchema.properties!), ['text'], 'the agent sees the narrowed parameters, without the fixed one');
  assert.deepEqual(tool.inputSchema.required, ['text']);

  const ok = await client.callTool({ name: 'notes_send_message', arguments: { text: 'hello' } });
  assert.deepEqual(JSON.parse(textOf(ok)).received, { channel: 'support', text: 'hello' }, 'the fixed value reached the server');

  const tooLong = await client.callTool({ name: 'notes_send_message', arguments: { text: 'x'.repeat(30) } });
  assert.ok(tooLong.isError);
  assert.match(textOf(tooLong), /'text' must NOT have more than 20 characters/);

  const extra = await client.callTool({ name: 'notes_send_message', arguments: { text: 'hi', urgent: true } });
  assert.match(textOf(extra), /'urgent' is not allowed/);

  const other = await client.callTool({ name: 'notes_send_message', arguments: { text: 'hi', channel: 'general' } });
  assert.match(textOf(other), /'channel' has a fixed value and cannot be set/);

  const journal = await hub.op('journal_read', { q: 'send_message' });
  assert.ok(journal.some((e: any) => e.outcome === 'refused' && /20 characters/.test(e.reason)), 'refusals are journaled with the reason');
  // J-1: the journal keeps the arguments as the server receives them, with the fixed value.
  assert.ok(journal.some((e: any) => e.outcome === 'ok' && e.arguments.channel === 'support'));

  // A schema that is not valid is refused when it is set, not when a call arrives.
  await assert.rejects(setRules(hub, s.connectionId, 'send_message', { rule_schema: { type: 'no-such-type' } }), /not a valid JSON Schema/);
});

test('A-7: restriction by code', async () => {
  // CODE-9: the code returns its result with `return`.
  await setRules(hub, s.connectionId, 'add_note', {
    rule_code: [
      'if "password" in arguments["text"].lower():',
      '    return "Notes must not contain passwords."',
    ].join('\n'),
  });
  const refused = await client.callTool({ name: 'notes_add_note', arguments: { text: 'My password is hunter2' } });
  assert.ok(refused.isError);
  assert.equal(textOf(refused), 'Notes must not contain passwords.');
  const ok = await client.callTool({ name: 'notes_add_note', arguments: { text: 'buy milk' } });
  assert.ok(!ok.isError);

  // Code that fails or runs into its limit refuses the call.
  await setRules(hub, s.connectionId, 'add_note', { rule_code: 'while True:\n    pass' });
  const started = Date.now();
  const looping = await client.callTool({ name: 'notes_add_note', arguments: { text: 'x' } });
  assert.ok(looping.isError);
  assert.match(textOf(looping), /restriction code .* failed \(TimeoutError/);
  assert.ok(Date.now() - started < 6000);
  await setRules(hub, s.connectionId, 'add_note', { rule_code: null });
});

test('A-8: rate limit', async () => {
  await setRules(hub, s.connectionId, 'token_status', { rate_count: 2, rate_period_s: 3 });
  const call = () => client.callTool({ name: 'notes_token_status', arguments: {} });
  assert.ok(!(await call()).isError);
  assert.ok(!(await call()).isError);
  const third = await call();
  assert.ok(third.isError);
  assert.match(textOf(third), /limited to 2 calls per 3 seconds/);
  await sleep(3100);
  assert.ok(!(await call()).isError, 'allowed again after the period');
});

test('R-1: setting one rule leaves the others as they are', async () => {
  await setRules(hub, s.connectionId, 'token_status', { approval: true });
  const tool = (await hub.op('connection_get', { id: s.connectionId })).tools.find((t: any) => t.name === 'token_status');
  assert.equal(tool.rate_count, 2, 'the rate limit set before is still there');
  assert.equal(tool.approval, true);
  await setRules(hub, s.connectionId, 'token_status', { approval: false, rate_count: null });
});
