// A-9 Approval: addresses approve and reject, timeout, approval code, another program, cancellation.
import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { startHub, mcpClient, setupNotes, textOf, toolId, waitFor, port } from './helpers.ts';
import type { Client } from '@modelcontextprotocol/sdk/client/index.js';

const hub = await startHub('a09');
let client: Client;
let s: Awaited<ReturnType<typeof setupNotes>>;

// "Another program": receives the two addresses and decides a moment later by calling one.
const relayPort = port();
const relayed: any[] = [];
const relay = http.createServer(async (req, res) => {
  const chunks: Buffer[] = [];
  for await (const c of req) chunks.push(c as Buffer);
  const msg = JSON.parse(Buffer.concat(chunks).toString());
  relayed.push(msg);
  res.end('ok');
  setTimeout(() => { fetch(msg.approve_url, { method: 'POST' }); }, 300);
});

before(async () => {
  await new Promise<void>((r) => relay.listen(relayPort, '127.0.0.1', () => r()));
  await hub.setup();
  s = await setupNotes(hub);
  client = await mcpClient(s.endpointUrl, s.key);
  const id = await toolId(hub, s.connectionId, 'add_note');
  await hub.api.put(`/api/tools/${id}/rules`, { approval: true });
});
after(async () => { await client.close(); relay.close(); await hub.cleanup(); });

const waiting = () => waitFor('a waiting request', async () => (await hub.api.get('/api/approvals'))[0]);
const settings = (s: object) => hub.api.put('/api/settings', s);

test('A-9: approved through its address', async () => {
  const call = client.callTool({ name: 'notes_add_note', arguments: { text: 'approved note' } });
  const req = await waiting();
  assert.equal(req.request.tool, 'add_note');
  assert.deepEqual(req.request.arguments, { text: 'approved note' });
  assert.match(req.approve_url, new RegExp(`^${hub.url}/approval/[A-Za-z0-9_-]{20,}$`));
  assert.notEqual(req.approve_url, req.reject_url);

  // Opening the address in a browser shows the request and a button; it does not decide.
  const page = await fetch(req.approve_url, { headers: { Accept: 'text/html' } });
  const html = await page.text();
  assert.match(html, /Approve this call\?/);
  assert.match(html, /approved note/);
  assert.equal((await hub.api.get('/api/approvals')).length, 1, 'still waiting after a GET');

  const decided = await fetch(req.approve_url, { method: 'POST' });
  assert.deepEqual(await decided.json(), { status: 'approved' });
  const r = await call;
  assert.ok(!r.isError);
  assert.equal(textOf(r), 'Saved note 1.');
  const entry = (await hub.api.get('/api/journal?q=approved note'))[0];
  assert.equal(entry.approval, 'approved');
  assert.equal(entry.outcome, 'ok');
});

test('A-9: rejected through its address', async () => {
  const call = client.callTool({ name: 'notes_add_note', arguments: { text: 'rejected note' } });
  const req = await waiting();
  await fetch(req.reject_url, { method: 'POST' });
  const r = await call;
  assert.ok(r.isError);
  assert.match(textOf(r), /Rejected/);
  const entry = (await hub.api.get('/api/journal?q=rejected note'))[0];
  assert.equal(entry.approval, 'rejected');
});

test('A-9: fails after the waiting time when nobody decides', async () => {
  await settings({ approval_wait_s: 2 });
  const started = Date.now();
  const r = await client.callTool({ name: 'notes_add_note', arguments: { text: 'nobody decides' } });
  assert.ok(r.isError);
  assert.match(textOf(r), /Timed out/);
  assert.ok(Date.now() - started >= 1900);
  const entry = (await hub.api.get('/api/journal?q=nobody decides'))[0];
  assert.equal(entry.approval, 'timed out');
  await settings({ approval_wait_s: 900 });
});

test('A-9: the approval code receives the request and the two addresses and decides by returning', async () => {
  await settings({
    approval_code: [
      'assert request["tool"] == "add_note"',
      'assert request["approve_url"] == approve_url and request["reject_url"] == reject_url',
      '"approve" if request["arguments"]["text"].startswith("auto") else "reject"',
    ].join('\n'),
  });
  const ok = await client.callTool({ name: 'notes_add_note', arguments: { text: 'auto approved' } });
  assert.ok(!ok.isError, textOf(ok));
  const no = await client.callTool({ name: 'notes_add_note', arguments: { text: 'something else' } });
  assert.match(textOf(no), /Rejected/);
});

test('A-9: the approval code passes the addresses to another program, which decides', async () => {
  await settings({
    approval_code: [
      `r = await http_request("http://127.0.0.1:${relayPort}/notify", method="POST",`,
      '    body={"tool": request["tool"], "approve_url": approve_url, "reject_url": reject_url})',
      'r["status"]',
    ].join('\n'),
  });
  const r = await client.callTool({ name: 'notes_add_note', arguments: { text: 'relayed' } });
  assert.ok(!r.isError, textOf(r));
  assert.equal(relayed.length, 1);
  assert.equal(relayed[0].tool, 'add_note');
  assert.match(relayed[0].reject_url, /\/approval\//);
  await settings({ approval_code: '' });
});

test('A-9: a request whose agent stopped waiting is cancelled', async () => {
  const ac = new AbortController();
  const call = client.callTool({ name: 'notes_add_note', arguments: { text: 'abandoned' } }, undefined, { signal: ac.signal });
  const req = await waiting();
  ac.abort();
  await assert.rejects(call);
  await waitFor('cancellation', async () => (await hub.api.get('/api/approvals')).length === 0);
  const entry = (await hub.api.get('/api/journal?q=abandoned'))[0];
  assert.equal(entry.approval, 'cancelled');
  const late = await fetch(req.approve_url, { method: 'POST' });
  assert.deepEqual(await late.json(), { status: 'cancelled' }, 'a late decision changes nothing');
  const notes = await client.callTool({ name: 'notes_list_notes', arguments: {} });
  assert.ok(!(notes.structuredContent as any).notes.includes('abandoned'), 'the call was not made');
});

test('A-9: a request whose agent closed its connection is cancelled', async () => {
  const headers: Record<string, string> = { Authorization: `Bearer ${s.key}`, 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' };
  const init = await fetch(s.endpointUrl, { method: 'POST', headers, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'raw', version: '1' } } }) });
  const sid = init.headers.get('mcp-session-id')!;
  await init.text();
  const ac = new AbortController();
  const call = fetch(s.endpointUrl, {
    method: 'POST', signal: ac.signal, headers: { ...headers, 'Mcp-Session-Id': sid, 'Mcp-Protocol-Version': '2025-06-18' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'notes_add_note', arguments: { text: 'connection closed' } } }),
  }).then((r) => r.text()).catch(() => 'aborted');
  await waiting();
  ac.abort();
  assert.equal(await call, 'aborted');
  await waitFor('cancellation', async () => (await hub.api.get('/api/approvals')).length === 0);
  const entry = (await hub.api.get('/api/journal?q=connection closed'))[0];
  assert.equal(entry.approval, 'cancelled');
});
