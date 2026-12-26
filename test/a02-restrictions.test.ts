// A-2 What restricts a tool for everybody who comes through a slot: a narrower input with a fixed value, and a limit.
// And what a connection has of its own: its values, its data, and its server, which sleeps.
import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { understandFile } from '../src/box-file.ts';
import { readNarrower, readSchema, fit } from '../src/values.ts';
import { startHub, awake, clientOf, connect, decide, docker, inBox, makeBox, publish, setupNotes, textOf, waitFor } from './helpers.ts';
import type { Client } from '@modelcontextprotocol/sdk/client/index.js';

const hub = await startHub('a02');
let client: Client;
let s: Awaited<ReturnType<typeof setupNotes>>;
before(async () => {
  await hub.signIn();
  s = await setupNotes(hub);
  client = await s.client();
});
after(async () => { await client.close(); await hub.cleanup(); });

const call = (name: string, args: Record<string, unknown> = {}) => client.callTool({ name, arguments: args });
const connection = (id = s.connectionId) => hub.op('connection_get', { id });
const data = (id: number, ...names: string[]) => path.join(hub.dataDir, 'connections', String(id), ...names);

test('A-2: a narrower input with a fixed value', async () => {
  await s.restrict({ send_message: { input: { channel: { const: 'support' }, text: { maxLength: 20 } } } });
  const tool = (await client.listTools()).tools.find((t) => t.name === 'send_message')!;
  assert.deepEqual(Object.keys(tool.inputSchema.properties!), ['text', 'urgent'], 'callers see the narrower input, without the fixed value');
  assert.deepEqual(tool.inputSchema.required, ['text']);
  assert.deepEqual((tool.inputSchema.properties as any).text, { type: 'string', maxLength: 20 });

  const ok = await call('send_message', { text: 'hello' });
  assert.deepEqual(JSON.parse(textOf(ok)).received, { channel: 'support', text: 'hello' }, 'the fixed value reached the server');
  assert.match(textOf(await call('send_message', { text: 'x'.repeat(30) })), /text may have at most 20 characters/);
  assert.match(textOf(await call('send_message', { text: 'hi', channel: 'general' })), /channel has a fixed value and cannot be set/);
  const journal = await hub.op('journal_read', { q: 'send_message' });
  assert.ok(journal.some((e: any) => e.outcome === 'refused' && /20 characters/.test(e.reason)), 'refusals are recorded with the reason');
  // J-1: the journal keeps the arguments as the server receives them, with the fixed value.
  assert.ok(journal.some((e: any) => e.outcome === 'ok' && e.arguments.channel === 'support'));
});

test('SL-2: a restriction holds whatever is given and whatever is left out', async () => {
  await s.restrict({ send_message: { input: { urgent: { enum: [false] } } }, set_limit: { input: { amount: { type: 'number', maximum: 500 } } } });
  assert.match(textOf(await call('send_message', { channel: 'a', text: 'b' })), /urgent is missing/, 'the server would take what it likes');
  assert.match(textOf(await call('send_message', { channel: 'a', text: 'b', urgent: false, Urgent: true })), /Urgent is not asked for/);
  assert.ok(!(await call('send_message', { channel: 'a', text: 'b', urgent: false })).isError);
  assert.match(textOf(await call('set_limit', { amount: '5000' })), /amount has to be number/);
  assert.match(textOf(await call('set_limit', { amount: 5000 })), /amount has to be at most 500/);
  // One like -1e999 is endless to the hub and nothing to the server.
  assert.throws(() => fit({ type: 'number', maximum: 500 }, JSON.parse('-1e999'), 'amount'), /amount is too large or too small a number/);
  // Where the server does not say what it takes, the slot has to.
  assert.match(await s.restrict({ set_limit: { input: { amount: { maximum: 500 } } } }), /set_limit is NOT shown: the server does not say of which one type amount is/);
  await s.restrict({});
});

