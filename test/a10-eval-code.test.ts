// A-10 eval_code: combining tools, approval inside code, refusals as exceptions, the limits.
import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import { startHub, mcpClient, setupNotes, setRules, textOf, waitFor, approvalAddresses } from './helpers.ts';
import type { Client } from '@modelcontextprotocol/sdk/client/index.js';

const hub = await startHub('a10');
let client: Client;
let s: Awaited<ReturnType<typeof setupNotes>>;
before(async () => {
  await hub.signIn();
  s = await setupNotes(hub, { evalCode: true });
  client = await mcpClient(s.endpointUrl, s.key);
});
after(async () => { await client.close(); await hub.cleanup(); });

const run = async (code: string) => {
  const r = await client.callTool({ name: 'eval_code', arguments: { code } }, undefined, { timeout: 120_000 });
  return { r, out: r.structuredContent as any };
};

test('A-10: eval_code is offered next to the ordinary tools', async () => {
  const names = (await client.listTools()).tools.map((t) => t.name);
  assert.ok(names.includes('eval_code'));
  assert.ok(names.includes('notes_add_note'));
});

test('J-1: a run that is refused before any code runs is recorded', async () => {
  const r = await client.callTool({ name: 'eval_code', arguments: { code: 42 } });
  assert.ok(r.isError);
  assert.match(textOf(r), /'code' must be a text/);
  const entry = (await hub.op('journal_read', { q: 'eval_code' }))[0];
  assert.equal(entry.outcome, 'refused');
  assert.deepEqual(entry.arguments, { code: 42 });
});

test('A-10: code calls two tools and combines their results', async () => {
  const { r, out } = await run([
    'await notes_add_note(text="first")',
    'await notes_add_note(text="second")',
    'listed = await notes_list_notes()',
    'status = await notes_token_status()',
    'print("notes:", len(listed["notes"]))',
    '{"notes": listed["notes"], "status": status, "count": len(listed["notes"])}',
  ].join('\n'));
  assert.ok(!r.isError, textOf(r));
  assert.deepEqual(out.result, { notes: ['first', 'second'], status: 'The token is not set.', count: 2 });
  assert.equal(out.printed, 'notes: 2\n');

  const entry = (await hub.op('journal_read', { q: 'eval_code' })).find((e: any) => e.tool === 'eval_code');
  const detail = await hub.op('journal_get', { id: entry.id });
  assert.match(detail.code, /notes_list_notes/, 'the source is recorded');
  assert.deepEqual(detail.children.map((c: any) => c.tool), ['add_note', 'add_note', 'list_notes', 'token_status'], 'with the calls it made');
});

test('CODE-9: the result is what the code returns', async () => {
  const { r, out } = await run([
    'listed = await notes_list_notes()',
    'if len(listed["notes"]) >= 2:',
    '    return "enough notes"',
    '"never reached"',
  ].join('\n'));
  assert.ok(!r.isError, textOf(r));
  assert.equal(out.result, 'enough notes');
});

test('A-10: a call that requires approval waits, then the code continues', async () => {
  await setRules(hub, s.connectionId, 'send_message', { approval: true });
  const pending = run('r = await notes_send_message(channel="ops", text="deploy?")\n["after approval", r["received"]["text"]]');
  const req = await waitFor('a waiting request', async () => (await hub.op('approval_list')).waiting[0]);
  await new Promise((r) => setTimeout(r, 1500)); // waiting does not count against the time limit
  await fetch((await approvalAddresses(hub, req.id)).approve_url, { method: 'POST' });
  const { r, out } = await pending;
  assert.ok(!r.isError, textOf(r));
  assert.deepEqual(out.result, ['after approval', 'deploy?']);
});

test('A-10: a refused call raises an error the code handles', async () => {
  await setRules(hub, s.connectionId, 'add_note', { rule_code: 'if "secret" in arguments["text"]:\n    return "No more notes today."' });
  const { r, out } = await run([
    'try:',
    '    await notes_add_note(text="a secret")',
    '    outcome = "not refused"',
    'except PermissionError as e:',
    '    outcome = "handled: " + str(e)',
    'try:',
    '    await notes_fail()',
    'except RuntimeError as e:',
    '    outcome2 = "tool error: " + str(e)',
    '[outcome, outcome2]',
  ].join('\n'));
  assert.ok(!r.isError, textOf(r));
  assert.deepEqual(out.result, ['handled: No more notes today.', 'tool error: Something went wrong inside the server.']);
});

test('CODE-2: a tool call beyond the 50th raises PermissionError', async () => {
  const { r, out } = await run([
    'made = 0',
    'try:',
    '    for i in range(60):',
    '        await notes_token_status()',
    '        made += 1',
    'except PermissionError as e:',
    '    return [made, str(e)]',
    '"no limit"',
  ].join('\n'));
  assert.ok(!r.isError, textOf(r));
  assert.equal(out.result[0], 50);
  assert.match(out.result[1], /at most 50 tool calls/);
});

test('A-10: the time limit stops a loop that never ends', async () => {
  const started = Date.now();
  const { r } = await run('n = 0\nwhile True:\n    n += 1');
  const took = Date.now() - started;
  assert.ok(r.isError);
  assert.match(textOf(r), /TimeoutError/);
  assert.ok(took >= 29_000 && took < 40_000, `took ${took} ms`);
});

test('CODE-1: runs of eval_code that wait do not hold up the restrictions of other calls', async () => {
  // More runs than eval_code has workers, all waiting for an approval.
  await setRules(hub, s.connectionId, 'add_note', { rule_code: 'if "blocked" in arguments["text"]:\n    return "Blocked."' });
  const held = Array.from({ length: 9 }, () => run('await notes_send_message(channel="ops", text="waiting")'));
  await waitFor('the runs to wait', async () => (await hub.op('approval_list')).waiting.length >= 8);
  const started = Date.now();
  const refused = await client.callTool({ name: 'notes_add_note', arguments: { text: 'blocked by code' } });
  assert.equal(textOf(refused), 'Blocked.');
  assert.ok(Date.now() - started < 5000, 'the restriction ran although every worker of eval_code is taken');
  for (;;) {
    const list = (await hub.op('approval_list')).waiting;
    if (!list.length && (await Promise.race([Promise.all(held).then(() => true), new Promise((r) => setTimeout(() => r(false), 300))]))) break;
    for (const a of list) await hub.op('approval_decide', { id: a.id, decision: 'reject' });
  }
});

test('A-10: code has no access to the network or the environment', async () => {
  const { r } = await run('import os\nos.environ');
  assert.ok(r.isError);
  const { r: r2 } = await run('import socket');
  assert.ok(r2.isError);
});
