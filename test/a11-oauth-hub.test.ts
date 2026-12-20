// A-11 OAuth to the hub: an MCP client obtains access to one endpoint through OAuth and calls a tool.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { UnauthorizedError, type OAuthClientProvider } from '@modelcontextprotocol/sdk/client/auth.js';
import { startHub, setupNotes, textOf, PASSWORD } from './helpers.ts';

const hub = await startHub('a11');
after(() => hub.cleanup());

// An in-memory OAuth client, as an agent would have. It "opens the browser" by remembering the URL.
function memoryProvider(): OAuthClientProvider & { opened?: URL } {
  const store: any = {};
  const p: any = {
    get redirectUrl() { return 'http://127.0.0.1:4599/callback'; },
    get clientMetadata() { return { client_name: 'Test agent', redirect_uris: ['http://127.0.0.1:4599/callback'], grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'], token_endpoint_auth_method: 'none' }; },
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

// What the admin does in the browser: open the page, enter the password, press the button.
async function signInAsAdmin(authorizationUrl: URL, password: string): Promise<Response> {
  const page = await (await fetch(authorizationUrl)).text();
  assert.match(page, /Test agent<\/b> asks to use the endpoint <code>oauth-ep<\/code>/);
  const form = new URLSearchParams();
  for (const m of page.matchAll(/<input type="hidden" name="([^"]+)" value="([^"]*)">/g)) form.set(m[1], m[2].replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>'));
  form.set('password', password);
  return fetch(new URL('/oauth/authorize', authorizationUrl), { method: 'POST', body: form, redirect: 'manual', headers: { 'Content-Type': 'application/x-www-form-urlencoded' } });
}

test('A-11: an MCP client obtains access through OAuth and calls a tool', async () => {
  await hub.setup();
  await setupNotes(hub, { endpoint: 'oauth-ep' });
  await hub.api.post('/api/endpoints', { name: 'other-ep' });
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

  const entry = (await hub.api.get('/api/journal?q=via oauth'))[0];
  assert.equal(entry.key_label, 'OAuth: Test agent');

  // Access is for one endpoint only.
  const token = (provider as any).tokens().access_token;
  const other = await fetch(`${hub.url}/mcp/other-ep`, {
    method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'x', version: '1' } } }),
  });
  assert.equal(other.status, 401);

  // The refresh token gives a new access token.
  const refreshed = await fetch(`${hub.url}/oauth/token`, {
    method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: (provider as any).tokens().refresh_token, client_id: (provider as any).clientInformation().client_id }),
  });
  assert.equal(refreshed.status, 200);
  assert.ok((await refreshed.json()).access_token);
});
