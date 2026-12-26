// A-26 What goes through without a question, and how often: the limit that every tool and every webhook has, more calls that
// the admin allows, and calls of one form that need no approval any more.
import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { chromium } from 'playwright';
import { hasForm, inWords, readMask } from '../src/masks.ts';
import { readSchema } from '../src/values.ts';
import { startHub, askingModel, buildInterface, call as callTool, clientOf, connect, decide as decideNext, dockerHostAddress, inBox, makeBox, openChat, port, publish, put, setupNotes, sleep, slotOf, waitFor, waiting, PASSWORD, ROOT } from './helpers.ts';
import { startModel } from './doubles.ts';
import type { Client } from '@modelcontextprotocol/sdk/client/index.js';

buildInterface();

const hub = await startHub('a26');
const model = await startModel(dockerHostAddress(), await port());
let s: Awaited<ReturnType<typeof setupNotes>>;
let client: Client;
let other: number;
before(async () => {
  await hub.signIn();
  s = await setupNotes(hub, { rules: { send_message: { approval: true } } });
  client = await s.client();
  other = await makeBox(hub, 'Other');
  await connect(hub, other, { id: s.slotId });
});
after(async () => {
  await client.close();
  model.close();
  await hub.cleanup();
});

const call = (name: string, args: object = {}) => callTool(client, name, args);
const list = async (): Promise<any[]> => (await hub.op('approval_list')).map(({ request }: any) => request);
const decide = (how: 'approve' | 'always' | 'reject') => decideNext(hub, how);
const allowed = async (id = s.userId) => (await hub.op('box_get', { id })).connections[0].allowed;
const entries = async (q: string) => (await hub.op('journal_read', { q, limit: 200 })).map((e: any) => [e.outcome, e.approval]);
// What the box says to the hub, and what it hears.
const ask = async (what: object | string, box = s.userId) => { const { out, err } = await inBox(hub, box, ['hub', 'ask', 'calls', typeof what === 'string' ? what : JSON.stringify(what)]); return (out + err).trim(); };
const standing = async () => (await inBox(hub, s.userId, ['hub'])).out;

test('A-26: a tool that says no limit has the one of the hub, and what goes beyond it waits for the admin', async () => {
  assert.equal((await hub.op('settings_get')).calls_per_hour, 30);
  await hub.op('settings_update', { calls_per_hour: 3 });
  for (const text of ['one', 'two', 'three']) assert.match(await call('add_note', { text }), /^Saved note/);
  // Those that come together wait for one request.
  const beyond = Promise.all([call('add_note', { text: 'four' }), call('add_note', { text: 'five' })]);
  await waiting(hub);
  await sleep(300);
  assert.deepEqual(await list(), [{ who: 'User', slot: 'Notes of User: notes', tool: 'add_note', limit: '3 per hour', always: '6 per hour', made: 3, calls: ['{"text":"one"}', '{"text":"two"}', '{"text":"three"}'] }]);
  assert.match(await call('list_notes').then(({ notes }) => notes.join()), /^one,two,three$/, 'nothing was called meanwhile, and another tool has its own limit');
  await decide('approve');
  for (const answer of await beyond) assert.match(answer, /^Saved note/);
  // It lets as many more through as the limit is, whoever waits, and then it asks again.
  assert.match(await call('add_note', { text: 'six' }), /^Saved note/);
  const seventh = call('add_note', { text: 'seven' });
  assert.deepEqual((({ made, always }) => ({ made, always }))(await decide('reject')), { made: 6, always: '12 per hour' });
  assert.match((await seventh).refused, /^Rejected: the admin has not allowed more calls of add_note than 3 per hour\. The next one goes through in \d+ s\.$/);
  // Nobody is asked again before the time is over.
  assert.match((await call('add_note', { text: 'eight' })).refused, /^Refused: the admin has not allowed more calls of add_note than 3 per hour\./);
  assert.deepEqual(await list(), []);
  assert.deepEqual([await entries('"four"'), await entries('"seven"'), await entries('"eight"')], [[['ok', 'approved']], [['rejected', 'rejected']], [['refused', null]]]);
  // The other box has a count of its own.
  const its = await clientOf(hub, other, 'notes');
  assert.match(await callTool(its, 'add_note', { text: 'of the other' }), /^Saved note/);
  await its.close();
});

