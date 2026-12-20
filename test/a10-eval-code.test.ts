// A-10 eval_code: combining tools, approval inside code, refusals as exceptions, the time limit.
import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import { startHub, mcpClient, setupNotes, textOf, toolId, waitFor } from './helpers.ts';
import type { Client } from '@modelcontextprotocol/sdk/client/index.js';

const hub = await startHub('a10');
let client: Client;
let s: Awaited<ReturnType<typeof setupNotes>>;
before(async () => {
  await hub.setup();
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

  const entry = (await hub.api.get('/api/journal?q=eval_code')).find((e: any) => e.tool === 'eval_code');
  const detail = await hub.api.get(`/api/journal/${entry.id}`);
  assert.match(detail.code, /notes_list_notes/, 'the source is recorded');
  assert.deepEqual(detail.children.map((c: any) => c.tool), ['add_note', 'add_note', 'list_notes', 'token_status'], 'with the calls it made');
});

test('A-10: a call that requires approval waits, then the code continues', async () => {
  const id = await toolId(hub, s.connectionId, 'send_message');
  await hub.api.put(`/api/tools/${id}/rules`, { approval: true });
  const pending = run('r = await notes_send_message(channel="ops", text="deploy?")\n["after approval", r["received"]["text"]]');
  const req = await waitFor('a waiting request', async () => (await hub.api.get('/api/approvals'))[0]);
  await new Promise((r) => setTimeout(r, 1500)); // waiting does not count against the time limit
  await fetch(req.approve_url, { method: 'POST' });
  const { r, out } = await pending;
  assert.ok(!r.isError, textOf(r));
  assert.deepEqual(out.result, ['after approval', 'deploy?']);
});

test('A-10: a refused call raises an error the code handles', async () => {
  const id = await toolId(hub, s.connectionId, 'add_note');
  await hub.api.put(`/api/tools/${id}/rules`, { rule_code: '"No more notes today." if "secret" in arguments["text"] else None' });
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

test('A-10: the time limit stops a loop that never ends', async () => {
  const started = Date.now();
  const { r } = await run('n = 0\nwhile True:\n    n += 1');
  const took = Date.now() - started;
  assert.ok(r.isError);
  assert.match(textOf(r), /TimeoutError/);
  assert.ok(took >= 29_000 && took < 40_000, `took ${took} ms`);
});

test('A-10: code has no access to the network or the environment', async () => {
  const { r } = await run('import os\nos.environ');
  assert.ok(r.isError);
  const { r: r2 } = await run('import socket');
  assert.ok(r2.isError);
});
