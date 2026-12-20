// A-3 Remote server with a key in a header (SRV-5, SRV-7, OA-5).
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { startHub, mcpClient, port } from './helpers.ts';
import { startKeyServer } from './doubles.ts';

const hub = await startHub('a03');
const remote = await startKeyServer(port(), 'remote-secret-123');
after(async () => { remote.close(); await hub.cleanup(); });

test('A-3: remote server that expects a secret in a header', async () => {
  await hub.setup();
  const server = await hub.api.post('/api/servers', {
    name: 'Weather', kind: 'remote', url: remote.url,
    headers: [{ name: 'X-Api-Key', value: '${API_KEY}' }],
    fields: [{ name: 'API_KEY', description: 'Key of the weather service', secret: true, required: true }],
  });

  // A wrong key: the connection is kept, marked failed with the reason (CON-3).
  const conn = await hub.api.post('/api/connections', { name: 'weather', server_id: server.id, values: { API_KEY: 'wrong' } });
  let detail = await hub.api.get(`/api/connections/${conn.id}`);
  assert.ok(detail.error, 'marked as failed');

  // Correct the value and try again.
  await hub.api.put(`/api/connections/${conn.id}`, { values: { API_KEY: 'remote-secret-123' } });
  detail = await hub.api.post(`/api/connections/${conn.id}/start`);
  assert.equal(detail.error, null);
  assert.deepEqual(detail.tools.map((t: any) => t.name).sort(), ['convert', 'forecast']);
  assert.equal(detail.values.API_KEY, 'remote-secret-123', 'the admin can see the secret again');

  await hub.api.post(`/api/connections/${conn.id}/tools/confirm`, {});
  await hub.api.post(`/api/connections/${conn.id}/tools/enable`, { enabled: true });
  const ep = await hub.api.post('/api/endpoints', { name: 'remote' });
  await hub.api.post(`/api/endpoints/${ep.id}/attachments`, { connection_id: conn.id, prefix: 'wx_' });
  const { key } = await hub.api.post(`/api/endpoints/${ep.id}/keys`, { label: 'agent' });

  const client = await mcpClient(`${hub.url}/mcp/remote`, key);
  const tools = (await client.listTools()).tools;
  assert.deepEqual(tools.map((t) => t.name).sort(), ['wx_convert', 'wx_forecast']);
  assert.ok(!JSON.stringify(tools).includes('remote-secret-123'));
  const r = await client.callTool({ name: 'wx_forecast', arguments: { city: 'Lyon' } });
  assert.equal((r.structuredContent as any).city, 'Lyon');
  await client.close();
  assert.ok(remote.seenKeys.includes('remote-secret-123'), 'the hub sent the secret in the header');

  const journal = await hub.api.get('/api/journal');
  assert.ok(journal.some((e: any) => e.tool === 'forecast' && e.outcome === 'ok' && e.connection === 'weather'));

  // Changing the prefix to one that collides is refused (EP-3).
  await assert.rejects(hub.api.put(`/api/endpoints/${ep.id}/attachments/${conn.id}`, { prefix: 'x' }).then(async () => {
    const server2 = await hub.api.post('/api/servers', { name: 'Weather 2', kind: 'remote', url: remote.url, headers: [{ name: 'X-Api-Key', value: 'remote-secret-123' }] });
    const c2 = await hub.api.post('/api/connections', { name: 'weather2', server_id: server2.id, values: {} });
    await hub.api.post(`/api/endpoints/${ep.id}/attachments`, { connection_id: c2.id, prefix: 'x' });
  }), /Two tools would be named xconvert/);
});