test('A-26: a limit that was allowed for good holds for this box alone, until it is taken back', async () => {
  for (let i = 0; i < 2; i++) await call('list_notes');
  await hub.op('settings_update', { calls_per_hour: 1 });
  const beyond = call('list_notes');
  await decide('always');
  assert.ok((await beyond).notes);
  const [{ id, ...kept }] = await allowed();
  assert.deepEqual(kept, { tool: 'list_notes', limit: '4 per hour' }, 'twice as many as before, and more than were made');
  assert.deepEqual(await allowed(other), []);
  assert.match(await standing(), /^ {2}The admin has allowed list_notes: 4 per hour$/m);
  assert.match(await standing(), /^A tool that says no limit can be called 1 per hour\. More calls wait until the admin lets them through\.$/m);
  // It never holds the tool back when the hub lets more through than that.
  const limit = async () => (await hub.op('connection_get', { id: s.connectionId })).tools.find((t: any) => t.name === 'list_notes').limit;
  for (const [calls_per_hour, its, of] of [[4, '4 per hour', 0], [9, '9 per hour', 0], [1, '4 per hour', 1]] as const) {
    await hub.op('settings_update', { calls_per_hour });
    assert.deepEqual([await limit(), (await allowed()).length], [its, of]);
  }
  await hub.op('allowance_remove', { id });
  await assert.rejects(hub.op('allowance_remove', { id }), /nothing allowed with this identifier/);
  assert.deepEqual(await allowed(), []);
});

test('A-26: calls that wait go in turn, and count from the moment they go', async () => {
  const its = await clientOf(hub, other, 'notes');
  // Lets the calls of this box have been made so much earlier.
  const earlier = (ms: number) => {
    const db = new DatabaseSync(path.join(hub.dataDir, 'grimbox.db'));
    try { db.prepare(`UPDATE journal SET at = at - ?1, went = went - ?1 WHERE caller = 'Other'`).run(ms); } finally { db.close(); }
  };
  await hub.op('settings_update', { calls_per_hour: 2 });
  const went: number[] = [];
  const set = (amount: number) => callTool(its, 'set_limit', { amount }).then(() => went.push(amount));
  for (const amount of [1, 2]) await set(amount);
  const beyond = Promise.all([3, 4, 5, 6, 7].map(set));
  const { id } = await waiting(hub);
  // However long they have waited, no more of them go than were allowed.
  earlier(3_600_000);
  await hub.op('approval_decide', { id, decision: 'approve' });
  await waitFor('two of them', () => went.length === 4);
  await sleep(200);
  assert.deepEqual([went, (await list())[0].made], [[1, 2, 3, 4], 2]);
  // A larger limit holds for those that wait too, and nobody is asked with the one before.
  await hub.op('settings_update', { calls_per_hour: 4 });
  await waitFor('two more', () => went.length === 6);
  assert.deepEqual([went, (await list()).map(({ limit }) => limit)], [[1, 2, 3, 4, 5, 6], ['4 per hour']]);
  await decide('approve');
  await beyond;
  // A limit per minute soon lets the next one through by itself.
  await s.restrict({ send_message: { approval: true }, token_status: { limit: '1 per minute' } });
  await callTool(its, 'token_status');
  earlier(56_000);
  const next = callTool(its, 'token_status');
  await waiting(hub);
  assert.match(await next, /not set/);
  await decide('reject');
  await its.close();
});

