// A-11 Approval: a call waits until the admin has decided, for no longer than the waiting time and whoever called.
import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import { startHub, clientOf, connect, decide, makeBox, serverOf, setupNotes, sleep, textOf, waitFor, waiting } from './helpers.ts';
import type { Client } from '@modelcontextprotocol/sdk/client/index.js';

const hub = await startHub('a11');
let client: Client;
let s: Awaited<ReturnType<typeof setupNotes>>;

before(async () => {
  await hub.signIn();
  s = await setupNotes(hub, { rules: { add_note: { approval: true } } });
  client = await s.client();
});
after(async () => { await client.close(); await hub.cleanup(); });

const list = () => hub.op('approval_list');
const add = (text: string, by = client) => by.callTool({ name: 'add_note', arguments: { text } });
const entry = async (q: string) => (await hub.op('journal_read', { q }))[0];

test('A-11: a call waits, and what the admin decides is what happens', async () => {
  const call = add('approved note');
  const it = await waiting(hub);
  assert.deepEqual(it.request, { who: 'User', slot: 'Notes of User: notes', tool: 'add_note', arguments: { text: 'approved note' } });
  assert.deepEqual([(await entry('approved note')).approval, (await entry('approved note')).outcome], ['waiting', 'running']);
  assert.deepEqual(await hub.op('approval_decide', { id: it.id, decision: 'approve' }), { status: 'approved' });
  assert.equal(textOf(await call), 'Saved note 1.');
  assert.deepEqual(await list(), []);
  // AP-7: how it ended is in the journal.
  assert.deepEqual([(await entry('approved note')).approval, (await entry('approved note')).outcome], ['approved', 'ok']);
  assert.deepEqual((await hub.op('journal_read', { outcome: 'approval' })).map((e: any) => e.id), [it.id]);
  assert.deepEqual(await hub.op('approval_decide', { id: it.id, decision: 'reject' }), { status: 'approved' }, 'a second decision changes nothing');

  const other = add('rejected note');
  await decide(hub, 'reject');
  assert.match(textOf(await other), /^Rejected: the call of add_note was not approved/);
  assert.deepEqual([(await entry('rejected note')).approval, (await entry('rejected note')).outcome], ['rejected', 'rejected']);
});

test('A-11: a call is approved this once and as it is', async () => {
  const call = add('this once');
  const { id } = await waiting(hub);
  await assert.rejects(hub.op('approval_decide', { id, decision: 'always' }), /only sites can be approved for good or in part/);
  await assert.rejects(hub.op('approval_decide', { id, decision: 'approve', sites: ['a.test'] }), /only sites can be approved/);
  await assert.rejects(hub.op('approval_decide', { id: 999_999, decision: 'approve' }), /nothing to decide/);
  await hub.op('approval_decide', { id, decision: 'approve' });
  assert.ok(!(await call).isError);
});

test('A-11: it fails after the waiting time when nobody decides', async () => {
  await hub.op('settings_update', { approval_wait_s: 2 });
  const started = Date.now();
  assert.match(textOf(await add('nobody decides')), /^Timed out/);
  assert.ok(Date.now() - started >= 1900);
  assert.equal((await entry('nobody decides')).approval, 'timed out');
  await hub.op('settings_update', { approval_wait_s: 900 });
});

test('A-11: a request ends when whoever called stops waiting', async () => {
  const ac = new AbortController();
  const call = client.callTool({ name: 'add_note', arguments: { text: 'abandoned' } }, undefined, { signal: ac.signal });
  const { id } = await waiting(hub);
  ac.abort();
  await assert.rejects(call);
  await waitFor('the cancellation', async () => (await list()).length === 0);
  assert.equal((await entry('abandoned')).approval, 'cancelled');
  assert.deepEqual(await hub.op('approval_decide', { id, decision: 'approve' }), { status: 'cancelled' }, 'a late decision changes nothing');

  // The same when its connection is closed.
  const { url, headers } = serverOf(hub, s.userId, 'notes');
  const gone = new AbortController();
  const closed = fetch(url, {
    method: 'POST', signal: gone.signal, headers: { ...headers, 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', 'Mcp-Protocol-Version': '2025-06-18' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'add_note', arguments: { text: 'connection closed' } } }),
  }).then((r) => r.text()).catch(() => 'aborted');
  await waiting(hub);
  gone.abort();
  assert.equal(await closed, 'aborted');
  await waitFor('the cancellation', async () => (await list()).length === 0);
  const { notes } = (await client.callTool({ name: 'list_notes', arguments: {} })).structuredContent as { notes: string[] };
  assert.deepEqual(notes, ['approved note', 'this once'], 'neither call was made');
});

test('AP-4: a cancellation reaches only the call it is for', async () => {
  // Claude in two chats of a box, and Claude in another box: all number their requests alike.
  const other = await makeBox(hub, 'Other');
  await connect(hub, other, { id: s.slotId });
  const [twin, stranger] = await Promise.all([s.client(), clientOf(hub, other, 'notes')]);
  const ac = new AbortController();
  // The first client has had more to say until now.
  const first = await s.client();
  const mine = first.callTool({ name: 'add_note', arguments: { text: 'of the first' } }, undefined, { signal: ac.signal });
  const theirs = [add('of its twin', twin), add('of another box', stranger)];
  await waitFor('three requests', async () => (await list()).length === 3);
  ac.abort();
  await assert.rejects(mine);
  await waitFor('one cancellation', async () => (await list()).length === 2);
  assert.deepEqual((await list()).map((it: any) => it.request.arguments.text).sort(), ['of another box', 'of its twin']);
  for (const { id } of await list()) await hub.op('approval_decide', { id, decision: 'approve' });
  for (const call of theirs) assert.ok(!(await call).isError);
  await Promise.all([twin, stranger, first].map((it) => it.close()));
});

test('AP-5: a waiting call tells whoever asked for progress that it is still in progress', async () => {
  let notifications = 0;
  // The caller gives up 20 seconds after the last sign of life; the decision comes after 24.
  const call = client.callTool({ name: 'add_note', arguments: { text: 'slow decision' } }, undefined,
    { timeout: 20_000, resetTimeoutOnProgress: true, onprogress: () => { notifications++; } });
  const { id } = await waiting(hub);
  await sleep(24_000);
  await hub.op('approval_decide', { id, decision: 'approve' });
  assert.ok(!(await call).isError, 'the caller was still waiting');
  assert.ok(notifications >= 1, `the caller received ${notifications} progress notification(s)`);
});

test('AP-3: with the hub what waits ends', async () => {
  const call = add('waiting at the end').catch(() => 'broken off');
  await waiting(hub);
  await hub.stop();
  await call;
  await hub.start();
  await hub.signIn();
  assert.deepEqual(await list(), []);
  assert.equal((await entry('waiting at the end')).approval, 'cancelled');
});
