// A-5 Changed and new tools stay off until the admin confirms them.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { startHub, mcpClient, setupNotes, textOf, waitFor, confirmTools, setRules } from './helpers.ts';

const hub = await startHub('a05');
after(() => hub.cleanup());

// The notes server reports other tools once this file in its data folder says so.
const variant = (connectionId: number) => path.join(hub.dataDir, 'connections', String(connectionId), 'variant');

test('A-5: a changed description and a new tool need confirmation; others keep working', async () => {
  await hub.signIn();
  const s = await setupNotes(hub);
  const client = await mcpClient(s.endpointUrl, s.key);
  const before = (await client.listTools()).tools;
  assert.ok(before.some((t) => t.name === 'notes_list_notes'));

  fs.writeFileSync(variant(s.connectionId), '2');
  await hub.op('connection_restart', { id: s.connectionId });

  const detail = await hub.op('connection_get', { id: s.connectionId });
  const list = detail.tools.find((t: any) => t.name === 'list_notes');
  assert.equal(list.definition.description, 'Lists all notes.', 'the stored definition is kept');
  assert.equal(list.pending.description, 'Lists all notes, newest last.', 'the admin can see the new one');
  const count = detail.tools.find((t: any) => t.name === 'count_notes');
  assert.ok(count && !count.confirmed && !count.enabled);

  const during = (await client.listTools()).tools.map((t) => t.name);
  assert.ok(!during.includes('notes_list_notes'), 'changed tool is not offered');
  assert.ok(!during.includes('notes_count_notes'), 'new tool is not offered');
  assert.ok(during.includes('notes_add_note'), 'other tools keep working');
  const refused = await client.callTool({ name: 'notes_list_notes', arguments: {} });
  assert.ok(refused.isError);
  const ok = await client.callTool({ name: 'notes_add_note', arguments: { text: 'still works' } });
  assert.ok(!ok.isError);

  // TL-7: a confirmation says which definitions were looked at. The server reports something else
  // in between, so nothing is confirmed until the admin has looked again.
  fs.writeFileSync(variant(s.connectionId), '1');
  await hub.op('connection_restart', { id: s.connectionId });
  await assert.rejects(hub.op('tool_confirm', { connection_id: s.connectionId, names: ['list_notes'], review: detail.review }), /409.*reported other definitions/);
  await assert.rejects(hub.op('tool_confirm', { connection_id: s.connectionId }), /400.*'review' is required/);
  fs.writeFileSync(variant(s.connectionId), '2');
  await hub.op('connection_restart', { id: s.connectionId });

  await confirmTools(hub, s.connectionId, ['list_notes']);
  let names = (await client.listTools()).tools;
  const confirmed = names.find((t) => t.name === 'notes_list_notes');
  assert.equal(confirmed?.description, 'Lists all notes, newest last.');
  assert.ok(!names.some((t) => t.name === 'notes_count_notes'), 'a new tool needs confirming and enabling');

  // TL-7: enabling is for confirmed tools, one by one or all at once.
  await assert.rejects(hub.op('tool_enable', { connection_id: s.connectionId, names: ['count_notes'] }), /Confirm count_notes first/);
  await hub.op('tool_enable', { connection_id: s.connectionId });
  assert.ok(!(await hub.op('connection_get', { id: s.connectionId })).tools.find((t: any) => t.name === 'count_notes').enabled, 'enabling all leaves an unconfirmed tool as it is');

  await confirmTools(hub, s.connectionId, ['count_notes']);
  assert.ok(!(await client.listTools()).tools.some((t) => t.name === 'notes_count_notes'), 'confirmed but not enabled');
  await hub.op('tool_enable', { connection_id: s.connectionId, names: ['count_notes'] });
  names = (await client.listTools()).tools;
  assert.ok(names.some((t) => t.name === 'notes_count_notes'));
  await client.close();
});

test('TL-5: a tool that changed while its server slept is not called by the call that wakes the server', async () => {
  const s = await setupNotes(hub, { connection: 'sleepy', endpoint: 'sleepy', idle_s: 2 });
  const client = await mcpClient(s.endpointUrl, s.key);
  assert.ok(!(await client.callTool({ name: 'sleepy_list_notes', arguments: {} })).isError);
  await waitFor('the server to sleep', async () => (await hub.op('connection_get', { id: s.connectionId })).state === 'asleep', 30_000);

  // While it sleeps the hub still offers the tool: it cannot know yet that the definition will change.
  fs.writeFileSync(variant(s.connectionId), '2');
  assert.ok((await client.listTools()).tools.some((t) => t.name === 'sleepy_list_notes'));
  const refused = await client.callTool({ name: 'sleepy_list_notes', arguments: {} });
  assert.ok(refused.isError, 'the call that woke the server is refused');
  assert.match(textOf(refused), /reports a definition the admin has not confirmed/);
  assert.ok(!(await client.listTools()).tools.some((t) => t.name === 'sleepy_list_notes'));
  await client.close();
});

test('CON-12: a duplicate has the values, tools and rules of the other connection, but not its data', async () => {
  const s = await setupNotes(hub, { connection: 'first', endpoint: 'first', values: { NOTES_TOKEN: 'made-up' } });
  await setRules(hub, s.connectionId, 'add_note', { approval: true });
  await hub.op('tool_disable', { connection_id: s.connectionId, names: ['list_notes'] });
  fs.writeFileSync(path.join(hub.dataDir, 'connections', String(s.connectionId), 'mine'), 'of the first');

  await assert.rejects(hub.op('connection_duplicate', { id: s.connectionId, name: 'first' }), /Another connection has this name/);
  const { id } = await hub.op('connection_duplicate', { id: s.connectionId, name: 'second' });
  const [first, second] = await Promise.all([s.connectionId, id].map((id) => hub.op('connection_get', { id })));
  assert.equal(second.server.id, first.server.id);
  assert.equal((await hub.op('secret_show', { kind: 'connection_value', id, name: 'NOTES_TOKEN' })).value, 'made-up');
  const known = (tools: any[]) => tools.map(({ id, connection_id, ...tool }) => tool);
  assert.deepEqual(known(second.tools), known(first.tools));
  assert.deepEqual([second.state, second.endpoints], ['asleep', []]);

  // It works by itself, with data of its own; a change of one is no change of the other.
  await hub.op('connection_update', { id, values: { NOTES_TOKEN: 'another' } });
  assert.equal((await hub.op('secret_show', { kind: 'connection_value', id: s.connectionId, name: 'NOTES_TOKEN' })).value, 'made-up');
  await hub.op('connection_restart', { id });
  assert.deepEqual(known((await hub.op('connection_get', { id })).tools), known(first.tools), 'the tools need no review');
  assert.ok(!fs.existsSync(path.join(hub.dataDir, 'connections', String(id), 'mine')));

  const own = (await hub.op('connection_list')).find((c: any) => !c.server).id;
  await assert.rejects(hub.op('connection_duplicate', { id: own, name: 'third' }), /is the hub itself/);
});