test('A-26: a slot says a limit of its own, and a request does not end with the call for which it was made', async () => {
  await hub.op('settings_update', { calls_per_hour: 30 });
  await s.restrict({ send_message: { approval: true, limit: '1 per day' }, token_status: { limit: '1 per minute' } });
  await call('token_status');
  const gone = new AbortController();
  const left = client.callTool({ name: 'token_status', arguments: {} }, undefined, { signal: gone.signal });
  const { id } = await waiting(hub);
  gone.abort();
  await assert.rejects(left);
  assert.equal((await list()).length, 1);
  await hub.op('approval_decide', { id, decision: 'approve' });
  assert.match(await call('token_status'), /not set/);
  // What needs approval is asked about anyway. Whoever decides is told that it goes beyond the limit.
  for (const beyond of [undefined, '1 per day']) {
    const sent = call('send_message', { channel: 'a', text: 'b' });
    assert.equal((await decide('approve')).beyond, beyond);
    await sent;
  }
  // When nobody decides, the next call asks again.
  await hub.op('settings_update', { approval_wait_s: 1 });
  await s.restrict({ send_message: { approval: true }, fail: { limit: '1 per day' } });
  await call('fail');
  for (let i = 0; i < 2; i++) assert.match((await call('fail')).refused, /^Timed out: nobody has decided about more calls of fail than 1 per day/);
  await hub.op('settings_update', { approval_wait_s: 900 });
});

test('A-26: calls of a form that was allowed need no approval, and all others do', async () => {
  const mask = { tool: 'notes.send_message', arguments: { channel: { $eval: 'where' }, text: 'It is done.' }, values: { where: { enum: ['support', 'sales'] } }, why: 'To tell people\nwhat is done' };
  const asking = ask(mask);
  await waiting(hub);
  assert.match(await standing(), /^ {2}The admin is asked about calls of send_message without approval$/m);
  assert.deepEqual(await decide('always'), { who: 'User', slot: 'Notes of User: notes', tool: 'send_message', form: mask.arguments, values: { where: ['one of', '"support"', '"sales"'] }, why: 'To tell people what is done' });
  assert.equal(await asking, 'The admin has allowed such calls of notes.send_message: from now on they go through at once.');
  assert.match(await call('send_message', { channel: 'sales', text: 'It is done.' }), /received/);
  assert.match(await call('send_message', { text: 'It is done.', channel: 'support' }), /received/);
  for (const args of [{ channel: 'all', text: 'It is done.' }, { channel: 'sales', text: 'It is done!' }, { channel: 'sales', text: 'It is done.', urgent: true }]) {
    const other = call('send_message', args);
    assert.deepEqual((await decide('reject')).arguments, args);
    assert.match((await other).refused, /^Rejected/);
  }
  assert.equal(await ask(mask), 'Such calls of notes.send_message are allowed already.');
  assert.match(await standing(), /^ {2}The admin has allowed send_message without approval, when it is called with \{"channel":\{"\$eval":"where"\},"text":"It is done\."\}; where: one of "support", "sales"$/m);
  // They count, so that a form with an open value cannot be used without end.
  await s.restrict({ send_message: { approval: true, limit: '5 per day' } });
  await call('send_message', { channel: 'sales', text: 'It is done.' });
  const beyond = call('send_message', { channel: 'sales', text: 'It is done.' });
  assert.deepEqual((({ limit, always }) => [limit, always])(await decide('reject')), ['5 per day', '10 per day']);
  assert.match((await beyond).refused, /more calls of send_message than 5 per day/);
  await s.restrict({ send_message: { approval: true } });
  // It is for this box alone, and holds until it is taken back.
  const its = await clientOf(hub, other, 'notes');
  const elsewhere = callTool(its, 'send_message', { channel: 'sales', text: 'It is done.' });
  assert.equal((await decide('reject')).who, 'Other');
  await elsewhere;
  await its.close();
  await hub.op('allowance_remove', { id: (await allowed())[0].id });
  const again = call('send_message', { channel: 'sales', text: 'It is done.' });
  assert.ok('arguments' in await decide('approve'));
  assert.match(await again, /received/);
  // What was not allowed is answered, and stands in the journal.
  const no = ask(mask);
  await decide('reject');
  assert.equal(await no, 'The admin has not allowed such calls of notes.send_message. Each of them waits for approval as before.');
  assert.deepEqual([await allowed(), await entries('ask_calls')], [[], [['rejected', 'rejected'], ['ok', 'approved']]]);
});

