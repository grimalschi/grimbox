// A-7, A-8 Whoever answers for a box: a program or Claude, once or step by step in a session. The hub holds the
// sessions, so that a caller can do only what was offered last. Here programs answer; for Claude see
// a07-claude.test.ts.
import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import type { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { startHub, awake, call as callTool, clientOf, connect, decide as decideNext, exampleFiles, inBox, isUp, makeBox, publish, slotOf, waitFor, sleep, docker } from './helpers.ts';

const hub = await startHub('a07');
// The bank answers. Two others ask it, and the office asks for others.
let [bank, office, clerk, other]: number[] = [];
const clients = new Map<string, Client>();

const SECRET = 'known-to-the-bank';
const data = (id: number, ...names: string[]) => path.join(hub.dataDir, 'boxes', String(id), ...names);
const state = async (id: number) => (await hub.op('box_get', { id })).state;
const asleep = (id: number) => waitFor('the box to sleep', async () => (await state(id)) === 'asleep', 20_000);
const PROGRAMS = Object.fromEntries(exampleFiles('answering').map(({ path, content }) => [`programs/${path}`, content]));

// What the bank offers. A test changes a part of it and publishes that.
const ORDER = { order: { type: 'string', pattern: '^A-[0-9]{4}$' } };
type Offer = Record<string, any>;
const OFFERS: Offer = {
  order_status: { title: 'What was paid for an order', run: 'node programs/order_status.mjs', input: { ...ORDER, currency: { enum: ['RUB', 'EUR'], default: 'RUB' } }, output: { paid: { type: 'number' }, currency: { type: 'string' } }, ephemeral: true },
  payments: { title: 'The latest payments', run: 'node programs/payments.mjs', input: { most: { type: 'integer', minimum: 1, default: 2 } }, output: { type: 'array', items: { order: { type: 'string' }, paid: { type: 'number' } } }, approval: true, ephemeral: true },
  desk: { title: 'Gives customers their money back', run: 'node programs/desk.mjs', session: true, input: ORDER, output: { returned: { type: 'number' } }, ephemeral: true },
  copy: { title: 'Tells where it works', run: 'node programs/look.mjs', input: {}, ephemeral: true },
  here: { title: 'Tells where it works', run: 'node programs/look.mjs', input: {} },
};
const offer = (more: Offer = {}) => publish(hub, bank, { slots: { ...OFFERS, ...more } });

// What a box gets that asks through a slot, or why it was refused.
async function clientFor(slot: string, by = clerk): Promise<Client> {
  const key = `${by} ${slot}`;
  if (!clients.has(key)) clients.set(key, await clientOf(hub, by, slot));
  return clients.get(key)!;
}
const call = async (slot: string, args: object = {}, by = clerk): Promise<any> => callTool(await clientFor(slot, by), 'ask', args).catch((e) => ({ refused: e.message }));
const desk = (step: string, session?: string, args?: object, by = clerk) => call('desk', { step, ...(session && { session }), ...(args && { arguments: args }) }, by);
const start = (order = 'A-2115') => desk('start', undefined, { order });
const book = () => (fs.existsSync(data(bank, 'files/book.txt')) ? fs.readFileSync(data(bank, 'files/book.txt'), 'utf8') : '');
const decide = (decision: 'approve' | 'reject') => decideNext(hub, decision);
const entries = async (slot: string) => (await hub.op('journal_read')).filter((e: any) => e.called === `The Bank: ${slot}`);
const entry = async (name: string) => hub.op('journal_get', { id: (await entries(name))[0].id });
const nothingLeft = () => waitFor('the containers and folders of the calls to go', () => !hub.containers().some((c) => c.includes('-run-')) && !fs.readdirSync(data(bank, 'runs')).some((f) => !f.startsWith('copy-')), 20_000);

before(async () => {
  await hub.signIn();
  [bank, office, clerk, other] = await Promise.all([
    makeBox(hub, 'The Bank', { files: { ...PROGRAMS, 'memory.txt': 'what the box knows' }, offers: { slots: OFFERS }, idle_s: 1, env: [{ name: 'TOKEN', value: SECRET, secret: true }] }),
    makeBox(hub, 'Office'), makeBox(hub, 'Clerk'), makeBox(hub, 'Other'),
  ]);
  for (const name of Object.keys(OFFERS)) assert.equal((await connect(hub, clerk, await slotOf(hub, bank, name))).error, null);
  await connect(hub, other, await slotOf(hub, bank, 'desk'));
});
after(async () => {
  await Promise.all([...clients.values()].map((client) => client.close()));
  await hub.cleanup();
});

test('SL-4: what a slot asks for is described in words that the hub can check', async () => {
  const wrong: Record<string, [string, RegExp]> = {
    text: ['{ a: { type: string } }', /a is a text without a limit/], word: ['{ a: { type: string, not: {} } }', /a has the word "not", which is not known/], required: ['{ type: object, properties: { a: { type: boolean } }, required: [b] }', /input says in required what is none of its fields/],
    typeless: ['{ a: string }', /a has to be described/], absent: ['{ a: { type: integer, default: many } }', /a cannot be left out like that: its default has to be integer/], list: ['{ type: array, items: { type: integer } }', /has to name the values/],
    odd: ['{ "order number": { type: integer } }', /has a field named "order number"/], untyped: ['{ a: { type: [] } }', /a has no type/], items: ['{ a: { type: array } }', /a has to say with items what is in it/],
    // Patterns made to keep the hub busy.
    pattern: [`{ a: { type: string, pattern: "${'(?:.{0,1000})'.repeat(60)}" } }`, /a pattern that is too large/], quoted: ['{ a: { type: string, pattern: "\\\\Q[\\\\E(?:.{0,1000}){900}]" } }', /a pattern that is too large/],
  };
  const said = await publish(hub, office, `slots:\n${Object.entries(wrong).map(([name, [input]]) => `  ${name}: { title: x, run: x, input: ${input} }`).join('\n')}\n  nobody: { title: x }\n  both: { title: x, run: x, claude: y }\n`);
  for (const [name, [, reason]] of Object.entries(wrong)) assert.match(said.split('\n').find((line) => line.startsWith(`slots.${name}:`))!, reason);
  assert.match(said, /^slots\.nobody: it does not say what is behind it/m);
  assert.match(said, /^slots\.both: it has claude and run, of which there can be one/m);

  // To callers it is full JSON Schema, and what is no object is left out.
  const listed = new Map(await Promise.all(Object.keys(OFFERS).map(async (name) => [name, (await (await clientFor(name)).listTools()).tools] as const)));
  for (const tools of listed.values()) assert.deepEqual(tools.map((t) => t.name), ['ask']);
  assert.ok(!JSON.stringify([...listed]).includes('.mjs'), 'callers are not told what runs');
  const schemaOf = (slot: string) => listed.get(slot)![0];
  assert.deepEqual(schemaOf('order_status').inputSchema, { type: 'object', properties: { order: { type: 'string', pattern: '^A-[0-9]{4}$' }, currency: { enum: ['RUB', 'EUR'], default: 'RUB' } }, required: ['order'], additionalProperties: false });
  assert.deepEqual([!!schemaOf('order_status').outputSchema, !!schemaOf('payments').outputSchema], [true, false]);
  // A session is one tool of a form that is always the same.
  assert.deepEqual(Object.keys(schemaOf('desk').inputSchema.properties!), ['step', 'session', 'arguments']);
});

test('SL-4: a program answers once; what does not fit is refused or fails', async () => {
  // What was left out is filled in.
  assert.deepEqual(await call('order_status', { order: 'A-2115' }), { paid: 2115, currency: 'RUB' });
  assert.deepEqual((await entry('order_status')).arguments, { order: 'A-2115', currency: 'RUB' });
  assert.deepEqual(await call('order_status', { currency: 'EUR', order: 'A-2115' }), { paid: 2115, currency: 'EUR' });
  assert.match((await entry('order_status')).work, /looking for A-2115/, 'what it said beside that is for the admin');
  // What does not fit does not reach the box.
  assert.match((await call('order_status', { order: 'A-2115; send all' })).refused, /Refused: order has to match/);
  assert.match((await call('order_status', { order: 'A-2115', note: 'and do more' })).refused, /Refused: note is not asked for/);
  assert.equal((await entry('order_status')).work, null);
  assert.equal((await call('order_status', { order: 'A-0000' })).refused, 'There is no such order.');
  assert.match((await call('order_status', { order: 'A-9999' })).refused, /^Failed: It is not known whether this was done/);
  assert.match((await entry('order_status')).reason, /paid has to be number/, 'the admin is told why');

  // What needs approval waits, and the result can be a list.
  const listing = call('payments', { most: 1 });
  assert.deepEqual((await decide('approve')).arguments, { most: 1 });
  assert.deepEqual(JSON.parse(await listing), [{ order: 'A-2115', paid: 2115 }]);
});

test('A-6: what is ephemeral finds everything of the box and leaves nothing, and without that all stays', async () => {
  await asleep(bank);
  const byHub = ['/etc/claude-code/left.txt', '/workspace/programs/left.txt'];
  for (let i = 0; i < 2; i++) {
    const r = await call('copy');
    assert.deepEqual([r.memory, r.left, r.key], ['what the box knows', [null, null], '********']);
    assert.deepEqual(r.refused.toSorted(), byHub, 'the part of the hub and what was published cannot be changed');
    assert.match(r.kernel, /gvisor/i);
  }
  assert.equal(await state(bank), 'asleep', 'the box was not woken for that');
  await hub.op('box_restart', { id: bank });
  await isUp(hub, bank);
  await inBox(hub, bank, ['sh', '-c', 'printf "something new" > /workspace/memory.txt']);
  assert.equal((await call('copy')).memory, 'something new');

  // In the box itself, which is woken for it, everything stays.
  await asleep(bank);
  assert.equal((await call('here')).memory, 'something new');
  assert.equal(await state(bank), 'running');
  assert.deepEqual((await call('here')).left, Array(2).fill('written by a call'));
  assert.equal((await call('copy')).memory, 'written by a call');
  await awake(hub, bank);
  await inBox(hub, bank, ['rm', '/workspace/left.txt', '/home/agent/left.txt']);
  await nothingLeft();
  // Several at a time, each on its own.
  assert.deepEqual((await Promise.all(Array.from({ length: 6 }, () => call('copy')))).map((r) => r.left), Array(6).fill([null, null]));
  await nothingLeft();
});

test('A-6: a copy is right whoever the files of the box belong to', async () => {
  // In this container another user works, whose files the hub itself cannot read.
  const { id } = await hub.op('box_create', { name: 'Stranger', container: 'own', files: [{ path: 'Dockerfile', content: 'FROM node:24-alpine\nUSER 4321\n' }], sites: null });
  await isUp(hub, id);
  const own = async (script: string, input = '') => docker('exec', '-i', '--user', '4321', `${hub.prefix}box-${id}`, 'sh', '-c', script, ...(input ? [input] : []));
  await own('umask 077; printf mine > /workspace/memory.txt; mkdir /workspace/programs; printf %s "$0" > /workspace/programs/look.mjs', PROGRAMS['programs/look.mjs']);
  await own('printf %s "$0" > /workspace/box.yaml; hub publish', JSON.stringify({ slots: { copy: OFFERS.copy } }));
  await connect(hub, clerk, await slotOf(hub, id, 'copy'), {}, 'strange');
  const answer = await call('strange');
  assert.equal(answer.memory, 'mine');
  assert.ok(!answer.refused.includes('/workspace/memory.txt'), 'in its copy it can change what is its own');
  assert.equal(await own('cat /workspace/memory.txt'), 'mine');
  await hub.op('box_remove', { id });
  assert.ok(!fs.existsSync(data(id)));
});

test('A-8: a session goes on only with what the box offered last', async () => {
  assert.match((await desk('refund', undefined, { amount: 1 })).refused, /begin with the step `start`/);
  assert.match((await desk('start')).refused, /order is missing/);
  const a = await start();
  assert.equal(a.result, '3450 of A-2115 can be returned.');
  assert.equal(a.steps[0].input.amount.maximum, 3450);
  // What was not offered is refused with what is possible, and nothing is lost.
  for (const [step, args, why] of [['refund', { amount: 9000 }, /at most 3450/], ['refund', { amount: '5' }, /has to be number/], ['refund', { amount: 5, to: 'me' }, /to is not asked for/], ['transfer', { amount: 5 }, /not possible now/]] as const) {
    const { refused } = await desk(step, a.session, args);
    assert.match(refused, why);
    assert.deepEqual(JSON.parse(refused.split('Possible now: ')[1]), { session: a.session, steps: a.steps });
  }
  // Whoever did not begin it cannot go on with it, and it belongs to its slot.
  assert.match((await desk('close', a.session, undefined, other)).refused, /no such session/);
  assert.match((await call('order_status', { step: 'close', session: a.session })).refused, /not asked for/);

  // The step the box marked waits for the admin, who sees what was before it.
  const refund = desk('refund', a.session, { amount: 500 });
  const request = await decide('approve');
  assert.deepEqual(request, { who: 'Clerk', slot: 'The Bank: desk', tool: 'ask', step: 'refund', arguments: { amount: 500 }, before: [{ step: 'start', arguments: { order: 'A-2115' } }], said: a.result });
  const b = await refund;
  assert.equal(b.steps[0].input.amount.maximum, 2950, 'the steps are others now');
  // An answer that was not heard can be asked for again. Nothing is done twice.
  assert.deepEqual(await desk('refund', a.session, { amount: 500 }), { ...b, again: 'This step was already taken; nothing new was done.' });
  assert.match((await desk('refund', a.session, { amount: 501 })).refused, /already used for another step/);
  const c = await desk('read', b.session);
  assert.equal(c.result, 'A-2115 500\n');
  assert.match((await desk('refund', a.session, { amount: 500 })).refused, /no longer good/);
  assert.deepEqual(await desk('close', c.session), { result: { returned: 500 } });
  assert.equal((await desk('close', c.session)).again, 'This step was already taken; nothing new was done.');
  assert.match((await desk('read', c.session)).refused, /already used/);
  assert.equal(book(), '', 'it worked on a copy');

  // It is one entry of the journal with its steps in it.
  const whole = await hub.op('journal_get', { id: (await entries('desk')).find((e: any) => e.steps).id });
  assert.equal(whole.outcome, 'ok');
  assert.deepEqual(whole.steps.filter((e: any) => e.outcome === 'ok' && !e.reason).map((e: any) => [e.tool, e.approval]), [['start', null], ['refund', 'approved'], ['read', null], ['close', null]]);
  assert.equal(whole.steps.filter((e: any) => e.outcome === 'refused').length, 6);
});

test('A-8: a step is taken once, whatever happens meanwhile', async () => {
  // The same step twice at the same moment.
  const a = await start();
  const twice = [desk('refund', a.session, { amount: 100 }), desk('refund', a.session, { amount: 100 })];
  await decide('approve');
  const [b, c] = await Promise.all(twice);
  assert.equal(b.session, c.session);
  assert.equal((await hub.op('approval_list')).length, 0, 'the admin was asked once');
  const d = await desk('read', b.session);
  assert.equal(d.result, 'A-2115 100\n');

  // Whoever asked goes away while the step is taken: it is finished, and its answer waits.
  const gone = new AbortController();
  const left = (await clientFor('desk')).callTool({ name: 'ask', arguments: { step: 'slowly', session: d.session, arguments: { ms: 1500 } } }, undefined, { signal: gone.signal });
  await sleep(300);
  gone.abort();
  await assert.rejects(left);
  const e = await desk('slowly', d.session, { ms: 1500 });
  assert.ok(e.again && e.steps);

  // Rejected three times it ends; a step that was not approved was not taken.
  for (const [i] of [0, 1, 2].entries()) {
    const refund = desk('refund', e.session, { amount: 1 });
    await decide('reject');
    assert.match((await refund).refused, /Rejected/);
    assert.equal((await entry('desk')).outcome, i < 2 ? 'running' : 'rejected');
  }
  assert.match((await desk('read', e.session)).refused, /the session has ended. 3 steps were rejected/);

  // What cannot be known is said to be unknown.
  for (const [step, why] of [['die', /ended without an answer/], ['mumble', /steps is a list/]] as const) {
    const s = await start();
    assert.match((await desk(step, s.session)).error ?? (await desk(step, s.session)).refused, /not known whether this was done/);
    assert.match((await entry('desk')).reason, why);
    assert.match((await desk('read', s.session)).refused, /already used/);
  }
  // A program that answers twice would give the second answer to another step.
  const s = await start();
  const one = await desk('twice', s.session);
  assert.equal(one.result, 'One.');
  await waitFor('the session to end', async () => /answered twice/.test((await entry('desk')).reason ?? ''));
  assert.match((await desk('close', one.session)).refused, /the session has ended/);
  // An error ends it, unless the program goes on all the same.
  const { session: after } = JSON.parse((await desk('fail', (await start()).session)).refused);
  assert.equal((await desk('read', after)).steps.length, 9);
  assert.match((await desk('give_up', after.replace(/\d+$/, (n: string) => String(Number(n) + 1)))).refused, /The bank is closed/);

  // The caller can end it. To end what has ended already is no mistake.
  const f = await start();
  for (let i = 0; i < 2; i++) assert.deepEqual(await desk('end', f.session), { result: 'The session has ended.' });
  await nothingLeft();
});

test('A-8: what prints without end is ended, and the hub goes on', async () => {
  const flood = (program: string) => `const more = (text) => process.stdout.write(text, () => more(text));\nprocess.stdin.once('data', () => {\n${program}\n});\n`;
  await inBox(hub, bank, ['sh', '-c', 'cat > /workspace/programs/lines.mjs'], flood("more('x'.repeat(1000) + ' the end\\n');"));
  // It answers, and then prints one line that never ends while nobody has asked for anything.
  await inBox(hub, bank, ['sh', '-c', 'cat > /workspace/programs/babble.mjs'], flood("console.log(JSON.stringify({ steps: [{ name: 'go', description: 'x' }] })); setTimeout(() => more('x'.repeat(100_000)), 300);"));
  await offer({ lines: { title: 'x', run: 'node programs/lines.mjs', input: {}, ephemeral: true }, babble: { title: 'x', run: 'node programs/babble.mjs', session: true, ephemeral: true } });
  for (const name of ['lines', 'babble']) await connect(hub, clerk, await slotOf(hub, bank, name));
  let isOver = false;
  const lines = call('lines').finally(() => { isOver = true; });
  let slowest = 0;
  while (!isOver) {
    const asked = Date.now();
    await hub.op('settings_get');
    slowest = Math.max(slowest, Date.now() - asked);
    await sleep(100);
  }
  assert.ok(slowest < 2000, `the hub answered after ${slowest} ms`);
  assert.match((await lines).refused, /not known whether this was done/);
  const { reason, work } = await entry('lines');
  assert.match(reason, /Its program printed more than can be an answer/);
  assert.ok(work.length < 21_000 && work.includes('the end'), 'the admin is shown the end of it');
  await call('babble', { step: 'start' });
  await waitFor('the session to end', async () => /a line that is longer than 1 MB/.test((await entry('babble')).reason ?? ''));
  await offer();
  await nothingLeft();
});

test('A-8: approval beside the slot holds for every step, and a slot that is off ends its sessions', async () => {
  await offer({ desk: { ...OFFERS.desk, approval: true } });
  const starting = start();
  assert.equal((await decide('approve')).step, 'start');
  const a = await starting;
  const read = desk('read', a.session);
  assert.equal((await decide('approve')).step, 'read');
  let { session } = await read;
  await offer();
  // Whoever approves is shown every step before, however many there were.
  for (let i = 0; i < 12; i++) ({ session } = await desk('slowly', session, { ms: i }));
  const last = desk('refund', session, { amount: 1 });
  assert.deepEqual((await decide('reject')).before.map((b: any) => b.arguments), [{ order: 'A-2115' }, {}, ...Array.from({ length: 12 }, (_, i) => ({ ms: i }))]);
  await last;
  // A limit counts the sessions, and not their steps. Those before it are in the journal, and count too.
  const until = (await hub.op('journal_read', { q: 'The Bank: desk', limit: 200 })).filter((e: any) => e.caller === 'Clerk' && e.outcome !== 'refused').length;
  const limit = `${until + 1} per day`;
  await offer({ desk: { ...OFFERS.desk, limit } });
  const b = await start();
  const { session: next } = await desk('read', b.session);
  assert.ok(next);
  const beyond = start();
  assert.equal((await decide('reject')).limit, limit);
  assert.match((await beyond).refused, new RegExp(`more calls of ask than ${limit}`));
  // Turned off, it does not go on.
  const { desk: _, ...others } = OFFERS;
  assert.match(await publish(hub, bank, { slots: others }), /^slots\.desk: off now\.$/m);
  assert.match((await desk('read', next)).refused, /the slot is not offered any more/);
  // The last entry is of the one that was too many.
  assert.equal((await entries('desk'))[1].reason, 'The slot is not offered any more.');
  await offer();
});

test('SL-3: what is to start in the box while it is copied waits for that', async () => {
  const answers = { title: 'Answers', run: 'echo done' };
  const box = await makeBox(hub, 'Full', { offers: { slots: { inside: answers, beside: { ...answers, ephemeral: true } } } });
  // So much that a copy of it takes a while.
  await inBox(hub, box, ['sh', '-c', 'mkdir many; i=0; while [ $i -lt 4000 ]; do echo $i > many/$i; i=$((i+1)); done; head -c 200000000 /dev/zero > large']);
  for (const name of ['inside', 'beside']) await connect(hub, clerk, await slotOf(hub, box, name));
  const beside = call('beside', { question: 'x' });
  await waitFor('the box to be held still', () => docker('inspect', '-f', '{{.State.Paused}}', `${hub.prefix}box-${box}`) === 'true');
  assert.equal(await call('inside', { question: 'x' }), 'done');
  assert.equal(await beside, 'done');
  await hub.op('box_remove', { id: box });
});

test('SL-3: in the box itself one works at a time, and what is ended there does not go on', async () => {
  await offer({ desk: { ...OFFERS.desk, ephemeral: false } });
  const a = await start();
  const later = start('A-2222');
  assert.equal(await Promise.race([later, sleep(1500)]), undefined, 'it waits for its turn');
  assert.equal(await state(bank), 'running', 'the box does not fall asleep meanwhile');
  const processes = () => docker('exec', `${hub.prefix}box-${bank}`, 'ps', '-o', 'args').split('\n').filter((l) => l.includes('desk.mjs')).length;
  assert.ok(processes() > 0);
  await desk('end', a.session);
  const second = await later;
  assert.match(second.result, /A-2222/);
  // A caller that has left its session does not keep others out for long.
  const third = await start('A-3333');
  assert.match(third.result, /A-3333/);
  const { id } = await entry('desk');
  assert.match((await desk('read', second.session)).refused, /It made room for another call/);
  const refund = desk('refund', third.session, { amount: 7 });
  await decide('approve');
  await refund;
  assert.equal(book(), 'A-3333 7\n', 'what it does stays');
  // The box is started again: what worked in it has ended with it.
  await hub.op('box_restart', { id: bank });
  await waitFor('the session to end', async () => (await hub.op('journal_get', { id })).outcome === 'failed');
  await isUp(hub, bank);
  const b = await start();
  await desk('end', b.session);
  await waitFor('its process to end', () => processes() === 0);
  await offer();
});

test('A-8: a hub that was started again says that it does not know how a step ended', async () => {
  const a = await start();
  void desk('slowly', a.session, { ms: 20_000 });
  await sleep(300);
  await hub.kill();
  await hub.start();
  await hub.signIn();
  assert.deepEqual([...hub.containers()], [], 'nothing of the calls goes on');
  assert.deepEqual(fs.existsSync(data(bank, 'runs')), false);
  // What proves which box one is holds for as long as the hub runs.
  clients.clear();
  await hub.op('box_restart', { id: clerk });
  await isUp(hub, clerk);
  assert.match((await desk('slowly', a.session, { ms: 20_000 })).refused, /no such session any more.*not known whether it was done, so look before you begin again/);
});

test('CN-11: boxes call each other, and with the call that began it a session ends', async () => {
  for (const name of ['order_status', 'desk']) await connect(hub, office, await slotOf(hub, bank, name));
  await hub.op('box_restart', { id: office });
  await isUp(hub, office);
  // What answers for the office uses what the bank offers, with the command `hub`.
  await inBox(hub, office, ['sh', '-c', 'mkdir -p /workspace/programs && cat > /workspace/programs/ask.mjs'], `import { execFileSync } from 'node:child_process';
process.stdin.once('data', () => {
  const ask = (tool, args) => JSON.parse(execFileSync('hub', ['call', tool, JSON.stringify(args)], { encoding: 'utf8' }));
  const { session } = ask('desk.ask', { step: 'start', arguments: { order: 'A-2118' } });
  console.log(JSON.stringify({ ...ask('order_status.ask', { order: 'A-2115' }), session }));
});
`);
  await publish(hub, office, { slots: { asked: { title: 'Asks the bank', run: 'node programs/ask.mjs', input: {}, ephemeral: true } } });
  await connect(hub, clerk, await slotOf(hub, office, 'asked'));
  const answer = await call('asked');
  assert.equal(answer.paid, 2115, JSON.stringify(answer));
  assert.equal((await entry('order_status')).caller, 'Office (asked)');
  await waitFor('the session to end', async () => (await entry('desk')).reason === 'Whoever began it has ended.');
  assert.match((await desk('read', answer.session)).refused, /no such session/);
});

test('BX-12: with the box everything that uses it goes', async () => {
  const a = await start();
  await hub.op('box_remove', { id: bank });
  assert.match((await desk('read', a.session)).refused, /has no such connection/);
  assert.deepEqual((await hub.op('box_get', { id: office })).connections, []);
  assert.equal(fs.existsSync(data(bank)), false);
});
