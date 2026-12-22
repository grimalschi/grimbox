// A-4 Sleep and wake: idle time, stop signal, data in /data survives.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { startHub, mcpClient, setupNotes, waitFor } from './helpers.ts';

const hub = await startHub('a04');
after(() => hub.cleanup());

test('A-4: the server sleeps after its idle time and wakes with its data', async () => {
  await hub.signIn();
  const s = await setupNotes(hub, { idle_s: 2 });
  const client = await mcpClient(s.endpointUrl, s.key);
  await client.callTool({ name: 'notes_add_note', arguments: { text: 'remember me' } });
  assert.equal(hub.containers().length, 1, 'the server runs while used');

  await waitFor('the container to be gone', () => hub.containers().length === 0, 30_000);
  const conn = await hub.op('connection_get', { id: s.connectionId });
  assert.equal(conn.state, 'asleep');
  const folder = path.join(hub.dataDir, 'connections', String(s.connectionId));
  const marker = fs.readFileSync(path.join(folder, 'last-stop.txt'), 'utf8');
  assert.match(marker, /Saved 1 notes on SIGTERM/, 'the server was given the chance to save');

  // The next call brings it back, with the data.
  const r = await client.callTool({ name: 'notes_list_notes', arguments: {} });
  assert.deepEqual(r.structuredContent, { notes: ['remember me'] });
  assert.equal(hub.containers().length, 1);
  await client.close();
});

test('RUN-3: a server that does not handle the stop signal is stopped at once all the same', async () => {
  // mcp/time runs its server as the first process of the container and installs no handler for the stop signal.
  const server = await hub.op('server_create', { name: 'Time', kind: 'image', image: 'mcp/time', stop_s: 20 });
  const conn = await hub.op('connection_create', { name: 'time', server_id: server.id, values: {} });
  assert.equal(conn.error, null);
  const runs = () => hub.containers().includes(`${hub.prefix}conn-${conn.id}`);
  assert.ok(runs());
  const started = Date.now();
  await hub.op('connection_remove', { id: conn.id });
  assert.ok(Date.now() - started < 5000, `stopping took ${Date.now() - started} ms, far less than the stop time of 20 s`);
  assert.ok(!runs());
});