test('A-26: a box asks for more calls before it needs them', async () => {
  const more = (limit: string) => ({ tool: 'notes.count_notes', limit, why: 'The yearly report' });
  await s.restrict({ send_message: { approval: true }, set_limit: { limit: '2 per minute' } });
  const wish = { tool: 'notes.set_limit', limit: '5 per minute', why: 'Many amounts' };
  const set = () => call('set_limit', { amount: 1 });
  await set();
  const once = ask(wish);
  assert.deepEqual(await decide('approve'), { who: 'User', slot: 'Notes of User: notes', tool: 'set_limit', limit: '2 per minute', always: '5 per minute', why: 'Many amounts' });
  assert.equal(await once, 'The admin has allowed more calls of notes.set_limit: 5 within one minute from now.');
  for (let i = 0; i < 5; i++) assert.match(await set(), /received/, 'they are counted from now on');
  const sixth = set();
  assert.equal((await decide('reject')).made, 6);
  assert.match((await sixth).refused, /^Rejected/);
  const good = ask({ ...wish, limit: '50 per minute' });
  await decide('always');
  assert.equal(await good, 'The admin has allowed more calls of notes.set_limit: 50 per minute from now on.');
  assert.match(await set(), /received/, 'also after a refusal');
  assert.equal(await ask(wish), 'notes.set_limit can be called 50 per minute already.');
  assert.match(await ask({ ...wish, limit: '900 per hour' }), /^Nobody was asked: the limit of notes\.set_limit is 50 per minute, so say how many calls you need per minute\.$/);
  assert.match(await ask(more('9 per hour')), /^Nobody was asked: tool has to be one of yours, such as notes\.add_note, /, 'the server does not have it');
  // What it says itself takes the place of what one of its calls has begun.
  await s.restrict({ send_message: { approval: true }, list_notes: { limit: '1 per day' } });
  const waits = call('list_notes');
  await waiting(hub);
  const its = ask({ tool: 'notes.list_notes', limit: '9 per day', why: 'Each of my notes' });
  await waitFor('its own words', async () => (await list())[0]?.why === 'Each of my notes');
  assert.equal((await list()).length, 1);
  await decide('always');
  assert.ok((await waits).notes);
  assert.equal(await its, 'The admin has allowed more calls of notes.list_notes: 9 per day from now on.');
  await s.restrict({ send_message: { approval: true } });
});

