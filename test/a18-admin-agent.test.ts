// A-18 Administration by an agent through the hub's own tools; A-19 one set of operations for the
// web interface and for agents; AD-6 the API needs the admin's password.
import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { startHub, mcpClient, textOf, exampleFiles, waitFor, ROOT } from './helpers.ts';
import type { Client } from '@modelcontextprotocol/sdk/client/index.js';

const hub = await startHub('a18');
let agent: Client;
let own: number;

before(async () => {
  await hub.signIn();
  // AD-10: a new hub has the endpoint `admin` with the hub's own connection attached.
  const endpoints = await hub.op('endpoint_list');
  assert.deepEqual(endpoints.map((e: any) => e.name), ['admin']);
  own = (await hub.op('connection_list')).find((c: any) => c.server === null).id;
  const { key } = await hub.op('key_issue', { endpoint_id: endpoints[0].id, label: 'admin agent' });
  agent = await mcpClient(`${hub.url}/mcp/admin`, key);
});
after(async () => { await agent.close(); await hub.cleanup(); });

// Calls one of the hub's tools and returns what the operation returned.
async function tool(name: string, args: Record<string, unknown> = {}): Promise<any> {
  const r = await agent.callTool({ name, arguments: args });
  if (r.isError) throw new Error(textOf(r));
  return r.structuredContent ?? JSON.parse(textOf(r));
}

test('A-18: an agent carries out scenario A-1 with tools alone', async () => {
  const server = await tool('server_create', { name: 'Time', kind: 'image', image: 'mcp/time' });
  const conn = await tool('connection_create', { name: 'time', server_id: server.id });
  assert.equal(conn.error, null);
  const detail = await tool('connection_get', { id: conn.id });
  assert.deepEqual(detail.tools.map((t: any) => t.name).sort(), ['convert_time', 'get_current_time']);
  assert.ok(detail.tools.every((t: any) => !t.available), 'tools arrive turned off');
  await tool('tool_confirm', { connection_id: conn.id, review: detail.review });
  await tool('tool_enable', { connection_id: conn.id });
  const endpoint = await tool('endpoint_create', { name: 'assistant' });
  await tool('endpoint_attach', { endpoint_id: endpoint.id, connection_id: conn.id });
  const { key } = await tool('key_issue', { endpoint_id: endpoint.id, label: 'Claude Code' });

  const client = await mcpClient(`${hub.url}/mcp/assistant`, key);
  assert.deepEqual((await client.listTools()).tools.map((t) => t.name).sort(), ['time_convert_time', 'time_get_current_time']);
  const r = await client.callTool({ name: 'time_get_current_time', arguments: { timezone: 'Europe/Paris' } });
  assert.match(textOf(r), /Europe\/Paris/);
  await client.close();

  // The agent creates a function, which then answers at its address.
  const fn = await tool('function_create', { name: 'made-by-agent', kind: 'files', files: exampleFiles('function') });
  assert.equal(fn.error, null);
  assert.equal((await (await fetch(`${hub.url}/fn/made-by-agent/`)).json()).count, 1);

  // The journal shows the call of the tool, and what the agent itself did to the hub (J-1).
  const journal = await tool('journal_read', { limit: 100 });
  const call = journal.find((e: any) => e.tool === 'get_current_time');
  assert.equal(call.key_label, 'Claude Code');
  assert.equal(call.outcome, 'ok');
  const admin = journal.filter((e: any) => e.connection === 'grimbox' && e.endpoint === 'admin' && e.key_label === 'admin agent');
  assert.deepEqual(admin.map((e: any) => e.tool).reverse().slice(0, 4), ['server_create', 'connection_create', 'connection_get', 'tool_confirm']);
  assert.deepEqual(admin.find((e: any) => e.tool === 'server_create').arguments, { name: 'Time', kind: 'image', image: 'mcp/time' });
});

test('A-18: the hub\'s own tools obey rules and can be turned off like any others', async () => {
  // Restriction by code on one of the hub's tools.
  await hub.op('tool_rules_set', { connection_id: own, name: 'endpoint_create', rule_code: 'if arguments["name"].startswith("prod"):\n    return "Endpoints for production are created by a person."' });
  await assert.rejects(tool('endpoint_create', { name: 'production' }), /created by a person/);
  assert.ok((await tool('endpoint_create', { name: 'staging' })).id);

  // Approval: the call waits, is listed, and is refused when rejected.
  await hub.op('tool_rules_set', { connection_id: own, name: 'endpoint_remove', approval: true });
  const staging = (await tool('endpoint_list')).find((e: any) => e.name === 'staging');
  const removal = tool('endpoint_remove', { id: staging.id }).catch((e) => e.message);
  const request = await waitFor('the request', async () => (await hub.op('approval_list')).waiting[0]);
  assert.equal(request.request.connection, 'grimbox');
  assert.equal(request.request.tool, 'endpoint_remove');
  await hub.op('approval_decide', { id: request.id, decision: 'reject' });
  assert.match(await removal, /Rejected/);
  assert.ok((await tool('endpoint_list')).some((e: any) => e.name === 'staging'), 'the endpoint is still there');

  // A tool the admin turns off is neither offered nor callable.
  await hub.op('tool_disable', { connection_id: own, names: ['server_remove'] });
  assert.ok(!(await agent.listTools()).tools.some((t) => t.name === 'server_remove'));
  await assert.rejects(tool('server_remove', { id: 1 }), /not available/);

  // A wrong input is refused with a readable reason, like for any tool.
  await assert.rejects(tool('server_get', { identifier: 1 }), /'id' is required; 'identifier' is not allowed/);
  await assert.rejects(tool('connection_get', { id: 9999 }), /no such connection/);

  // The hub's own connection has no server behind it and cannot be removed.
  await assert.rejects(hub.op('connection_remove', { id: own }), /the hub itself/);
});

