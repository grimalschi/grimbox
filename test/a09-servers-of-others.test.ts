// A-9 Servers of others behind slots: an image of a catalog, a package that is installed in the box, and a remote
// server that wants OAuth: discovery, registration, PKCE, sign-in in a browser, refresh.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { startHub, call, clientOf, connect, decide, inBox, isUp, makeBox, publish, slotOf, port, sleep, waiting } from './helpers.ts';
import { startOAuthServer, startSessionServer } from './doubles.ts';

const hub = await startHub('a09');
const remote = await startOAuthServer(await port(), { accessTtlS: 2 });
const keeper = await startSessionServer(await port());
after(async () => { remote.close(); keeper.close(); await hub.cleanup(); });

// What the admin does in the browser with the address the hub gave: opens it, presses "Allow", lands back on the hub.
async function allow(authorizationUrl: string): Promise<void> {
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
  assert.equal(back.headers.get('location'), `/boxes/${user}/connections`);
}

const startSignIn = async (connectionId: number): Promise<string> => (await hub.op('connection_oauth_start', { id: connectionId })).authorization_url;

let [box, user]: number[] = [];

test('A-9: a slot of a remote server that wants OAuth is signed in to, and survives that its access expires', async () => {
  await hub.signIn();
  [box, user] = await Promise.all([makeBox(hub, 'Weather', { offers: { slots: { wx: { title: 'Weather', mcp: remote.url, needs: 'oauth', tools: { convert: null, forecast: null } } } } }), makeBox(hub, 'User')]);
  const slot = await slotOf(hub, box, 'wx');
  assert.deepEqual([slot.kind, slot.oauth, slot.fields], ['remote', true, []]);
  const conn = await connect(hub, user, slot);
  assert.match(conn.error!, /requires sign-in/);
  const standing = async (id = conn.id) => (({ signin_needed, signed_in, error }) => ({ signin_needed, signed_in, error }))(await hub.op('connection_get', { id }));
  assert.equal((await standing()).signin_needed, true);
  assert.equal((await hub.op('connection_get', { id: conn.id })).oauth_redirect_url, `${hub.url}/oauth/callback`);

  await allow(await startSignIn(conn.id));
  assert.deepEqual(await standing(), { signin_needed: false, signed_in: true, error: null });
  assert.deepEqual((await hub.op('connection_get', { id: conn.id })).tools.map((t: any) => t.name).sort(), ['convert', 'forecast']);
  const client = await clientOf(hub, user, 'wx');
  assert.equal(await call(client, 'convert', { celsius: 100 }), '212');

  await sleep(2500); // the access token has expired
  assert.equal((await call(client, 'forecast', { city: 'Oslo' })).city, 'Oslo');
  assert.ok(remote.stats.refreshes >= 1, 'the hub refreshed the token');

  // Starting a new sign-in leaves the working access as it is until the sign-in is completed.
  await startSignIn(conn.id);
  assert.equal(await call(client, 'convert', { celsius: 10 }), '50');

  // When access cannot be renewed, calls fail clearly and the connection asks for sign-in again.
  remote.revokeAll();
  await sleep(2500);
  assert.match((await call(client, 'convert', { celsius: 0 })).refused, /sign in again/);
  assert.equal((await standing()).signin_needed, true);

  // Calls that arrive while the admin signs in do not disturb the sign-in.
  const address = await startSignIn(conn.id);
  for (let i = 0; i < 2; i++) assert.ok((await call(client, 'convert', { celsius: 0 })).refused);
  await allow(address);
  assert.equal(await call(client, 'convert', { celsius: 0 }), '32');

  // A sign-in that the remote server refuses stands with the connection.
  const refused = new URL(await startSignIn(conn.id)).searchParams.get('state');
  assert.equal((await fetch(`${hub.url}/oauth/callback?state=${refused}&error=access_denied&error_description=Not+today`, { redirect: 'manual' })).status, 302);
  assert.equal((await standing()).error, 'The sign-in failed: Not today');
  assert.equal((await fetch(`${hub.url}/oauth/callback?state=${conn.id}.made-up&code=x`)).status, 400);
  await client.close();
});

