// A-21 Administration: a box that is connected to the hub itself does what the admin does; one set of operations for the
// web interface and for boxes; the API needs the password of the admin.
import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { startHub, clientOf, connect, inBox, isUp, makeBox, setupNotes, textOf, waiting, ROOT, SMALL } from './helpers.ts';
import type { Client } from '@modelcontextprotocol/sdk/client/index.js';

const hub = await startHub('a21');
let client: Client;
let helper = 0;
let connection = 0;

before(async () => {
  await hub.signIn();
  helper = await makeBox(hub, 'Helper');
  ({ id: connection } = await connect(hub, helper, { id: 0 }));
  client = await clientOf(hub, helper, 'grimbox');
});
after(async () => { await client.close(); await hub.cleanup(); });

const operations = async (): Promise<{ name: string; description: string; on: boolean; approval: boolean }[]> => (await hub.op('connection_get', { id: connection })).operations;
const choose = (on: string[], approval: string[] = []) => hub.op('connection_operations_set', { id: connection, on, approval });
// Calls one of the tools of the hub, and returns what the operation returned.
async function tool(name: string, args: Record<string, unknown> = {}): Promise<any> {
  const r = await client.callTool({ name, arguments: args });
  if (r.isError) throw new Error(textOf(r));
  return r.structuredContent ?? JSON.parse(textOf(r));
}

test('A-21: every operation is a tool of the hub, and the other way round', async () => {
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
  const all = await operations();
  assert.deepEqual(all.map(({ name }) => name).sort(), defined);
  assert.ok(all.every(({ description }) => description));

  // AD-10: at first a box can only look, and sees nothing that is secret.
  const first = all.filter(({ on }) => on).map(({ name }) => name);
  assert.deepEqual(first.filter((name) => !/_(list|get|files|read)$/.test(name)), []);
  assert.deepEqual(first.filter((name) => /secret|terminal|signin|browser/.test(name)), ['claude_signin_get'], 'which says whether the hub is signed in');
  assert.deepEqual((await client.listTools()).tools.map(({ name }) => name).sort(), first.sort());

  // Each is reachable over the HTTP API under the same name: it knows it and refuses input that is not defined.
  for (const name of defined) {
    await assert.rejects(hub.op(name, { no_such_input: 1 }), (e: any) => e.status === 400, `${name} is an operation of the API`);
  }
  await assert.rejects(hub.op('no_such_operation'), /404/);
});

test('A-21: a box is made, connected and looked at with tools alone', async () => {
  await choose((await operations()).map(({ name }) => name));
  const { id } = await tool('box_create', { name: 'Made', container: 'own', files: SMALL, sites: null, env: [{ name: 'KEY', value: 'open-sesame', secret: true }] });
  await isUp(hub, id);
  const notes = await setupNotes(hub);
  const [slot] = (await tool('slot_list')).filter((it: any) => it.name === 'notes');
  const { id: made, ...its } = await tool('slot_connect', { slot_id: slot.id, box_id: id });
  assert.deepEqual(its, { name: 'notes', error: null });
  assert.equal((await inBox(hub, id, ['hub', 'call', 'notes.add_note', '{"text": "x"}'])).out, 'Saved note 1.');
  assert.deepEqual(await tool('connection_call', { id: made, tool: 'list_notes' }), { is_error: false, answer: { notes: ['x'] } });
  // A wrong input is refused with a readable reason, like for any tool.
  await assert.rejects(tool('box_get', { identifier: 1 }), /'id' is required; 'identifier' is not allowed/);
  await assert.rejects(tool('connection_get', { id: 9999 }), /no such connection/);

  // The journal has the calls, and what was done to the hub, without what is secret.
  const calls = (rows: any[]) => rows.map((e) => [e.caller, e.called, e.tool, e.outcome]);
  assert.deepEqual(calls(await tool('journal_read', { box_id: notes.boxId })), [['The admin', 'Notes of User: notes', 'list_notes', 'ok'], ['Made', 'Notes of User: notes', 'add_note', 'ok'], ['Notes of User', 'Notes of User', 'publish', 'ok']]);
  assert.deepEqual(calls(await tool('journal_read', { box_id: id })), [['Made', 'Notes of User: notes', 'add_note', 'ok']]);
  const own = (await tool('journal_read', { box_id: helper, limit: 100 })).filter((e: any) => e.called === 'grimbox').reverse();
  assert.deepEqual(own.map((e: any) => e.tool).slice(0, 3), ['box_create', 'slot_list', 'slot_connect']);
  assert.deepEqual(own[0].arguments.env, [{ name: 'KEY', value: '********', secret: true }]);
});

