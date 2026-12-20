// A-4 Sleep and wake: idle time, stop signal, data in /data survives.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { startHub, mcpClient, setupNotes, waitFor } from './helpers.ts';

const hub = await startHub('a04');
after(() => hub.cleanup());

test('A-4: the server sleeps after its idle time and wakes with its data', async () => {
  await hub.setup();
  const s = await setupNotes(hub, { idle_s: 2 });
  const client = await mcpClient(s.endpointUrl, s.key);
  await client.callTool({ name: 'notes_add_note', arguments: { text: 'remember me' } });
  assert.equal(hub.containers().length, 1, 'the server runs while used');

  await waitFor('the container to be gone', () => hub.containers().length === 0, 30_000);
  const conn = await hub.api.get(`/api/connections/${s.connectionId}`);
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
