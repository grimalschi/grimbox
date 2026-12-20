// A-12 OAuth to a remote server: discovery, registration, PKCE, sign-in in a browser, refresh.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { startHub, mcpClient, textOf, port, sleep } from './helpers.ts';
import { startOAuthServer } from './doubles.ts';

const hub = await startHub('a12');
const remote = await startOAuthServer(port(), { accessTtlS: 2 });
after(async () => { remote.close(); await hub.cleanup(); });

// What the admin does in the browser: opens the address, presses "Allow", lands back on the hub.
async function signIn(connectionId: number): Promise<void> {
  const { authorization_url } = await hub.api.post(`/api/connections/${connectionId}/oauth/start`);
  const u = new URL(authorization_url);
  assert.equal(u.origin, new URL(remote.url).origin);
  assert.ok(u.searchParams.get('code_challenge'), 'PKCE');
  const page = await (await fetch(u)).text();
  assert.match(page, /Allow/);
  const form = new URLSearchParams([...u.searchParams]);
  const allowed = await fetch(new URL('/authorize', u), { method: 'POST', body: form, redirect: 'manual', headers: { 'Content-Type': 'application/x-www-form-urlencoded' } });
  const callback = allowed.headers.get('location')!;
  assert.ok(callback.startsWith(`${hub.url}/oauth/callback?`), 'the hub receives the result at its own address');
  const back = await fetch(callback, { redirect: 'manual' });
  assert.equal(back.status, 302);
  assert.equal(back.headers.get('location'), `/#/connections/${connectionId}`);
}

test('A-12: a connection to an OAuth remote server signs in, calls, and survives token expiry', async () => {
  await hub.setup();
  const server = await hub.api.post('/api/servers', { name: 'Weather (OAuth)', kind: 'remote', url: remote.url });
  const conn = await hub.api.post('/api/connections', { name: 'wx', server_id: server.id, values: {} });
  let detail = await hub.api.get(`/api/connections/${conn.id}`);
  assert.match(detail.error, /requires sign-in/);
  assert.equal(detail.oauth.needed, true);

  await signIn(conn.id);
  detail = await hub.api.get(`/api/connections/${conn.id}`);
  assert.equal(detail.error, null);
  assert.equal(detail.oauth.signed_in, true);
  assert.equal(detail.oauth.registered, true, 'the hub registered itself');
  assert.deepEqual(detail.tools.map((t: any) => t.name).sort(), ['convert', 'forecast']);

  await hub.api.post(`/api/connections/${conn.id}/tools/confirm`, {});
  await hub.api.post(`/api/connections/${conn.id}/tools/enable`, { enabled: true });
  const ep = await hub.api.post('/api/endpoints', { name: 'wx' });
  await hub.api.post(`/api/endpoints/${ep.id}/attachments`, { connection_id: conn.id });
  const { key } = await hub.api.post(`/api/endpoints/${ep.id}/keys`, { label: 'agent' });
  const client = await mcpClient(`${hub.url}/mcp/wx`, key);

  const r1 = await client.callTool({ name: 'wx_convert', arguments: { celsius: 100 } });
  assert.equal(textOf(r1), '212');

  await sleep(2500); // the access token has expired
  const r2 = await client.callTool({ name: 'wx_forecast', arguments: { city: 'Oslo' } });
  assert.ok(!r2.isError, textOf(r2));
  assert.ok(remote.stats.refreshes >= 1, 'the hub refreshed the token');

  // When access cannot be renewed, calls fail clearly and the connection asks for sign-in again.
  remote.revokeAll();
  await sleep(2500);
  const r3 = await client.callTool({ name: 'wx_convert', arguments: { celsius: 0 } });
  assert.ok(r3.isError);
  assert.match(textOf(r3), /sign in again/);
  detail = await hub.api.get(`/api/connections/${conn.id}`);
  assert.equal(detail.oauth.needed, true);

  await signIn(conn.id);
  const r4 = await client.callTool({ name: 'wx_convert', arguments: { celsius: 0 } });
  assert.equal(textOf(r4), '32');
  await client.close();
});