test('A-21: a box does what the admin has chosen for it, and does not decide about itself', async () => {
  const call = (name: string, args: object = {}) => inBox(hub, helper, ['hub', 'call', `grimbox.${name}`, JSON.stringify(args)]);
  await choose(['folder_create', 'approval_decide', 'approval_list'], ['folder_create']);
  assert.match((await call('box_list')).err, /grimbox has no tool box_list\. It has grimbox\.folder_create, /);
  const making = call('folder_create', { name: 'Work' });
  const { id, request } = await waiting(hub);
  assert.deepEqual(request, { who: 'Helper', slot: 'grimbox', tool: 'folder_create', arguments: { name: 'Work' } });
  assert.match((await call('approval_decide', { id, decision: 'approve' })).err, /cannot decide about its own request/);
  await hub.op('approval_decide', { id, decision: 'reject' });
  assert.match((await making).err, /Rejected/);
  assert.ok(!(await hub.op('folder_list')).some((it: any) => it.kind === 'folder'));
  await assert.rejects(choose(['fly']), /no operation named fly/);
});

test('AD-6: the API answers only to the admin', async () => {
  const post = (name: string, body: string, headers: Record<string, string> = { 'Content-Type': 'application/json' }) =>
    fetch(`${hub.url}/api/${name}`, { method: 'POST', headers, body });
  assert.equal((await post('slot_list', '{}')).status, 401, 'without a session');
  assert.equal((await post('slot_list', '{}', { 'Content-Type': 'application/json', Cookie: 'grimbox_session=made-up' })).status, 401, 'with a session the hub never opened');
  assert.equal((await fetch(`${hub.url}/api/files/${helper}/folder?name=.`)).status, 401, 'nor are the files of a box for others');
  assert.equal((await post('login', 'password=test-password', { 'Content-Type': 'application/x-www-form-urlencoded' })).status, 415, 'a form another web site could make a browser send');
  assert.equal((await post('login', '{"password": ')).status, 400, 'input that is not JSON');
  assert.equal((await post('login', JSON.stringify({ password: 'x'.repeat(100_000) }))).status, 413, 'more than a sign-in needs');

  // The session is a cookie that goes to the API alone, so a webhook never receives it.
  const opened = await post('login', JSON.stringify({ password: 'test-password' }));
  assert.equal(opened.status, 200);
  const [set, ...others] = opened.headers.getSetCookie();
  assert.deepEqual(others, []);
  assert.match(set, /^grimbox_session=[A-Za-z0-9_-]{40,}; Path=\/api; HttpOnly; SameSite=Strict; Max-Age=\d+$/);
  // A cookie of the same name that somebody else has set does not end it.
  const both = await fetch(`${hub.url}/api/session`, { headers: { Cookie: `grimbox_session=made-up; ${set.split(';')[0]}` } });
  assert.deepEqual(await both.json(), { signed_in: true });
  const session = { 'Content-Type': 'application/json', Cookie: set.split(';')[0] };
  assert.equal((await post('slot_list', '{}', session)).status, 200);
  assert.equal((await post('logout', '{}', session)).status, 200);
  assert.equal((await post('slot_list', '{}', session)).status, 401, 'signing out ends the session in the hub, not only in the browser');
});

test('AD-3: after ten wrong passwords within a minute every sign-in is refused', async () => {
  const login = (password: string) => fetch(`${hub.url}/api/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password }) });
  // However many guesses arrive at once, ten are looked at.
  const guesses = await Promise.all(Array.from({ length: 25 }, (_, i) => login(`guess ${i}`)));
  assert.deepEqual(guesses.map((r) => r.status).sort(), [...Array(10).fill(401), ...Array(15).fill(429)]);
  const right = await login('test-password');
  assert.equal(right.status, 429, 'the right password is refused as well, or guessing would go on');
  assert.match((await right.json()).error, /Too many wrong passwords/);
  // Who is signed in already goes on working.
  assert.ok((await hub.op('slot_list')).length > 0);
});
