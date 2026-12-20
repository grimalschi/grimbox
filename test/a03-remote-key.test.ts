// A-3 Remote server with a key in a header (SRV-5, SRV-7, OA-5).
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { startHub, mcpClient, port, confirmTools } from './helpers.ts';
import { startKeyServer } from './doubles.ts';

const hub = await startHub('a03');
const remote = await startKeyServer(port(), 'remote-secret-123');
after(async () => { remote.close(); await hub.cleanup(); });

test('A-3: remote server that expects a secret in a header', async () => {
  await hub.signIn();
  const server = await hub.op('server_create', {
    name: 'Weather', kind: 'remote', url: remote.url,
    headers: [{ name: 'X-Api-Key', value: '${API_KEY}' }],
    fields: [{ name: 'API_KEY', description: 'Key of the weather service', secret: true, required: true }],
  });

  // A wrong key: the connection is kept, marked failed with the reason (CON-3).
  const conn = await hub.op('connection_create', { name: 'weather', server_id: server.id, values: { API_KEY: 'wrong' } });
  assert.ok(conn.error, 'marked as failed');
  assert.ok((await hub.op('connection_get', { id: conn.id })).error);

  // Correct the value and try again (CON-10).
  await hub.op('connection_update', { id: conn.id, values: { API_KEY: 'remote-secret-123' } });
  const detail = await hub.op('connection_restart', { id: conn.id });
  assert.equal(detail.error, null);
  assert.deepEqual(detail.tools.map((t: any) => t.name).sort(), ['convert', 'forecast']);

  // AD-11: operations return a mask in place of a secret; one operation shows it, and the admin can see it again (CON-2).
  assert.equal(detail.values.API_KEY, '********');
  assert.equal((await hub.op('secret_show', { kind: 'connection_value', id: conn.id, name: 'API_KEY' })).value, 'remote-secret-123');
  // Sending the mask back keeps the stored secret.
  await hub.op('connection_update', { id: conn.id, values: { API_KEY: '********' } });
  assert.equal((await hub.op('secret_show', { kind: 'connection_value', id: conn.id, name: 'API_KEY' })).value, 'remote-secret-123');

  await confirmTools(hub, conn.id);
  await hub.op('tool_enable', { connection_id: conn.id });
  const ep = await hub.op('endpoint_create', { name: 'remote' });
  await hub.op('endpoint_attach', { endpoint_id: ep.id, connection_id: conn.id, prefix: 'wx_' });
  const { key } = await hub.op('key_issue', { endpoint_id: ep.id, label: 'agent' });

  const client = await mcpClient(`${hub.url}/mcp/remote`, key);
  const tools = (await client.listTools()).tools;
  assert.deepEqual(tools.map((t) => t.name).sort(), ['wx_convert', 'wx_forecast']);
  assert.ok(!JSON.stringify(tools).includes('remote-secret-123'));
  const r = await client.callTool({ name: 'wx_forecast', arguments: { city: 'Lyon' } });
  assert.equal((r.structuredContent as any).city, 'Lyon');
  await client.close();
  assert.ok(remote.seenKeys.includes('remote-secret-123'), 'the hub sent the secret in the header');

  const journal = await hub.op('journal_read');
  assert.ok(journal.some((e: any) => e.tool === 'forecast' && e.outcome === 'ok' && e.connection === 'weather'));

  // EP-3: attaching a connection under a prefix that makes two tools share a name is refused.
  await hub.op('endpoint_prefix_set', { endpoint_id: ep.id, connection_id: conn.id, prefix: 'x' });
  const server2 = await hub.op('server_create', { name: 'Weather 2', kind: 'remote', url: remote.url, headers: [{ name: 'X-Api-Key', value: 'remote-secret-123' }] });
  const c2 = await hub.op('connection_create', { name: 'weather2', server_id: server2.id, values: {} });
  await assert.rejects(hub.op('endpoint_attach', { endpoint_id: ep.id, connection_id: c2.id, prefix: 'x' }), /Two tools would be named xconvert/);
});