test('A-26: what cannot be asked for is explained, and nobody is asked', async () => {
  const mask = (values: object | undefined, form: unknown = { channel: { $eval: 'a' }, text: 'x' }) => ({ tool: 'notes.send_message', arguments: form, values, why: 'x' });
  const text = { type: 'string', maxLength: 5 };
  const wrong: [object | string, RegExp][] = [
    ['no JSON', /what you ask for has to be a JSON object/], [{ ...mask({ a: text }), when: 'now' }, /when is not known here; known are tool, arguments, values, limit, why/],
    [{ ...mask({ a: text }), why: ' \n' }, /why is missing/], [{ tool: 'notes.send_message', why: 'x' }, /ask for one of two/], [{ ...mask({ a: text }), limit: '5 per hour' }, /ask for one of two/],
    [{ tool: 'send_message', why: 'x', limit: '5 per hour' }, /tool has to be one of yours/], [{ tool: 'notes.add_note', limit: 'often', why: 'x' }, /limit is written like 10 per hour/],
    [mask(undefined), /"a" is not described in values/], [mask({ a: { type: 'string' } }), /a is a text without a limit/], [mask({ a: text, b: text }), /b is described in values and stands nowhere/],
    [mask({ a: { type: 'string', pattern: '^x$' } }), /a has the word pattern, which cannot stand here/], [mask({ a: text }, { $eval: 'a' }), /arguments has to be the call as you make it/],
    [mask({ a: text }, { channel: { $eval: 'a' }, text: 'Hello ${a}' }), /a stands inside a text\. A value takes a whole place/], [mask({ a: text }, { channel: { $eval: 'a', or: 1 } }), /\$eval stands alone/],
    [mask({ a: text }, { channel: { $eval: 'toString' } }), /"toString" is not described/],
  ];
  for (const [what, why] of wrong) assert.match(await ask(what), new RegExp(`^Nobody was asked: .*${why.source}`), JSON.stringify(what));
  assert.equal(await ask({ ...mask({ a: text }), tool: 'notes.list_notes' }), 'notes.list_notes needs no approval. The limit is 30 per hour; when you need more calls, ask for that with limit.');
  // A step of a session depends on those before it, and the hub could be told to allow everything.
  await publish(hub, other, { slots: { desk: { title: 'Desk', run: 'cat', session: true, approval: true } } });
  await connect(hub, s.userId, await slotOf(hub, other, 'desk'));
  assert.match(await ask({ tool: 'desk.ask', arguments: { step: 'start' }, why: 'x' }), /^Nobody was asked: a session is approved step by step/);
  const { id } = await connect(hub, s.userId, { id: 0 });
  await hub.op('connection_operations_set', { id, on: ['approval_decide'], approval: ['approval_decide'] });
  assert.match(await ask({ tool: 'grimbox.approval_decide', arguments: { decision: 'approve' }, why: 'x' }), /^Nobody was asked: calls of the hub itself are approved one by one/);
  assert.deepEqual(await list(), []);
  await hub.op('connection_remove', { id });
});

test('A-26: whoever decides is told which connection a call goes over, and when it goes beyond the limit', async () => {
  // A beginning of a session that was rejected does not count.
  await put(hub, other, { 'programs/desk.mjs': 'process.stdin.once("data", () => { console.log(JSON.stringify({ result: "done" })); process.exit(); });' });
  await publish(hub, other, { slots: { desk: { title: 'Desk', run: 'node programs/desk.mjs', session: true, approval: true, limit: '1 per day' } } });
  const desk = await clientOf(hub, s.userId, 'desk');
  for (const [decision, beyond] of [['reject', undefined], ['approve', undefined], ['reject', '1 per day']] as const) {
    const start = callTool(desk, 'ask', { step: 'start' });
    assert.equal((await decide(decision)).beyond, beyond);
    await start;
  }
  await desk.close();
  // One box can use a slot twice, with other values, such as a real database and one for trying things out.
  const { id } = await connect(hub, s.userId, { id: s.slotId }, {}, 'trial');
  const trial = await clientOf(hub, s.userId, 'trial');
  const send = (by: Client, text: string) => callTool(by, 'send_message', { channel: 'x', text });
  for (const [by, name] of [[client, 'notes'], [trial, 'trial']] as const) {
    const sent = send(by, 'y');
    assert.equal((await decide('reject')).slot, `Notes of User: notes (${name})`);
    await sent;
  }
  // Of calls that wait together the others go beyond the limit once the first is approved.
  await s.restrict({ send_message: { approval: true, limit: '1 per day' } });
  const both = ['a', 'b'].map((text) => send(trial, text));
  await waitFor('both', async () => (await list()).length === 2);
  assert.deepEqual((await list()).map(({ beyond }) => beyond), [undefined, undefined]);
  await decide('approve');
  assert.deepEqual((await list()).map(({ beyond }) => beyond), ['1 per day']);
  await decide('reject');
  await Promise.all(both);
  await s.restrict({ send_message: { approval: true } });
  await trial.close();
  await hub.op('connection_remove', { id });
});

