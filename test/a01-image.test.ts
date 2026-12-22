// A-1 Image server: mcp/time from the Docker MCP Catalog, unchanged.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { startHub, mcpClient, textOf, waitFor, confirmTools } from './helpers.ts';

const hub = await startHub('a01');
after(() => hub.cleanup());

test('A-1: image server from adding to a journaled call', async () => {
  await hub.signIn();
  const server = await hub.op('server_create', { name: 'Time', kind: 'image', image: 'mcp/time' });
  const conn = await hub.op('connection_create', { name: 'time', server_id: server.id, values: {} });

  let detail = await hub.op('connection_get', { id: conn.id });
  assert.equal(detail.error, null);
  const names = detail.tools.map((t: any) => t.name).sort();
  assert.deepEqual(names, ['convert_time', 'get_current_time']);
  assert.ok(detail.tools.every((t: any) => !t.confirmed && !t.enabled && !t.available), 'tools arrive turned off');

  const ep = await hub.op('endpoint_create', { name: 'assistant' });
  await hub.op('endpoint_attach', { endpoint_id: ep.id, connection_id: conn.id });
  const { key } = await hub.op('key_issue', { endpoint_id: ep.id, label: 'Claude Code' });

  // Before review the agent sees nothing.
  const early = await mcpClient(`${hub.url}/mcp/assistant`, key);
  assert.equal((await early.listTools()).tools.length, 0);
  await early.close();

  await confirmTools(hub, conn.id);
  await hub.op('tool_enable', { connection_id: conn.id });
  detail = await hub.op('connection_get', { id: conn.id });
  assert.ok(detail.tools.every((t: any) => t.available));

  const client = await mcpClient(`${hub.url}/mcp/assistant`, key);
  const listed = (await client.listTools()).tools.map((t) => t.name).sort();
  assert.deepEqual(listed, ['time_convert_time', 'time_get_current_time']);
  const result = await client.callTool({ name: 'time_get_current_time', arguments: { timezone: 'Europe/Paris' } });
  assert.ok(!result.isError, textOf(result));
  assert.match(textOf(result), /Europe\/Paris/);
  await client.close();

  const journal = await hub.op('journal_read');
  const entry = journal.find((e: any) => e.tool === 'get_current_time');
  assert.ok(entry, 'the call is in the journal');
  assert.equal(entry.outcome, 'ok');
  assert.equal(entry.endpoint, 'assistant');
  assert.equal(entry.key_label, 'Claude Code');
  assert.equal(entry.connection, 'time');
  assert.deepEqual(entry.arguments, { timezone: 'Europe/Paris' });
  const keys = (await hub.op('endpoint_get', { id: ep.id })).keys;
  assert.ok(keys[0].last_used_at, 'the key records when it was last used');

  // J-1: arguments an agent made very long are recorded cut.
  const again = await mcpClient(`${hub.url}/mcp/assistant`, key);
  await again.callTool({ name: 'time_get_current_time', arguments: { timezone: 'x'.repeat(50_000) } });
  await again.close();
  const long = (await hub.op('journal_read'))[0];
  assert.equal(typeof long.arguments, 'string');
  assert.ok(long.arguments.length < 21_000, `kept ${long.arguments.length} characters`);
  assert.match(long.arguments, /cut; 50\d\d\d characters in all/);
  await waitFor('the container to be labelled as the hub\'s', () => hub.containers().length === 1);
});

test('EP-4, EP-6: no key, another endpoint\'s key, a revoked key and a turned-off endpoint are refused', async () => {
  const ep = (await hub.op('endpoint_list')).find((e: any) => e.name === 'assistant');
  const { id: keyId, key } = await hub.op('key_issue', { endpoint_id: ep.id, label: 'to be revoked' });
  const post = (name: string, bearer?: string) => fetch(`${hub.url}/mcp/${name}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', ...(bearer ? { Authorization: `Bearer ${bearer}` } : {}) },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
  });

  assert.equal((await post('assistant')).status, 401, 'without a key');
  assert.equal((await post('assistant', 'gbk_not-a-key')).status, 401, 'with a key the hub never issued');
  const other = await hub.op('endpoint_create', { name: 'other' });
  const otherKey = (await hub.op('key_issue', { endpoint_id: other.id, label: 'other' })).key;
  assert.equal((await post('assistant', otherKey)).status, 401, 'with the key of another endpoint');
  assert.equal((await post('assistant', key)).status, 200, 'with its own key');

  await hub.op('endpoint_update', { id: ep.id, enabled: false });
  const off = await post('assistant', key);
  assert.equal(off.status, 403);
  assert.match((await off.json()).error.message, /turned off/);
  await hub.op('endpoint_update', { id: ep.id, enabled: true });
  await (await mcpClient(`${hub.url}/mcp/assistant`, key)).close();

  await hub.op('key_revoke', { id: keyId });
  assert.equal((await post('assistant', key)).status, 401, 'with a revoked key');
});

test('EP-3: a renamed connection keeps the names of its tools on the endpoints it is attached to', async () => {
  const conn = (await hub.op('connection_list')).find((c: any) => c.name === 'time');
  const ep = (await hub.op('endpoint_list')).find((e: any) => e.name === 'assistant');
  await hub.op('connection_update', { id: conn.id, name: 'clock' });
  assert.equal((await hub.op('connection_get', { id: conn.id })).name, 'clock');

  const { key } = await hub.op('key_issue', { endpoint_id: ep.id, label: 'after the rename' });
  const client = await mcpClient(`${hub.url}/mcp/assistant`, key);
  assert.deepEqual((await client.listTools()).tools.map((t) => t.name).sort(), ['time_convert_time', 'time_get_current_time']);
  const result = await client.callTool({ name: 'time_get_current_time', arguments: { timezone: 'Europe/Paris' } });
  assert.ok(!result.isError, textOf(result));
  await client.close();
  assert.equal((await hub.op('journal_read'))[0].connection, 'clock');

  // An attachment made after the rename takes the new name.
  const second = await hub.op('endpoint_create', { name: 'second' });
  await hub.op('endpoint_attach', { endpoint_id: second.id, connection_id: conn.id });
  assert.equal((await hub.op('endpoint_get', { id: second.id })).attachments[0].prefix, 'clock_');

  // EP-1: a name has what agents accept in the name of a tool, capitals and a leading digit included.
  await hub.op('connection_update', { id: conn.id, name: '1C-Clock' });
  await assert.rejects(hub.op('connection_update', { id: conn.id, name: 'Not A Name' }), /letters, digits, _ and -/);
  // The longest name still gives a default prefix that an endpoint accepts.
  const longest = 'c'.repeat(64);
  await hub.op('connection_update', { id: conn.id, name: longest });
  const third = await hub.op('endpoint_create', { name: 'third' });
  await hub.op('endpoint_attach', { endpoint_id: third.id, connection_id: conn.id });
  assert.equal((await hub.op('endpoint_get', { id: third.id })).attachments[0].prefix, `${longest}_`);
});
