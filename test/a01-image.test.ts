// A-1 Image server: mcp/time from the Docker MCP Catalog, unchanged.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { startHub, mcpClient, textOf, waitFor } from './helpers.ts';

const hub = await startHub('a01');
after(() => hub.cleanup());

test('A-1: image server from adding to a journaled call', async () => {
  await hub.setup();
  const server = await hub.api.post('/api/servers', { name: 'Time', kind: 'image', image: 'mcp/time' });
  const conn = await hub.api.post('/api/connections', { name: 'time', server_id: server.id, values: {} });

  let detail = await hub.api.get(`/api/connections/${conn.id}`);
  assert.equal(detail.error, null);
  const names = detail.tools.map((t: any) => t.name).sort();
  assert.deepEqual(names, ['convert_time', 'get_current_time']);
  assert.ok(detail.tools.every((t: any) => !t.confirmed && !t.enabled && !t.available), 'tools arrive turned off');

  const ep = await hub.api.post('/api/endpoints', { name: 'assistant' });
  await hub.api.post(`/api/endpoints/${ep.id}/attachments`, { connection_id: conn.id });
  const { key } = await hub.api.post(`/api/endpoints/${ep.id}/keys`, { label: 'Claude Code' });

  // Before review the agent sees nothing.
  const early = await mcpClient(`${hub.url}/mcp/assistant`, key);
  assert.equal((await early.listTools()).tools.length, 0);
  await early.close();

  await hub.api.post(`/api/connections/${conn.id}/tools/confirm`, {});
  await hub.api.post(`/api/connections/${conn.id}/tools/enable`, { enabled: true });
  detail = await hub.api.get(`/api/connections/${conn.id}`);
  assert.ok(detail.tools.every((t: any) => t.available));

  const client = await mcpClient(`${hub.url}/mcp/assistant`, key);
  const listed = (await client.listTools()).tools.map((t) => t.name).sort();
  assert.deepEqual(listed, ['time_convert_time', 'time_get_current_time']);
  const result = await client.callTool({ name: 'time_get_current_time', arguments: { timezone: 'Europe/Paris' } });
  assert.ok(!result.isError, textOf(result));
  assert.match(textOf(result), /Europe\/Paris/);
  await client.close();

  // Without a key nothing works.
  const res = await fetch(`${hub.url}/mcp/assistant`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
  assert.equal(res.status, 401);

  const journal = await hub.api.get('/api/journal');
  const entry = journal.find((e: any) => e.tool === 'get_current_time');
  assert.ok(entry, 'the call is in the journal');
  assert.equal(entry.outcome, 'ok');
  assert.equal(entry.endpoint, 'assistant');
  assert.equal(entry.key_label, 'Claude Code');
  assert.equal(entry.connection, 'time');
  assert.deepEqual(entry.arguments, { timezone: 'Europe/Paris' });
  const keys = (await hub.api.get(`/api/endpoints/${ep.id}`)).keys;
  assert.ok(keys[0].last_used_at, 'the key records when it was last used');
  await waitFor('container labelled', () => hub.containers().length === 1);

  // EP-6: an endpoint that is turned off refuses; EP-4: a revoked key stops working.
  await hub.api.put(`/api/endpoints/${ep.id}`, { enabled: false });
  await assert.rejects(mcpClient(`${hub.url}/mcp/assistant`, key), /turned off/);
  await hub.api.put(`/api/endpoints/${ep.id}`, { enabled: true });
  const again = await mcpClient(`${hub.url}/mcp/assistant`, key);
  await again.close();
  await hub.api.del(`/api/keys/${keys[0].id}`);
  await assert.rejects(mcpClient(`${hub.url}/mcp/assistant`, key), /401|required/);
});