test('A-26: a box hears in its chat what was decided, and what it waits for ends with its connection', async () => {
  const { id } = await hub.op('box_create', { name: 'Asking', container: 'own', files: (await hub.op('box_get', { id: other })).files, sites: null, env: askingModel(model), idle_s: 3 });
  const made = await connect(hub, id, { id: s.slotId });
  const chat = await openChat(hub, id);
  // Asked twice, it is told once.
  const asked = await chat.say(`run: for i in 1 2; do hub ask calls '${JSON.stringify({ tool: 'notes.send_message', arguments: { channel: 'a', text: { $eval: 'text' } }, values: { text: { type: 'string', maxLength: 100 } }, why: 'News' })}' & done; wait`);
  assert.match(asked.find(({ kind }) => kind === 'tool')!.result!, /^The admin has not decided yet\. You are told in this chat when it is done/);
  await waitFor('the box to sleep', async () => (await hub.op('box_get', { id })).state === 'asleep', 30_000);
  await decide('always');
  await waitFor('the box to be told', async () => (await chat.items()).at(-1)?.text?.startsWith('You said: '), 60_000);
  assert.match((await chat.items()).at(-1)!.text!, /<grimbox>\s*The admin has allowed such calls of notes\.send_message: from now on they go through at once\.\s*<\/grimbox>/);
  await sleep(1000);
  assert.equal((await chat.items()).filter(({ text }) => text?.startsWith('You said: ')).length, 1);
  chat.close();
  void inBox(hub, id, ['hub', 'ask', 'calls', JSON.stringify({ tool: 'notes.send_message', arguments: { channel: 'b', text: 'c' }, why: 'x' })]).catch(() => {});
  await waiting(hub);
  await hub.op('connection_remove', { id: made.id });
  assert.deepEqual(await list(), []);
  await hub.op('box_remove', { id });
});

test('WH-7: a webhook takes so many requests, and refuses the others', async () => {
  const answer = 'console.log(JSON.stringify({ body: "thanks" })); process.exit();';
  await inBox(hub, other, ['sh', '-c', 'mkdir -p /workspace/programs; cat > /workspace/programs/hook.mjs'], answer);
  const said = await publish(hub, other, { webhooks: { shop: { title: 'Shop', run: 'node programs/hook.mjs', ephemeral: true, limit: '2 per hour' }, bank: { title: 'Bank', run: 'node programs/hook.mjs', ephemeral: true } } });
  assert.match(said, /^webhooks\.shop, “Shop”: a program answers, up to 2 per hour\./m);
  assert.match(said, /^webhooks\.bank, “Bank”: a program answers, up to 30 per hour\./m);
  const webhook = async () => (await hub.op('box_get', { id: other })).webhooks.find((w: any) => w.name === 'shop');
  const { value } = await hub.op('secret_show', { kind: 'webhook_address', id: (await webhook()).id });
  const send = () => fetch(value, { method: 'POST', body: 'x' });
  for (let i = 0; i < 2; i++) assert.deepEqual([(await send()).status], [200]);
  for (let i = 0; i < 3; i++) {
    const { status, headers } = await send();
    assert.equal(status, 429);
    assert.ok(Number(headers.get('retry-after')) > 3500, String(headers.get('retry-after')));
  }
  assert.deepEqual((({ limit, error }) => [limit, error])(await webhook()), ['2 per hour', 'more than 2 per hour came, and the others were refused']);
  assert.deepEqual((await entries('webhooks.shop')).map(([outcome]: string[]) => outcome), ['refused', 'ok', 'ok'], 'a stranger cannot fill the journal');

  // Requests that come together and hold back their last sign do not slip past it.
  await publish(hub, other, { webhooks: { slow: { title: 'Slow', run: 'node programs/hook.mjs', ephemeral: true, limit: '2 per hour' } } });
  const { id } = (await hub.op('box_get', { id: other })).webhooks.find((w: any) => w.name === 'slow');
  const address = new URL((await hub.op('secret_show', { kind: 'webhook_address', id })).value);
  const slow = await Promise.all(Array.from({ length: 6 }, () => new Promise<{ end: () => void; status: Promise<string> }>((resolve) => {
    const socket = net.connect(Number(address.port), address.hostname, () => {
      socket.write(`POST ${address.pathname} HTTP/1.1\r\nHost: ${address.host}\r\nContent-Length: 1\r\nConnection: close\r\n\r\n`);
      resolve({ end: () => socket.write('x'), status });
    });
    let said = '';
    const status = new Promise<string>((done) => { socket.on('data', (d) => { said += d; }).on('close', () => done(said.slice(9, 12))); });
  })));
  await sleep(500);
  for (const { end } of slow) end();
  assert.deepEqual((await Promise.all(slow.map(({ status }) => status))).sort(), ['200', '200', '429', '429', '429', '429']);
});

