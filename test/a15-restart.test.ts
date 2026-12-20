// A-15 Restart: configuration survives; no container of the earlier run is left behind.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { startHub, mcpClient, setupNotes, textOf, toolId, waitFor } from './helpers.ts';

const hub = await startHub('a15');
after(() => hub.cleanup());

test('A-15: after an abrupt stop and a start, everything is there and leftovers are removed', async () => {
  await hub.setup();
  const s = await setupNotes(hub);
  const id = await toolId(hub, s.connectionId, 'send_message');
  await hub.api.put(`/api/tools/${id}/rules`, { rate_count: 30, rate_period_s: 3600, approval: true });
  await hub.api.put('/api/settings', { journal_days: 30, approval_wait_s: 600 });

  let client = await mcpClient(s.endpointUrl, s.key);
  await client.callTool({ name: 'notes_add_note', arguments: { text: 'before restart' } });
  const pending = client.callTool({ name: 'notes_send_message', arguments: { channel: 'a', text: 'b' } }).catch((e) => e);
  await waitFor('a waiting request', async () => (await hub.api.get('/api/approvals')).length === 1);
  assert.equal(hub.containers().length, 1);

  await hub.kill(); // nothing gets cleaned up
  void pending;
  assert.equal(hub.containers().length, 1, 'the container outlived the hub');

  await hub.start();
  assert.match(hub.output(), /removed 1 container\(s\) left from an earlier run/);
  assert.equal(hub.containers().length, 0, 'no container from the earlier run');

  await hub.setup(); // signs in with the same password
  const conn = await hub.api.get(`/api/connections/${s.connectionId}`);
  const tool = conn.tools.find((t: any) => t.name === 'send_message');
  assert.equal(tool.approval, true);
  assert.equal(tool.rate_count, 30);
  assert.ok(conn.tools.every((t: any) => t.available));
  const settings = await hub.api.get('/api/settings');
  assert.equal(settings.journal_days, 30);
  assert.equal((await hub.api.get('/api/approvals')).length, 0, 'waiting requests were cancelled (AP-10)');
  const journal = await hub.api.get('/api/journal?q=send_message');
  assert.equal(journal[0].approval, 'cancelled');

  client = await mcpClient(s.endpointUrl, s.key);
  const r = await client.callTool({ name: 'notes_add_note', arguments: { text: 'after restart' } });
  assert.ok(!r.isError, textOf(r));
  assert.equal(hub.containers().length, 1);

  // A graceful stop stops the servers the hub started.
  await hub.stop();
  assert.equal(hub.containers().length, 0, 'stopping the hub stops its servers');
  await hub.start();
  await hub.setup();
  assert.equal((await hub.api.get('/api/endpoints')).length, 1);
});
