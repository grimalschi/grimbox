// A-11 OAuth to the hub: an MCP client obtains access to one endpoint through OAuth, and the admin can take it back.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { UnauthorizedError, type OAuthClientProvider } from '@modelcontextprotocol/sdk/client/auth.js';
import { startHub, setupNotes, textOf, PASSWORD } from './helpers.ts';

const hub = await startHub('a11');
after(() => hub.cleanup());

const REDIRECT = 'http://127.0.0.1:4599/callback';

// An in-memory OAuth client, as an agent would have. It "opens the browser" by remembering the URL.
function memoryProvider(): OAuthClientProvider & { opened?: URL } {
  const store: any = {};
  const p: any = {
    get redirectUrl() { return REDIRECT; },
    get clientMetadata() { return { client_name: 'Test agent', redirect_uris: [REDIRECT], grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'], token_endpoint_auth_method: 'none' }; },
    clientInformation: () => store.client,
    saveClientInformation: (c: any) => { store.client = c; },
    tokens: () => store.tokens,
    saveTokens: (t: any) => { store.tokens = t; },
    redirectToAuthorization: (u: URL) => { p.opened = u; },
    saveCodeVerifier: (v: string) => { store.verifier = v; },
    codeVerifier: () => store.verifier,
  };
  return p;
}

const form = (fields: Record<string, string>) => ({ method: 'POST', body: new URLSearchParams(fields), headers: { 'Content-Type': 'application/x-www-form-urlencoded' } });

// What the admin does in the browser: open the page, enter the password, press the button.
async function signInAsAdmin(authorizationUrl: URL, password: string): Promise<Response> {
  const page = await (await fetch(authorizationUrl)).text();
  assert.match(page, /calls itself <b>Test agent<\/b> asks to use the endpoint <code>oauth-ep<\/code>/);
  assert.match(page, /Access will be handed to <code>http:\/\/127\.0\.0\.1:4599<\/code>/, 'the page says where the access goes');
  const fields: Record<string, string> = { password };
  for (const m of page.matchAll(/<input type="hidden" name="([^"]+)" value="([^"]*)">/g)) fields[m[1]] = m[2].replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>');
  return fetch(new URL('/oauth/authorize', authorizationUrl), { ...form(fields), redirect: 'manual' });
}

const rawList = (endpoint: string, token: string) => fetch(`${hub.url}/mcp/${endpoint}`, {
  method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
  body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
});

test('A-11: an MCP client obtains access through OAuth and calls a tool; the admin revokes the access', async () => {
  await hub.signIn();
  const s = await setupNotes(hub, { endpoint: 'oauth-ep' });
  await hub.op('endpoint_create', { name: 'other-ep' });
  const url = new URL(`${hub.url}/mcp/oauth-ep`);
  const provider = memoryProvider();

  const first = new Client({ name: 'agent', version: '1' });
  await assert.rejects(first.connect(new StreamableHTTPClientTransport(url, { authProvider: provider })), UnauthorizedError);
  assert.ok(provider.opened, 'the client was sent to the hub to sign in');
  assert.equal(provider.opened!.searchParams.get('resource'), url.href);

  const wrong = await signInAsAdmin(provider.opened!, 'not the password');
  assert.equal(wrong.status, 401);
  assert.match(await wrong.text(), /The password is not correct/);

  const res = await signInAsAdmin(provider.opened!, PASSWORD);
  assert.equal(res.status, 302);
  const code = new URL(res.headers.get('location')!).searchParams.get('code')!;
  const transport = new StreamableHTTPClientTransport(url, { authProvider: provider });
  await transport.finishAuth(code);

  const client = new Client({ name: 'agent', version: '1' });
  await client.connect(new StreamableHTTPClientTransport(url, { authProvider: provider }));
  const tools = (await client.listTools()).tools.map((t) => t.name);
  assert.ok(tools.includes('notes_add_note'));
  const r = await client.callTool({ name: 'notes_add_note', arguments: { text: 'via oauth' } });
  assert.equal(textOf(r), 'Saved note 1.');
  await client.close();

  const entry = (await hub.op('journal_read', { q: 'via oauth' }))[0];
  assert.equal(entry.key_label, 'OAuth: Test agent');

  // Access is for one endpoint only.
  const tokens = (provider as any).tokens();
  assert.equal((await rawList('oauth-ep', tokens.access_token)).status, 200);
  assert.equal((await rawList('other-ep', tokens.access_token)).status, 401);

  // A code works once.
  const clientId = (provider as any).clientInformation().client_id;
  const again = await fetch(`${hub.url}/oauth/token`, form({ grant_type: 'authorization_code', code, client_id: clientId, redirect_uri: REDIRECT, code_verifier: (provider as any).codeVerifier() }));
  assert.equal(again.status, 400);

  // The refresh token gives a new access token.
  const refreshed = await fetch(`${hub.url}/oauth/token`, form({ grant_type: 'refresh_token', refresh_token: tokens.refresh_token, client_id: clientId }));
  assert.equal(refreshed.status, 200);
  const renewed = await refreshed.json();
  assert.ok(renewed.access_token);

  // EP-5: the admin sees this access next to the keys of the endpoint and revokes it; the application is refused at once.
  const access = (await hub.op('endpoint_get', { id: s.endpointId })).oauth_access;
  assert.equal(access.length, 1);
  assert.equal(access[0].application, 'Test agent');
  assert.ok(access[0].created_at && access[0].last_used_at);
  await hub.op('oauth_access_revoke', { id: access[0].id });
  assert.equal((await rawList('oauth-ep', renewed.access_token)).status, 401, 'the access token is refused');
  const renewAgain = await fetch(`${hub.url}/oauth/token`, form({ grant_type: 'refresh_token', refresh_token: renewed.refresh_token, client_id: clientId }));
  assert.equal(renewAgain.status, 400, 'and cannot be renewed');
  assert.deepEqual((await hub.op('endpoint_get', { id: s.endpointId })).oauth_access, []);
});

test('EP-5: the checks that keep access from a stranger', async () => {
  const register = (redirect: string) => fetch(`${hub.url}/oauth/register`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ client_name: 'Stranger', redirect_uris: [redirect] }),
  });
  assert.equal((await register('javascript:alert(1)')).status, 400, 'a redirect address a browser would run');
  assert.equal((await register('http://example.com/callback')).status, 400, 'an unprotected address of another machine');
  const registered = await register('https://stranger.example/callback');
  assert.equal(registered.status, 201);
  const { client_id } = await registered.json();

  const challenge = 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM'; // S256 of the verifier below
  const verifier = 'dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk';
  const query = (over: Record<string, string>) => new URLSearchParams({
    client_id, redirect_uri: 'https://stranger.example/callback', response_type: 'code', code_challenge: challenge, code_challenge_method: 'S256',
    resource: `${hub.url}/mcp/oauth-ep`, ...over,
  });
  const authorize = (over: Record<string, string> = {}) => fetch(`${hub.url}/oauth/authorize?${query(over)}`);
  assert.equal((await authorize({ redirect_uri: 'https://elsewhere.example/callback' })).status, 400, 'a redirect address that was not registered');
  assert.equal((await authorize({ code_challenge_method: 'plain' })).status, 400, 'no PKCE with S256');
  assert.equal((await authorize({ resource: '' })).status, 400, 'no endpoint named');
  assert.equal((await authorize()).status, 200);

  // The right password gives a code; a wrong verifier gets nothing for it.
  const allowed = await fetch(`${hub.url}/oauth/authorize`, { ...form({ ...Object.fromEntries(query({})), password: PASSWORD }), redirect: 'manual' });
  assert.equal(allowed.status, 302);
  const code = new URL(allowed.headers.get('location')!).searchParams.get('code')!;
  const exchange = (code_verifier: string) => fetch(`${hub.url}/oauth/token`, form({ grant_type: 'authorization_code', code, client_id, redirect_uri: 'https://stranger.example/callback', code_verifier }));
  assert.equal((await exchange('not-the-verifier')).status, 400);
  assert.equal((await exchange(verifier)).status, 400, 'the code was used up by the failed attempt');

  // Anybody can register, so what a registration may hold and how many the hub keeps is limited.
  assert.equal((await register('ftp://stranger.example/callback')).status, 400, 'a scheme a browser handles itself');
  assert.equal((await register(`https://stranger.example/${'x'.repeat(3000)}`)).status, 400, 'an address of unreasonable length');
  const many = (uris: string[]) => fetch(`${hub.url}/oauth/register`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ redirect_uris: uris }) });
  assert.equal((await many(Array.from({ length: 11 }, (_, i) => `https://stranger.example/${i}`))).status, 400, 'more addresses than an application needs');
  assert.equal((await fetch(`${hub.url}/oauth/register`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ redirect_uris: ['https://a.example/'], client_name: 'x'.repeat(100_000) }) })).status, 413);
  for (let i = 0; i < 20; i++) {
    const batch = await Promise.all(Array.from({ length: 50 }, () => register('https://stranger.example/callback')));
    assert.ok(batch.every((r) => r.status === 201));
  }
  assert.equal((await authorize()).status, 400, 'an application that obtained no access is forgotten once a thousand newer ones registered');
});