test('A-2: a limit counts for each connection', async () => {
  await s.restrict({ token_status: { limit: '2 per hour' } });
  assert.ok(!(await call('token_status')).isError);
  assert.ok(!(await call('token_status')).isError);
  const third = call('token_status');
  assert.equal((await decide(hub, 'reject')).limit, '2 per hour');
  assert.match(textOf(await third), /more calls of token_status than 2 per hour\. The next one goes through in \d+ s/);
  const other = await makeBox(hub, 'Other');
  await connect(hub, other, { id: s.slotId });
  const its = await clientOf(hub, other, 'notes');
  assert.ok(!(await its.callTool({ name: 'token_status', arguments: {} })).isError);
  await its.close();
  await s.restrict({});
});

test('MS-6: what a server says of its tools holds from its next start, and the slot shows no more than it names', async () => {
  const names = async () => (await client.listTools()).tools.map((t) => [t.name, t.description]);
  assert.ok(!(await names()).some(([name]) => name === 'count_notes'), 'the slot names a tool that the server does not have yet');
  await inBox(hub, s.boxId, ['sh', '-c', 'sed -i "s/let variant = .1.;/let variant = String(2);/" /workspace/programs/server.mjs']);
  await hub.op('connection_restart', { id: s.connectionId });
  assert.ok(!(await names()).some(([name]) => name === 'count_notes'), 'what is not published does not hold');
  await s.restrict({ fail: undefined as never });
  const after = await names();
  assert.deepEqual(after.find(([name]) => name === 'list_notes'), ['list_notes', 'Lists all notes, newest last.']);
  assert.ok(after.some(([name]) => name === 'count_notes'));
});

test('A-16: the server of a connection sleeps after its idle time and wakes with its data', async () => {
  await hub.op('box_update', { id: s.boxId, idle_s: 2 });
  await call('add_note', { text: 'remember me' });
  await waitFor('it to sleep', async () => (await connection()).state === 'asleep', 30_000);
  await waitFor('all containers of connections to be gone', () => !hub.containers().some((name) => name.includes('conn-')), 30_000);
  assert.match(fs.readFileSync(data(s.connectionId, 'last-stop.txt'), 'utf8'), /notes on SIGTERM/, 'the server was given the chance to save');
  // The next call brings it back, with the data.
  const { notes } = (await call('list_notes')).structuredContent as { notes: string[] };
  assert.equal(notes.at(-1), 'remember me');
  // A box that sleeps is not woken for it.
  await waitFor('the box to sleep', async () => (await hub.op('box_get', { id: s.boxId })).state === 'asleep', 30_000);
  await call('list_notes');
  assert.equal((await hub.op('box_get', { id: s.boxId })).state, 'asleep');
  await awake(hub, s.boxId);
});

test('SL-2: what cannot be a restriction is said when it is published', async () => {
  const wrong: Record<string, [object, RegExp]> = {
    limit: [{ limit: 'often' }, /a: limit is written like 10 per hour/], number: [{ input: { x: 5 } }, /a: input names fields of the tool/],
    // A word that means nothing would restrict nothing.
    typo: [{ input: { x: { maximun: 500 } } }, /a: x has the word "maximun", which is not known/], format: [{ input: { x: { format: 'dat' } } }, /a: x has the format "dat"/], mixed: [{ input: { x: { maximum: 5, pattern: 'a' } } }, /a: x has pattern, which is for the type string/],
    pattern: [{ input: { x: { pattern: '(?=x)' } } }, /a: x has a pattern that cannot be used/], large: [{ input: { x: { pattern: '(?:.{0,1000})'.repeat(60) } } }, /a: x has a pattern that is too large/],
    nothing: [{ input: { x: { description: 'Only what is public' } } }, /a: x is not restricted by anything/],
  };
  const slot = (tools: object) => ({ title: 'x', mcp: 'x', tools });
  const said = await publish(hub, s.boxId, { slots: { notes: slot({ a: { limit: 'often' }, b: null }), ...Object.fromEntries(Object.entries(wrong).map(([name, [rule]]) => [name, slot({ a: rule })])), none: slot({}) } });
  assert.match(said, /^NOTHING is published, and what was published before goes on:\nslots\.notes: a: limit is written like 10 per hour/);
  for (const [name, [, reason]] of Object.entries(wrong)) assert.match(said.split('\n').find((line) => line.startsWith(`slots.${name}: `))!, reason);
  assert.match(said, /^slots\.none: tools names what others can use/m);
  assert.ok(!(await call('list_notes')).isError);
});