test('AP-10: a mask lets through what it says and nothing else', () => {
  const read = (form: object, values: Record<string, object> = {}) => readMask(form, values);
  const nested = read({ parent: { id: 7 }, blocks: [{ text: { content: { $eval: 'title' } } }], again: { $eval: 'title' }, $set: { a: 1 } }, { title: { type: 'string', maxLength: 5 } });
  const its = (title: unknown, more: object = {}) => ({ parent: { id: 7 }, blocks: [{ text: { content: title } }], again: title, $set: { a: 1 }, ...more });
  assert.ok(hasForm(nested, its('Hello')));
  for (const [why, call] of Object.entries({
    long: its('Hello!'), type: its(5), twice: its('Hello', { again: 'Other' }), more: its('Hello', { x: 1 }), less: { ...its('Hello'), $set: undefined }, list: its('Hello', { blocks: [] }), deep: its('Hello', { parent: { id: 7, of: 1 } }),
    number: its('Hello', { parent: { id: '7' } }), nothing: undefined, text: 'Hello',
  })) assert.equal(hasForm(nested, call), false, why);
  assert.ok(hasForm(read({ order: { $eval: 'order' } }, { order: { properties: { id: { type: 'integer', minimum: 1 } }, type: 'object' } }), { order: { id: 3 } }));
  assert.equal(hasForm(read({ order: { $eval: 'order' } }, { order: { properties: { id: { type: 'integer', minimum: 1 } }, type: 'object' } }), { order: { id: 3, or: 1 } }), false);
  assert.equal(hasForm(read(JSON.parse('{"a": {"__proto__": {"b": 1}}}')), { a: {} }), false);
  // JSON can say a number that is endless to the hub and nothing to the server.
  const amount = read({ amount: { $eval: 'n' } }, { n: { type: 'number', minimum: 1 } });
  assert.deepEqual(['5', '1e999', 'null'].map((n) => hasForm(amount, JSON.parse(`{"amount": ${n}}`))), [true, false, false]);
  assert.throws(() => read({ a: Array.from({ length: 2000 }, () => 'aaaaaaaaaa') }), /up to 50 names, 20 levels and 20000 characters/);
  assert.throws(() => read(JSON.parse(`{"a":${'['.repeat(30)}${']'.repeat(30)}}`)), /20 levels/);
  // What a person reads says all that can stand there.
  for (const [schema, words] of [
    [{ type: 'integer', minimum: 1 }, 'a whole number from 1'], [{ type: 'number', maximum: 500 }, 'a number up to 500, also below zero'], [{ type: 'integer' }, 'any whole number'],
    [{ type: 'number', exclusiveMinimum: 0, exclusiveMaximum: 10, multipleOf: 0.5 }, 'a number above 0, below 10, a multiple of 0.5'], [{ type: 'string', maxLength: 100 }, 'any text, up to 100 characters'],
    [{ type: 'string', format: 'date' }, 'any date'], [{ enum: ['a, b', 3, null] }, 'one of "a, b", 3, null'], [{ type: ['boolean', 'null'] }, 'true or false, or nothing'],
    [{ type: 'array', items: { type: 'integer' } }, 'a list of any length, each any whole number'], [{ type: 'array', maxItems: 3, items: { enum: ['x'] } }, 'a list of up to 3 items, each one of "x"'],
    [{ type: 'object', properties: { to: { type: 'string', maxLength: 5 }, at: { type: 'string', format: 'date-time' } } }, 'fields: to, any text, up to 5 characters; at, any date with a time'],
  ] as const) assert.equal(inWords(readSchema(schema, 'it', undefined, true)), words);
});

