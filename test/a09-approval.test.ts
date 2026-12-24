// A-9 Approval: the two addresses, the waiting time, the approval function of a connection, cancellation, progress.
import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { startHub, mcpClient, setupNotes, setupFunction, setRules, textOf, waitFor, sleep, dockerHostAddress, approvalAddresses } from './helpers.ts';
import type { Client } from '@modelcontextprotocol/sdk/client/index.js';

// The hub listens where its containers can reach it, so that a function can call an address of a request.
const hub = await startHub('a09', { host: dockerHostAddress() });
let client: Client;
let s: Awaited<ReturnType<typeof setupNotes>>;
let approver: number;

before(async () => {
  await hub.signIn();
  s = await setupNotes(hub);
  client = await mcpClient(s.endpointUrl, s.key);
  await setRules(hub, s.connectionId, 'add_note', { approval: true });
  approver = await setupFunction(hub, 'approver');
});
after(async () => { await client.close(); await hub.cleanup(); });

const approvals = () => hub.op('approval_list');
// The first waiting request, with its two addresses.
const waiting = () => waitFor('a waiting request', async () => {
  const req = (await approvals()).waiting[0];
  return req && { ...req, ...(await approvalAddresses(hub, req.id)) };
});
const add = (text: string, c = client) => c.callTool({ name: 'notes_add_note', arguments: { text } });
const journalEntry = async (q: string) => (await hub.op('journal_read', { q }))[0];
const eventsOf = (functionId: number, name = 'events') => {
  const file = path.join(hub.dataDir, 'functions', String(functionId), `${name}.jsonl`);
  return fs.existsSync(file) ? fs.readFileSync(file, 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : [];
};

test('A-9: approved through its address', async () => {
  const call = add('approved note');
  const req = await waiting();
  assert.equal(req.request.tool, 'add_note');
  assert.deepEqual(req.request.arguments, { text: 'approved note' });
  assert.match(req.approve_url, new RegExp(`^${hub.url}/approval/[A-Za-z0-9_-]{20,}$`));
  assert.notEqual(req.approve_url, req.reject_url);
  // AD-11: an address decides, so the listing does not carry it.
  assert.doesNotMatch(JSON.stringify(await approvals()), /\/approval\//);
  assert.equal(req.function, null, 'the connection names no approval function: the request waits for a person');

  // AP-3: opening the address the way a browser or a link previewer does shows the request and a button; it decides nothing.
  const page = await fetch(req.approve_url, { headers: { Accept: 'text/html' } });
  const html = await page.text();
  assert.match(html, /Approve this call\?/);
  assert.match(html, /approved note/);
  await fetch(req.approve_url);
  assert.equal((await approvals()).waiting.length, 1, 'still waiting after two GET requests');

  const decided = await fetch(req.approve_url, { method: 'POST' });
  assert.deepEqual(await decided.json(), { status: 'approved' });
  const r = await call;
  assert.ok(!r.isError);
  assert.equal(textOf(r), 'Saved note 1.');
  const entry = await journalEntry('approved note');
  assert.equal(entry.approval, 'approved');
  assert.equal(entry.outcome, 'ok');

  // AP-8: the request stays listed after it ended, with how it ended.
  const list = await approvals();
  assert.equal(list.waiting.length, 0);
  assert.equal(list.ended[0].status, 'approved');
  assert.deepEqual(list.ended[0].request.arguments, { text: 'approved note' });
  assert.deepEqual(await hub.op('approval_list', { ended: false }), { waiting: [], ended: [] });
});

test('A-9: rejected through its address', async () => {
  const call = add('rejected note');
  const req = await waiting();
  await fetch(req.reject_url, { method: 'POST' });
  const r = await call;
  assert.ok(r.isError);
  assert.match(textOf(r), /Rejected/);
  assert.equal((await journalEntry('rejected note')).approval, 'rejected');
  assert.equal((await approvals()).ended[0].status, 'rejected');
});

test('A-9: decided where the requests are listed, which does the same as the address', async () => {
  const call = add('decided in the list');
  const req = await waiting();
  assert.deepEqual(await hub.op('approval_decide', { id: req.id, decision: 'approve' }), { status: 'approved' });
  assert.ok(!(await call).isError);
  assert.deepEqual(await hub.op('approval_decide', { id: req.id, decision: 'reject' }), { status: 'approved' }, 'a second decision changes nothing');
});

test('A-9: fails after the waiting time when nobody decides', async () => {
  await hub.op('settings_update', { approval_wait_s: 2 });
  const started = Date.now();
  const r = await add('nobody decides');
  assert.ok(r.isError);
  assert.match(textOf(r), /Timed out/);
  assert.ok(Date.now() - started >= 1900);
  assert.equal((await journalEntry('nobody decides')).approval, 'timed out');
  assert.equal((await approvals()).ended[0].status, 'timed out');
  await hub.op('settings_update', { approval_wait_s: 900 });
});

test('A-9: the approval function of the connection receives the request and decides in its answer', async () => {
  await hub.op('connection_update', { id: s.connectionId, approval_function_id: approver });
  const ok = await add('auto approved');
  assert.ok(!ok.isError, textOf(ok));
  const no = await add('deny this one');
  assert.match(textOf(no), /Rejected/);

  // FN-11: the function received the request as a CloudEvent, with the two addresses.
  const [first] = eventsOf(approver);
  assert.equal(first.method, 'POST');
  assert.equal(first.path, '/');
  assert.deepEqual(first.headers, { id: String(first.id), source: hub.url, specversion: '1.0' });
  assert.equal(first.endpoint, 'main');
  assert.equal(first.key, 'test agent');
  assert.equal(first.connection, 'notes');
  assert.equal(first.tool, 'add_note');
  assert.deepEqual(first.arguments, { text: 'auto approved' });
  assert.match(first.approve_url, /\/approval\//);
  assert.match(first.reject_url, /\/approval\//);
  assert.ok(Date.parse(first.expires_at) > Date.now());

  // AP-12: it is also told how each ended, without the addresses, which are of no use any more.
  await waitFor('the function to be told of both ends', () => eventsOf(approver, 'ended').length === 2);
  const { ce_id, ended_at, ...told } = eventsOf(approver, 'ended')[0];
  assert.equal(ce_id, `${first.id}-ended`);
  assert.ok(Math.abs(Date.parse(ended_at) - Date.now()) < 60_000);
  assert.deepEqual(told, { id: first.id, endpoint: 'main', key: 'test agent', connection: 'notes', tool: 'add_note', arguments: { text: 'auto approved' }, status: 'approved' });
  assert.equal(eventsOf(approver, 'ended')[1].status, 'rejected');

  // AP-8, AP-11: requests sent to a function are listed like the others.
  const ended = (await approvals()).ended;
  assert.deepEqual(ended.slice(0, 2).map((a: any) => [a.request.arguments.text, a.status, a.function]),
    [['deny this one', 'rejected', 'approver'], ['auto approved', 'approved', 'approver']]);

  // FN-12: a function that decides approvals for a connection cannot be removed.
  await assert.rejects(hub.op('function_remove', { id: approver }), /decides approvals for notes/);
});

test('A-9: the function decides later by calling an address', async () => {
  const r = await add('later, after asking someone');
  assert.ok(!r.isError, textOf(r));
  assert.equal((await approvals()).ended[0].status, 'approved');
});

test('A-9: a function that gives no decision leaves the request waiting, listed, for a person', async () => {
  const call = add('for a person to decide');
  const req = await waiting();
  assert.equal(req.function, 'approver');
  await sleep(500);
  assert.equal((await approvals()).waiting.length, 1, 'the function answered without a decision and the request still waits');
  await fetch(req.approve_url, { method: 'POST' });
  assert.ok(!(await call).isError);
});

test('A-9: when the function fails the request keeps waiting, and the failure is shown with it', async () => {
  const call = add('fail in the function');
  const req = await waitFor('the failure to be shown', async () => (await approvals()).waiting.find((a: any) => a.function_error));
  assert.match(req.function_error, /status 500/);
  await fetch((await approvalAddresses(hub, req.id)).reject_url, { method: 'POST' });
  assert.match(textOf(await call), /Rejected/);
});

test('A-9: what the function says about a request is shown beside it', async () => {
  const call = add('advise me');
  const first = await waiting();
  assert.deepEqual([first.asking, first.message], [true, null]);
  const said = await waitFor('the function to say something', async () => (await approvals()).waiting.find((a: any) => a.message));
  assert.deepEqual([said.asking, said.message, said.function_error], [false, 'It only adds a note.', null]);
  await hub.op('approval_decide', { id: said.id, decision: 'approve' });
  assert.ok(!(await call).isError);
  assert.equal((await approvals()).ended[0].message, 'It only adds a note.');

  // A decision that is none decides nothing and is not passed over in silence.
  const other = add('perhaps');
  const unclear = await waitFor('the failure to be shown', async () => (await approvals()).waiting.find((a: any) => a.function_error));
  assert.match(unclear.function_error, /decided "perhaps", which is neither/);
  assert.equal(unclear.message, 'Hard to say.');
  await hub.op('approval_decide', { id: unclear.id, decision: 'reject' });
  assert.match(textOf(await other), /Rejected/);

  // AP-13: only sites can be approved for good or in part, whoever decides.
  const forGood = add('always, for a call');
  const wrong = await waitFor('the failure to be shown', async () => (await approvals()).waiting.find((a: any) => a.function_error));
  assert.match(wrong.function_error, /decided "always", which is neither/);
  await assert.rejects(hub.op('approval_decide', { id: wrong.id, decision: 'always' }), /only those can be approved for good or in part/);
  await assert.rejects(hub.op('approval_decide', { id: wrong.id, decision: 'approve', sites: ['a.test'] }), /only those can be approved/);
  const { approve_url } = await approvalAddresses(hub, wrong.id);
  assert.equal((await fetch(`${approve_url}/always`, { method: 'POST' })).status, 404);
  assert.doesNotMatch(await (await fetch(approve_url, { headers: { Accept: 'text/html' } })).text(), /Allow always/);
  await hub.op('approval_decide', { id: wrong.id, decision: 'reject' });
  assert.match(textOf(await forGood), /Rejected/);
});

test('A-9: the function is told how a request ended that was not decided by it', async () => {
  const told = (text: string) => waitFor(`the function to be told of ${text}`, () => eventsOf(approver, 'ended').find((e) => e.arguments?.text === text)?.status);
  const decided = add('decided in the web interface');
  await hub.op('approval_decide', { id: (await waiting()).id, decision: 'approve' });
  assert.ok(!(await decided).isError);
  assert.equal(await told('decided in the web interface'), 'approved');

  await hub.op('settings_update', { approval_wait_s: 1 });
  assert.match(textOf(await add('nobody came')), /Timed out/);
  assert.equal(await told('nobody came'), 'timed out');
  await hub.op('settings_update', { approval_wait_s: 900 });

  const ac = new AbortController();
  const call = client.callTool({ name: 'notes_add_note', arguments: { text: 'given up' } }, undefined, { signal: ac.signal });
  await waiting();
  ac.abort();
  await assert.rejects(call);
  assert.equal(await told('given up'), 'cancelled');

  // Decided while the function is still passing the request on: it is told of the end after that.
  const early = add('slowly passed on');
  const { id } = await waiting();
  await hub.op('approval_decide', { id, decision: 'reject' });
  assert.match(textOf(await early), /Rejected/);
  assert.equal(await told('slowly passed on'), 'rejected');
  assert.deepEqual(eventsOf(approver, 'ended').slice(-2).map((e) => e.passed_on ?? e.status), [id, 'rejected']);

  // One that cannot be told changes nothing about the request, and the failure is shown with it.
  const broken = add('for a person, then fail');
  await hub.op('approval_decide', { id: (await waiting()).id, decision: 'approve' });
  assert.ok(!(await broken).isError);
  await waitFor('the failure to be shown', async () => /status 500/.test((await approvals()).ended[0].function_error ?? ''));
  assert.equal((await approvals()).ended[0].status, 'approved');
});

test('A-9: a function may keep the request open; when the request ends the function is let go', async () => {
  const call = add('hold until someone decides');
  const req = await waiting();
  await sleep(700);
  assert.equal((await approvals()).waiting.length, 1);
  await hub.op('approval_decide', { id: req.id, decision: 'approve' });
  assert.ok(!(await call).isError);
  await waitFor('the function to notice', async () => /the held request was let go/.test((await hub.op('function_get', { id: approver })).output));
});

test('A-9: two connections with different approval functions each reach their own', async () => {
  const second = await setupFunction(hub, 'second-approver');
  const other = await setupNotes(hub, { connection: 'other', endpoint: 'other' });
  await setRules(hub, other.connectionId, 'add_note', { approval: true });
  await hub.op('connection_update', { id: other.connectionId, approval_function_id: second });
  const otherClient = await mcpClient(other.endpointUrl, other.key);
  const before = eventsOf(approver).length;
  assert.ok(!(await otherClient.callTool({ name: 'other_add_note', arguments: { text: 'auto, through the second function' } })).isError);
  assert.ok(!(await add('auto, through the first function')).isError);
  await otherClient.close();
  assert.deepEqual(eventsOf(second).map((e) => e.connection), ['other']);
  assert.deepEqual(eventsOf(approver).slice(before).map((e) => e.connection), ['notes']);
  await hub.op('connection_update', { id: s.connectionId, approval_function_id: null });
});

test('A-9: a request whose agent stopped waiting is cancelled', async () => {
  const ac = new AbortController();
  const call = client.callTool({ name: 'notes_add_note', arguments: { text: 'abandoned' } }, undefined, { signal: ac.signal });
  const req = await waiting();
  ac.abort();
  await assert.rejects(call);
  await waitFor('cancellation', async () => (await approvals()).waiting.length === 0);
  assert.equal((await journalEntry('abandoned')).approval, 'cancelled');
  const late = await fetch(req.approve_url, { method: 'POST' });
  assert.deepEqual(await late.json(), { status: 'cancelled' }, 'a late decision changes nothing');
  const notes = await client.callTool({ name: 'notes_list_notes', arguments: {} });
  assert.ok(!(notes.structuredContent as any).notes.includes('abandoned'), 'the call was not made');
});

test('EP-8: a cancellation reaches only the call of the agent that sent it, also with a shared key', async () => {
  // Two agents with the same key number their requests alike.
  const twin = await mcpClient(s.endpointUrl, s.key);
  const ac = new AbortController();
  const mine = client.callTool({ name: 'notes_add_note', arguments: { text: 'call of the first agent' } }, undefined, { signal: ac.signal });
  const theirs = twin.callTool({ name: 'notes_add_note', arguments: { text: 'call of the second agent' } });
  await waitFor('two waiting requests', async () => (await approvals()).waiting.length === 2);
  ac.abort();
  await assert.rejects(mine);
  await waitFor('one cancellation', async () => (await approvals()).waiting.length === 1);
  const left = (await approvals()).waiting[0];
  assert.equal(left.request.arguments.text, 'call of the second agent');
  await hub.op('approval_decide', { id: left.id, decision: 'approve' });
  assert.ok(!(await theirs).isError);
  await twin.close();
});

test('A-9: a request whose agent closed its connection is cancelled', async () => {
  const headers: Record<string, string> = { Authorization: `Bearer ${s.key}`, 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' };
  const ac = new AbortController();
  const call = fetch(s.endpointUrl, {
    method: 'POST', signal: ac.signal, headers: { ...headers, 'Mcp-Protocol-Version': '2025-06-18' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'notes_add_note', arguments: { text: 'connection closed' } } }),
  }).then((r) => r.text()).catch(() => 'aborted');
  await waiting();
  ac.abort();
  assert.equal(await call, 'aborted');
  await waitFor('cancellation', async () => (await approvals()).waiting.length === 0);
  assert.equal((await journalEntry('connection closed')).approval, 'cancelled');
});

test('AP-5: a waiting call tells an agent that asked for progress that it is still in progress', async () => {
  let notifications = 0;
  // The agent gives up 20 seconds after the last sign of life; the decision comes after 24.
  const call = client.callTool({ name: 'notes_add_note', arguments: { text: 'slow decision' } }, undefined,
    { timeout: 20_000, resetTimeoutOnProgress: true, onprogress: () => { notifications++; } });
  const req = await waiting();
  await sleep(24_000);
  await hub.op('approval_decide', { id: req.id, decision: 'approve' });
  assert.ok(!(await call).isError, 'the agent was still waiting');
  assert.ok(notifications >= 1, `the agent received ${notifications} progress notification(s)`);
});

test('AP-12: what a hub that stops could not tell a function it tells after its next start', async () => {
  await hub.op('connection_update', { id: s.connectionId, approval_function_id: approver });
  for (const how of ['stop', 'kill'] as const) {
    const text = `waiting at the ${how}`;
    const again = await mcpClient(s.endpointUrl, s.key);
    const call = add(text, again).catch(() => 'broken off');
    await waitFor('the function to be asked', () => eventsOf(approver).some((e) => e.arguments.text === text));
    await hub[how]();
    await hub.start();
    await hub.signIn();
    await waitFor('the function to be told', () => eventsOf(approver, 'ended').some((e) => e.arguments?.text === text && e.status === 'cancelled'), 20_000);
    await again.close();
    await call;
  }
  // Each once, and nothing of the time before.
  await hub.stop();
  const before = eventsOf(approver, 'ended').length;
  await hub.start();
  await hub.signIn();
  await sleep(2500);
  assert.equal(eventsOf(approver, 'ended').length, before);
});