test('OF-8, OF-9: a part of the file can be said once for several entries, and a value can be left out', () => {
  const { slots, wrong } = understandFile(`slots:
  look: &db { title: Look, mcp: node programs/db.mjs, needs: { DB: address:3306 }, tools: { list: } }
  change: { <<: *db, title: Change, tools: { set: { approval: true } } }
`);
  assert.deepEqual([wrong, slots.change], [[], { title: 'Change', mcp: 'node programs/db.mjs', needs: { DB: 'address:3306' }, tools: { set: { approval: true } } }]);
  // What a small file repeats can be without end.
  const letters = [...'abcdefghijklmnopqrstuvwxyz'];
  const bomb = letters.map((letter, i) => `${letter}: &${letter} [${i ? `*${letters[i - 1]}, *${letters[i - 1]}` : 'x, x'}]`).join('\n');
  for (const text of [bomb, 'slots: &a\n  x: *a\n']) assert.deepEqual(understandFile(text).wrong, [{ entry: 'box.yaml', reason: 'it says too much, once all that it repeats is written out' }]);

  const order = readSchema({ type: 'object', properties: { order: { type: 'integer' }, note: { type: 'boolean' }, page: { type: 'integer', default: 1 } }, required: ['order'] }, 'it');
  assert.deepEqual([fit(order, { order: 5 }), fit(order, { order: 5, note: true })], [{ order: 5, page: 1 }, { order: 5, note: true, page: 1 }]);
  assert.throws(() => fit(order, { note: true }), /order is missing/);
  assert.throws(() => readSchema({ type: 'object', properties: { order: { type: 'integer' } }, required: ['ordre'] }, 'it'), /it says in required what is none of its fields/);
});

test('OF-7: a restriction made to hold up the hub does not', async () => {
  await s.restrict({ add_note: { input: { text: { pattern: '^(a+)+$' } } } });
  const started = Date.now();
  assert.match(textOf(await call('add_note', { text: `${'a'.repeat(5000)}!` })), /text has to match/);
  // What is too long to be looked at is not let through.
  assert.match(textOf(await call('add_note', { text: `aaab${'a'.repeat(3_000_000)}` })), /too long to be checked/);
  assert.ok(Date.now() - started < 3000, `it took ${Date.now() - started} ms`);
  assert.ok(!(await call('add_note', { text: 'aaa' })).isError);
  // Neither do many texts at once, nor what a server says of its answers.
  const many = readNarrower({ items: { type: 'string', pattern: '(?:a?){500}b' } }, 'all', { patterns: 10_000 });
  const began = Date.now();
  assert.throws(() => fit(many, Array(1000).fill(`${'a'.repeat(1400)}b`), 'all'), /too long to be checked/);
  assert.ok(Date.now() - began < 1500, `it took ${Date.now() - began} ms`);
  await s.restrict({ slow_answer: null });
  assert.deepEqual((await hub.op('connection_call', { id: s.connectionId, tool: 'slow_answer' })).answer, { said: `${'a'.repeat(40)}!` });
});

test('CN-10: with a connection goes what its server has kept, whoever that belongs to', async () => {
  await call('list_notes');
  docker('exec', '--user', '0', `${hub.prefix}conn-${s.connectionId}`, 'sh', '-c', 'mkdir -m 700 /data/deep && echo x > /data/deep/x');
  await hub.op('connection_remove', { id: s.connectionId });
  assert.ok(!fs.existsSync(data(s.connectionId)));
});