test('A-26: in a browser the admin decides about it in the corner, and takes it back with the connection', async () => {
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1280, height: 860 } });
  const wrong: string[] = [];
  try {
    page.setDefaultTimeout(15_000);
    page.on('pageerror', (e) => wrong.push(String(e)));
    await s.restrict({ send_message: { approval: true }, token_status: { limit: '1 per day' } });
    await page.goto(`${hub.url}/boxes/${s.userId}/connections`);
    await page.fill('input[name=password]', PASSWORD);
    await page.keyboard.press('Enter');
    const corner = page.getByRole('region', { name: 'Approval request' });
    const button = (name: string) => corner.getByRole('button', { name, exact: true });
    const row = page.locator('[data-connection=notes]');
    const beyond = call('token_status');
    await corner.getByText('wants to make more calls of').waitFor();
    assert.match(await corner.innerText(), /^User wants to make more calls of\s+token_status\s+of Notes of User: notes\s+(1 call|\d+ calls) within a day(, the last \d)?\s+\{\}[^]*The limit is 1 per day\. Allow lets 1 more through within a day from now, Allow always raises the limit to \d+ per day\./);
    await button('Allow always').click();
    assert.match(await beyond, /not set/);
    await row.locator('[data-allowed=token_status]').getByText(/^\d+ per day$/).waitFor();

    const asking = ask({ tool: 'notes.send_message', arguments: { channel: `news\u202e${' '.repeat(99)}!`, text: { $eval: 'text' }, to: { $eval: 'to' } }, values: { text: { type: 'array', items: { enum: ['Open', 'Clo\u034fsed'] } }, to: { type: 'string', maxLength: 9 } }, why: 'Whether the shop is open' });
    await corner.getByText('wants to call without asking').waitFor();
    // What nobody would see or could overlook is written out, and what is open to any value stands before a list.
    assert.match(await corner.innerText(), /“Whether the shop is open”\s+\{\s+"channel": "news\\u202e …99 spaces… !",\s+"text": text,\s+"to": to\s+\}\s+to\s+any text, up to 9 characters\s+text\s+a list of any length, each one of "Open", "Clo\\u034fsed"/);
    assert.equal(await button('Approve').count() + await button('Allow').count(), 0);
    await button('Allow always').click();
    assert.match(await asking, /^The admin has allowed such calls/);
    const kept = row.locator('[data-allowed=send_message]');
    await kept.getByText('without asking').waitFor();
    assert.match(await kept.innerText(), /"text": text/);
    await kept.getByRole('button', { name: 'Ask again about send_message' }).click();
    await kept.waitFor({ state: 'detached' });

    // The limit of the hub is one of its settings.
    await page.locator('aside').getByRole('link', { name: 'Settings' }).click();
    await page.locator('input[name=calls-per-hour]').fill('40');
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await waitFor('the setting', async () => (await hub.op('settings_get')).calls_per_hour === 40);
    assert.deepEqual(wrong, []);
  } catch (e) {
    await page.screenshot({ path: path.join(ROOT, '.test-data', 'a26.png') }).catch(() => {});
    throw e;
  } finally { await browser.close(); }
});
