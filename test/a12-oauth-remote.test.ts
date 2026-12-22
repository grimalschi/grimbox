// A-12 OAuth to a remote server: discovery, registration, PKCE, sign-in in a browser, refresh.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { startHub, mcpClient, textOf, port, sleep, confirmTools } from './helpers.ts';
import { startOAuthServer, startSessionServer } from './doubles.ts';

const hub = await startHub('a12');
const remote = await startOAuthServer(port(), { accessTtlS: 2 });
const keeper = await startSessionServer(port());
after(async () => { remote.close(); keeper.close(); await hub.cleanup(); });

// What the admin does in the browser with the address the hub gave: opens it, presses "Allow", lands back on the hub.
async function allow(authorizationUrl: string, connectionId: number): Promise<void> {
  const u = new URL(authorizationUrl);
  assert.equal(u.origin, new URL(remote.url).origin);
  assert.ok(u.searchParams.get('code_challenge'), 'PKCE');
  const page = await (await fetch(u)).text();
  assert.match(page, /Allow/);
  const allowed = await fetch(new URL('/authorize', u), {
    method: 'POST', body: new URLSearchParams([...u.searchParams]), redirect: 'manual', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
  });
  const callback = allowed.headers.get('location')!;
  assert.ok(callback.startsWith(`${hub.url}/oauth/callback?`), 'the hub receives the result at its own address');
  const back = await fetch(callback, { redirect: 'manual' });
  assert.equal(back.status, 302, await back.text());
  assert.equal(back.headers.get('location'), `/connections/${connectionId}`);
}

const startSignIn = async (connectionId: number): Promise<string> => (await hub.op('connection_oauth_start', { id: connectionId })).authorization_url;

test('A-12: a connection to an OAuth remote server signs in, calls, and survives token expiry', async () => {
  await hub.signIn();
  const server = await hub.op('server_create', { name: 'Weather (OAuth)', kind: 'remote', url: remote.url });
  const conn = await hub.op('connection_create', { name: 'wx', server_id: server.id, values: {} });
  assert.match(conn.error, /requires sign-in/);
  let detail = await hub.op('connection_get', { id: conn.id });
  assert.equal(detail.oauth.needed, true);
  assert.equal(detail.oauth.redirect_url, `${hub.url}/oauth/callback`);

  await allow(await startSignIn(conn.id), conn.id);
  detail = await hub.op('connection_get', { id: conn.id });
  assert.equal(detail.error, null);
  assert.equal(detail.oauth.signed_in, true);
  // CON-12: a duplicate has to be signed in to by itself.
  const like = await hub.op('connection_duplicate', { id: detail.id, name: 'like_it' });
  const { oauth } = await hub.op('connection_get', { id: like.id });
  assert.deepEqual([oauth.signed_in, oauth.needed], [false, true]);
  await hub.op('connection_remove', { id: like.id });
  assert.equal(detail.oauth.needed, false);
  assert.equal(detail.oauth.registered, true, 'the hub registered itself');
  assert.deepEqual(detail.tools.map((t: any) => t.name).sort(), ['convert', 'forecast']);

  await confirmTools(hub, conn.id);
  await hub.op('tool_enable', { connection_id: conn.id });
  const ep = await hub.op('endpoint_create', { name: 'wx' });
  await hub.op('endpoint_attach', { endpoint_id: ep.id, connection_id: conn.id });
  const { key } = await hub.op('key_issue', { endpoint_id: ep.id, label: 'agent' });
  const client = await mcpClient(`${hub.url}/mcp/wx`, key);

  const r1 = await client.callTool({ name: 'wx_convert', arguments: { celsius: 100 } });
  assert.equal(textOf(r1), '212');

  await sleep(2500); // the access token has expired
  const r2 = await client.callTool({ name: 'wx_forecast', arguments: { city: 'Oslo' } });
  assert.ok(!r2.isError, textOf(r2));
  assert.ok(remote.stats.refreshes >= 1, 'the hub refreshed the token');

  // Starting a new sign-in leaves the working access as it is until the sign-in is completed.
  await startSignIn(conn.id);
  assert.equal(textOf(await client.callTool({ name: 'wx_convert', arguments: { celsius: 10 } })), '50');

  // OA-4: when access cannot be renewed, calls fail clearly and the connection asks for sign-in again.
  remote.revokeAll();
  await sleep(2500);
  const r3 = await client.callTool({ name: 'wx_convert', arguments: { celsius: 0 } });
  assert.ok(r3.isError);
  assert.match(textOf(r3), /sign in again/);
  detail = await hub.op('connection_get', { id: conn.id });
  assert.equal(detail.oauth.needed, true);

  // Calls of agents that arrive while the admin signs in do not disturb the sign-in.
  const address = await startSignIn(conn.id);
  assert.ok((await client.callTool({ name: 'wx_convert', arguments: { celsius: 0 } })).isError);
  assert.ok((await client.callTool({ name: 'wx_convert', arguments: { celsius: 0 } })).isError);
  await allow(address, conn.id);
  const r4 = await client.callTool({ name: 'wx_convert', arguments: { celsius: 0 } });
  assert.equal(textOf(r4), '32');
  await client.close();
});

test('TL-1: when a remote server loses its session, the next call opens a new one', async () => {
  const server = await hub.op('server_create', { name: 'Keeper', kind: 'remote', url: keeper.url });
  const conn = await hub.op('connection_create', { name: 'keeper', server_id: server.id, values: {} });
  assert.equal(conn.error, null);
  await confirmTools(hub, conn.id);
  await hub.op('tool_enable', { connection_id: conn.id });
  const ep = await hub.op('endpoint_create', { name: 'keeper' });
  await hub.op('endpoint_attach', { endpoint_id: ep.id, connection_id: conn.id, prefix: '' });
  const { key } = await hub.op('key_issue', { endpoint_id: ep.id, label: 'agent' });
  const client = await mcpClient(`${hub.url}/mcp/keeper`, key);
  assert.equal(textOf(await client.callTool({ name: 'convert', arguments: { celsius: 100 } })), '212');

  keeper.forgetSessions();
  const broken = await client.callTool({ name: 'convert', arguments: { celsius: 100 } });
  assert.ok(broken.isError, 'the call that met the lost session fails');
  assert.equal(textOf(await client.callTool({ name: 'convert', arguments: { celsius: 100 } })), '212', 'the next one works again');
  await client.close();
});