test('MS-5: when a remote server loses its session, the next call opens a new one', async () => {
  await publish(hub, box, { slots: { keeper: { title: 'Keeper', mcp: keeper.url, tools: { convert: null } } } });
  assert.equal((await connect(hub, user, await slotOf(hub, box, 'keeper'))).error, null);
  const client = await clientOf(hub, user, 'keeper');
  assert.equal(await call(client, 'convert', { celsius: 100 }), '212');

  keeper.forgetSessions();
  assert.ok((await call(client, 'convert', { celsius: 100 })).refused, 'the call that met the lost session fails');
  assert.equal(await call(client, 'convert', { celsius: 100 }), '212', 'the next one works again');
  await client.close();
});

test('CN-3: what was allowed for calls of one server does not hold for another', async () => {
  const second = await startSessionServer(await port());
  try {
    const offer = (mcp: string, title: string) => publish(hub, box, { slots: { keeper: { title, mcp, tools: { convert: { approval: true } } } } });
    const allowed = async () => (await hub.op('box_get', { id: user })).connections.find((c: any) => c.name === 'keeper').allowed.length;
    const ask = async (celsius: number) => (await inBox(hub, user, ['hub', 'ask', 'calls', JSON.stringify({ tool: 'keeper.convert', arguments: { celsius }, why: 'x' })])).out;
    const allow = async (celsius: number) => { const asked = ask(celsius); await decide(hub, 'always'); await asked; };
    await offer(keeper.url, 'Keeper');
    await allow(1);
    await offer(keeper.url, 'Keeper of degrees');
    assert.equal(await allowed(), 1, 'it is the same server');
    const waits = ask(2);
    await waiting(hub);
    await offer(second.url, 'Keeper');
    assert.deepEqual([await allowed(), await hub.op('approval_list')], [0, []]);
    assert.match(await waits, /^Something else is behind keeper than when you asked about such calls of keeper\.convert\./);
    // The admin has entered nothing for that one, and what is allowed for it holds all the same.
    await allow(3);
    await offer(second.url, 'Keeper of degrees');
    assert.equal(await allowed(), 1);
  } finally { second.close(); }
});

test('A-9: an image that is an MCP server itself, and a package that is installed in the box', async () => {
  // An image of the Docker MCP Catalog, unchanged. Claude is told the command with which it starts.
  const { id } = await hub.op('box_create', { name: 'Time', container: 'own', files: [{ path: 'Dockerfile', content: 'FROM mcp/time\n' }], sites: null });
  await isUp(hub, id);
  const notes = (await inBox(hub, id, ['cat', '/etc/claude-code/CLAUDE.md'])).out;
  const [, command] = /starts with this command[^]*?\n\n {4}(.+)/.exec(notes)!;
  assert.match(command, /mcp-server-time/);
  await inBox(hub, id, ['sh', '-c', 'mkdir -p programs/node_modules/.bin && cat > programs/node_modules/.bin/greeter && chmod +x programs/node_modules/.bin/greeter'], `#!/usr/bin/env python3
import json, sys
for line in sys.stdin:
    m = json.loads(line)
    if 'id' not in m: continue
    r = {'initialize': {'protocolVersion': '2025-06-18', 'capabilities': {'tools': {}}, 'serverInfo': {'name': 'g', 'version': '1'}}, 'tools/list': {'tools': [{'name': 'greet', 'inputSchema': {'type': 'object'}}]}}.get(m['method'], {'content': [{'type': 'text', 'text': 'Hello.'}]})
    print(json.dumps({'jsonrpc': '2.0', 'id': m['id'], 'result': r}), flush=True)
`);
  await publish(hub, id, { slots: { time: { title: 'Time', mcp: command, ephemeral: true, tools: { get_current_time: null } }, greeter: { title: 'Greeter', mcp: 'greeter', tools: { greet: null } } } });
  for (const name of ['time', 'greeter']) assert.equal((await connect(hub, user, await slotOf(hub, id, name))).error, null);
  const [time, greeter] = [await clientOf(hub, user, 'time'), await clientOf(hub, user, 'greeter')];
  assert.deepEqual((await time.listTools()).tools.map((t) => t.name), ['get_current_time']);
  assert.match(JSON.stringify(await call(time, 'get_current_time', { timezone: 'Europe/Paris' })), /Europe\/Paris/);
  assert.equal(await call(greeter, 'greet'), 'Hello.', 'the command of a package is found by its name');
  // J-1: arguments that a caller made very long are recorded cut.
  await call(time, 'get_current_time', { timezone: 'x'.repeat(50_000) });
  const [long] = await hub.op('journal_read');
  assert.ok(long.arguments.length < 21_000, `kept ${long.arguments.length} characters`);
  assert.match(long.arguments, /cut; 50\d\d\d characters in all/);
  await time.close();
  await greeter.close();
});