test('A-19: every operation is a tool of the connection grimbox, and the other way round', async () => {
  // The operations as the source defines them.
  const dir = path.join(ROOT, 'src', 'operations');
  const source = fs.readdirSync(dir).map((f) => fs.readFileSync(path.join(dir, f), 'utf8')).join('\n');
  const names = (begin: RegExp) => [...source.matchAll(begin)].map((m) => m[1]);
  const defined = [
    ...names(/^operation\(\{\n  name: '([a-z_]+)'/gm),
    ...names(/^terminalOperations\(\n  '([a-z_]+)'/gm).flatMap((terminal) => ['start', 'read', 'write', 'resize', 'end'].map((does) => `${terminal}_${does}`)),
  ].sort();
  assert.ok(defined.length > 40, `found ${defined.length} operations`);
  for (const name of defined) assert.match(name, /^[a-z]+(_[a-z]+)+$/, 'AD-1: the thing first, then the action');

  const tools = (await hub.op('connection_get', { id: own })).tools;
  assert.deepEqual(tools.map((t: any) => t.name).sort(), defined);
  assert.ok(tools.every((t: any) => t.confirmed && !t.pending && t.definition.description && t.definition.inputSchema.type === 'object'));
  assert.deepEqual(tools.filter((t: any) => !t.enabled).map((t: any) => t.name).sort(), ['claude_signin_finish', 'claude_signin_remove', 'claude_signin_start', 'secret_show', 'server_remove'], 'only what shows secrets and what signs the hub in and out starts turned off (the last one was turned off above)');

  // Each is reachable over the HTTP API under the same name: the API knows it and refuses input it does not define.
  for (const name of defined) {
    await assert.rejects(hub.op(name, { no_such_input: 1 }), (e: any) => e.status === 400, `${name} is an operation of the API`);
  }
  await assert.rejects(hub.op('no_such_operation'), /404/);
});

test('AD-6: the API answers only to the admin', async () => {
  const post = (name: string, body: string, headers: Record<string, string> = { 'Content-Type': 'application/json' }) =>
    fetch(`${hub.url}/api/${name}`, { method: 'POST', headers, body });
  assert.equal((await post('connection_list', '{}')).status, 401, 'without a session');
  assert.equal((await post('connection_list', '{}', { 'Content-Type': 'application/json', Cookie: 'grimbox_session=made-up' })).status, 401, 'with a session the hub never opened');
  assert.equal((await post('login', 'password=test-password', { 'Content-Type': 'application/x-www-form-urlencoded' })).status, 415, 'a form another web site could make a browser send');

  assert.equal((await post('login', '{"password": ')).status, 400, 'input that is not JSON');
  assert.equal((await post('login', JSON.stringify({ password: 'x'.repeat(100_000) }))).status, 413, 'more than a sign-in needs');

  // The session is a cookie that goes to the API alone, so a function never receives it (FN-5).
  const opened = await post('login', JSON.stringify({ password: 'test-password' }));
  assert.equal(opened.status, 200);
  const [set, forAgents] = opened.headers.getSetCookie();
  assert.equal(forAgents, set.replace('/api', '/agents'));
  // A cookie of the same name that somebody else has set does not end it.
  const both = await fetch(`${hub.url}/api/session`, { headers: { Cookie: `grimbox_session=made-up; ${set.split(';')[0]}` } });
  assert.deepEqual(await both.json(), { signed_in: true });
  assert.match(set, /^grimbox_session=[A-Za-z0-9_-]{40,}; Path=\/api; HttpOnly; SameSite=Strict; Max-Age=\d+$/);
  const session = { 'Content-Type': 'application/json', Cookie: set.split(';')[0] };
  assert.equal((await post('connection_list', '{}', session)).status, 200);
  assert.equal((await post('logout', '{}', session)).status, 200);
  assert.equal((await post('connection_list', '{}', session)).status, 401, 'signing out ends the session in the hub, not only in the browser');
});

test('AD-3: after ten wrong passwords within a minute every sign-in is refused', async () => {
  const login = (password: string) => fetch(`${hub.url}/api/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password }) });
  // However many guesses arrive at once, ten are looked at.
  const guesses = await Promise.all(Array.from({ length: 25 }, (_, i) => login(`guess ${i}`)));
  assert.deepEqual(guesses.map((r) => r.status).sort(), [...Array(10).fill(401), ...Array(15).fill(429)]);
  const right = await login('test-password');
  assert.equal(right.status, 429, 'the right password is refused as well, or guessing would go on');
  assert.match((await right.json()).error, /Too many wrong passwords/);

  // The sign-in for OAuth (EP-5) asks for the same password and is refused in the same way.
  const registered = await (await fetch(`${hub.url}/oauth/register`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ client_name: 'An agent', redirect_uris: ['http://localhost:9/back'] }),
  })).json();
  const form = new URLSearchParams({
    client_id: registered.client_id, redirect_uri: 'http://localhost:9/back', response_type: 'code', code_challenge: 'x'.repeat(43),
    code_challenge_method: 'S256', resource: `${hub.url}/mcp/admin`, password: 'test-password',
  });
  const signIn = await fetch(`${hub.url}/oauth/authorize`, { method: 'POST', body: form, redirect: 'manual' });
  assert.equal(signIn.status, 429);
  assert.match(await signIn.text(), /Too many wrong passwords/);

  // Who is signed in already goes on working.
  assert.ok((await hub.op('connection_list')).length > 0);
});
