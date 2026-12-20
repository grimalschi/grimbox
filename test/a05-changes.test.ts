// A-5 Changed and new tools stay off until the admin confirms them.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { startHub, mcpClient, setupNotes } from './helpers.ts';

const hub = await startHub('a05');
after(() => hub.cleanup());

test('A-5: a changed description and a new tool need confirmation; others keep working', async () => {
  await hub.setup();
  const s = await setupNotes(hub);
  const client = await mcpClient(s.endpointUrl, s.key);
  const before = (await client.listTools()).tools;
  assert.ok(before.some((t) => t.name === 'notes_list_notes'));

  // The server starts reporting something else (here: after a file in its data folder changes).
  fs.writeFileSync(path.join(hub.dataDir, 'connections', String(s.connectionId), 'variant'), '2');
  await hub.api.post(`/api/connections/${s.connectionId}/start`);

  const detail = await hub.api.get(`/api/connections/${s.connectionId}`);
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

  await hub.api.post(`/api/connections/${s.connectionId}/tools/confirm`, { names: ['list_notes'] });
  let names = (await client.listTools()).tools;
  const confirmed = names.find((t) => t.name === 'notes_list_notes');
  assert.equal(confirmed?.description, 'Lists all notes, newest last.');
  assert.ok(!names.some((t) => t.name === 'notes_count_notes'), 'a new tool needs confirming and enabling');

  await hub.api.post(`/api/connections/${s.connectionId}/tools/confirm`, { names: ['count_notes'] });
  assert.ok(!(await client.listTools()).tools.some((t) => t.name === 'notes_count_notes'), 'confirmed but not enabled');
  await hub.api.post(`/api/connections/${s.connectionId}/tools/enable`, { names: ['count_notes'], enabled: true });
  names = (await client.listTools()).tools;
  assert.ok(names.some((t) => t.name === 'notes_count_notes'));
  await client.close();
});
