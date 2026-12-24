// A-25 Tools of agents for others: an agent declares them in files, the hub runs them and holds the
// sessions, so that a caller can do only what the agent offers at the moment.
import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';
import { startHub, buildInterface, exampleFiles, mcpClient, confirmTools, setRules, textOf, waitFor, sleep, docker, PASSWORD, ROOT } from './helpers.ts';

buildInterface();

const hub = await startHub('a25');
type Client = Awaited<ReturnType<typeof mcpClient>>;
let [bank, office]: number[] = [];
let [client, other]: Client[] = [];
let connection = 0;
let endpoint = 0;

const SECRET = 'known-to-the-bank';
const data = (id: number, ...names: string[]) => path.join(hub.dataDir, 'agents', String(id), ...names);
const state = async (id: number) => (await hub.op('agent_get', { id })).state;
const asleep = (id: number) => waitFor('the agent to sleep', async () => (await state(id)) === 'asleep', 20_000);
const agentOf = async (name: string, more = {}): Promise<number> => {
  const { id } = await hub.op('agent_create', { name, files: exampleFiles('agent'), env: [{ name: 'TOKEN', value: SECRET, secret: true }], idle_s: 1, stop_s: 1, ...more });
  await waitFor('the agent to run', async () => (await state(id)) !== 'starting', 60_000);
  assert.equal((await hub.op('agent_get', { id })).error, null);
  return id;
};
const put = (id: number, file: string, content: string) => {
  fs.mkdirSync(data(id, 'files/tools'), { recursive: true });
  fs.writeFileSync(data(id, 'files/tools', file), content);
};
const tools = async () => (await hub.op('connection_get', { id: connection })).tools as any[];
const tool = async (name: string) => (await tools()).find((t) => t.name === name);
// What the caller gets, and whether that is an error.
async function call(name: string, args: object = {}, by = client): Promise<any> {
  const r = await by.callTool({ name: `the_bank_${name}`, arguments: args as Record<string, unknown> });
  return r.isError ? { refused: textOf(r) } : r.structuredContent ?? textOf(r);
}
const desk = (step: string, session?: string, args?: object, by = client) => call('desk', { step, ...(session && { session }), ...(args && { arguments: args }) }, by);
const start = (order = 'A-2115') => desk('start', undefined, { order });
const book = () => (fs.existsSync(data(bank, 'files/book.txt')) ? fs.readFileSync(data(bank, 'files/book.txt'), 'utf8') : '');
const waiting = () => waitFor('a request', async () => (await hub.op('approval_list')).waiting[0]) as Promise<any>;
const decide = async (decision: 'approve' | 'reject') => { const { id, request } = await waiting(); await hub.op('approval_decide', { id, decision }); return request; };
const entries = async (name: string) => (await hub.op('journal_read')).filter((e: any) => e.tool === name);
const entry = async (name: string) => hub.op('journal_get', { id: (await entries(name))[0].id });
const nothingLeft = () => waitFor('the containers and folders of the calls to go', () => !hub.containers().some((c) => c.includes('-run-')) && !fs.readdirSync(data(bank, 'runs')).some((f) => !f.startsWith('copy-')), 20_000);

before(async () => {
  await hub.signIn();
  [bank, office] = await Promise.all([agentOf('The Bank'), agentOf('Office')]);
  fs.writeFileSync(data(bank, 'files/memory.txt'), 'what the agent knows');
});
after(async () => {
  await Promise.all([client, other].map((c) => c?.close()));
  await hub.cleanup();
});

test('HA-24: what an agent declares is off until the admin turns it on', async () => {
  assert.equal((await hub.op('agent_get', { id: bank })).connection, null, 'an agent without tools is no connection');
  for (const { path: file, content } of exampleFiles('tools')) put(bank, file, content);
  const wrong: Record<string, [string, RegExp]> = {
    'Desk.md': ['---\ndescription: x\nrun: x\n---', /name of a tool/], 'none.md': ['Nothing.', /does not begin with a header/], 'field.md': ['---\ndescription: x\nrun: x\nenv: [TOKEN]\n---', /field env is not known/],
    'nobody.md': ['---\ndescription: x\n---\n', /neither a command/], 'often.md': ['---\ndescription: &a x\nrun: *a\n---', /not YAML/], 'long.md': [`---\ndescription: x\nrun: x\n---\n${'x'.repeat(17_000)}`, /longer than 16 KB/],
    ...Object.fromEntries(Object.entries<[string, RegExp]>({
      text: ['{ a: { type: string } }', /a is a text without a limit/], word: ['{ a: { type: string, not: {} } }', /a has the word "not", which is not known/], required: ['{ type: object, properties: { a: { type: string } }, required: [a] }', /input has the word "required"/],
      typeless: ['{ a: string }', /a has to be described/], absent: ['{ a: { type: integer, default: many } }', /a cannot be left out like that: its default has to be integer/], list: ['{ type: array, items: { type: integer } }', /has to name the values/],
      odd: ['{ "order number": { type: string } }', /has a field named "order number"/], untyped: ['{ a: { type: [] } }', /a has no type/], items: ['{ a: { type: array } }', /a has to say with items what is in it/],
      // Files made to keep the hub busy.
      pattern: [`{ a: { type: string, pattern: "${'(?:.{0,1000})'.repeat(60)}" } }`, /a pattern that is too large/], quoted: ['{ a: { type: string, pattern: "\\\\Q[\\\\E(?:.{0,1000}){900}]" } }', /a pattern that is too large/],
    }).map(([name, [input, reason]]) => [`${name}.md`, [`---\ndescription: x\nrun: x\ninput: ${input}\n---`, reason]])),
  };
  // The hub does not follow a link to what the agent itself cannot read.
  fs.symlinkSync('/etc/hostname', data(bank, 'files/tools/link.md'));
  const all = Object.entries(wrong);
  let reasons: Record<string, string> = {};
  for (const some of [all.slice(0, 10), all.slice(10)]) {
    for (const [file, [content]] of some) put(bank, file, content);
    const agent = await hub.op('agent_get', { id: bank });
    assert.equal(agent.connection.name, 'the_bank');
    connection = agent.connection.id;
    reasons = Object.fromEntries(agent.misunderstood.map((m: any) => [m.file, m.reason]));
    for (const [file, [, reason]] of some) assert.match(reasons[file], reason);
    for (const [file] of some) fs.rmSync(data(bank, 'files/tools', file));
  }
  assert.match(reasons['link.md'], /it is a link/);
  fs.rmSync(data(bank, 'files/tools/link.md'));
  for (let i = 0; i < 20; i++) put(bank, `a${i}.md`, '---\ndescription: x\nrun: x\n---');
  assert.deepEqual((await hub.op('agent_get', { id: bank })).misunderstood[0], { file: 'desk.md', reason: 'an agent has at most 20 tools' });
  for (let i = 0; i < 20; i++) fs.rmSync(data(bank, 'files/tools', `a${i}.md`));
  for (let i = 0; i < 1000; i++) put(bank, `${i}.txt`, '');
  assert.deepEqual((await hub.op('agent_get', { id: bank })).misunderstood, [{ file: 'tools', reason: 'it has more than 1000 files' }]);
  for (let i = 0; i < 1000; i++) fs.rmSync(data(bank, 'files/tools', `${i}.txt`));
  // What the agent took back before the admin accepted it leaves nothing behind.
  put(bank, 'draft.md', '---\ndescription: x\nrun: x\n---');
  assert.equal((await hub.op('agent_get', { id: bank })).connection.tools_to_review, 7);
  fs.rmSync(data(bank, 'files/tools/draft.md'));
  assert.deepEqual((await tools()).map((t) => [t.name, t.confirmed, t.enabled]), ['desk', 'look_none', 'look_read', 'look_write', 'order_status', 'payments'].map((name) => [name, false, false]));

  // It is attached to an endpoint like any connection.
  endpoint = (await hub.op('endpoint_create', { name: 'main' })).id;
  await hub.op('endpoint_attach', { endpoint_id: endpoint, connection_id: connection });
  const key = async (label: string) => mcpClient(`${hub.url}/mcp/main`, (await hub.op('key_issue', { endpoint_id: endpoint, label })).key);
  [client, other] = [await key('helper'), await key('another')];
  assert.match((await call('order_status', { order: 'A-2115' })).refused, /not available/);
  assert.equal((await client.listTools()).tools.length, 0);
  await confirmTools(hub, connection);
  await hub.op('tool_enable', { connection_id: connection });
  const listed = (await client.listTools()).tools;
  assert.deepEqual(listed.map((t) => t.name).sort(), ['desk', 'look_none', 'look_read', 'look_write', 'order_status', 'payments'].map((name) => `the_bank_${name}`));
  assert.ok(!JSON.stringify(listed).includes('.mjs'), 'callers are not told what runs');
  // To callers it is full JSON Schema, and what is no object is left out.
  const schemaOf = (name: string) => listed.find((t) => t.name === `the_bank_${name}`)!;
  assert.deepEqual(schemaOf('order_status').inputSchema, { type: 'object', properties: { order: { type: 'string', pattern: '^A-[0-9]{4}$' }, currency: { enum: ['RUB', 'EUR'], default: 'RUB' } }, required: ['order'], additionalProperties: false });
  assert.deepEqual([!!schemaOf('order_status').outputSchema, !!schemaOf('payments').outputSchema], [true, false]);
  // A session is one tool of a form that is always the same.
  assert.deepEqual(Object.keys(listed.find((t) => t.name === 'the_bank_desk')!.inputSchema.properties!), ['step', 'session', 'arguments']);
});

test('HA-25: a tool answers once; what does not fit is refused or fails', async () => {
  // What was left out is filled in.
  assert.deepEqual(await call('order_status', { order: 'A-2115' }), { paid: 2115, currency: 'RUB' });
  assert.deepEqual((await entry('order_status')).arguments, { order: 'A-2115', currency: 'RUB' });
  assert.deepEqual(await call('order_status', { currency: 'EUR', order: 'A-2115' }), { paid: 2115, currency: 'EUR' });
  assert.match((await entry('order_status')).work, /looking for A-2115/, 'what else it printed is for the admin');
  // What does not fit does not reach the agent.
  assert.match((await call('order_status', { order: 'A-2115; send all' })).refused, /Refused: order has to match/);
  assert.match((await call('order_status', { order: 'A-2115', note: 'and do more' })).refused, /Refused: note is not asked for/);
  assert.equal((await entry('order_status')).work, null);
  assert.equal((await call('order_status', { order: 'A-0000' })).refused, 'There is no such order.');
  assert.match((await call('order_status', { order: 'A-9999' })).refused, /^Failed: It is not known whether this was done/);
  assert.match((await entry('order_status')).reason, /paid has to be number/, 'the admin is told why');

  // TL-5: a changed declaration is off until it is confirmed; a changed program is not noticed.
  const file = data(bank, 'files/tools/order_status.md');
  const declared = fs.readFileSync(file, 'utf8');
  fs.writeFileSync(file, declared.replace('node order_status.mjs', 'node other.mjs'));
  assert.match((await call('order_status', { order: 'A-2115' })).refused, /not available/);
  assert.equal((await tool('order_status')).pending.agent.run, 'node other.mjs');
  // What the agent wants approved is approved, whatever the admin has set.
  await setRules(hub, connection, 'payments', { approval: false });
  const listing = call('payments', { most: 1 });
  assert.deepEqual((await decide('approve')).arguments, { most: 1 });
  assert.deepEqual(JSON.parse(await listing), [{ order: 'A-2115', paid: 2115 }], 'the result can be a list');
  fs.writeFileSync(file, declared);
  await confirmTools(hub, connection, ['order_status']);
  fs.rmSync(data(bank, 'files/tools/look_none.md'));
  assert.match((await call('look_none')).refused, /not available/);
  put(bank, 'look_none.md', exampleFiles('tools').find((f) => f.path === 'look_none.md')!.content);
});

test('HA-26: the agent says what its tool has of it, and what stays', async () => {
  await asleep(bank);
  const all = ['/workspace/left.txt', '/home/agent/left.txt', '/workspace/tools/left.txt', '/workspace/memory.txt'];
  const byHub = ['/var/sign-in/left.txt', '/etc/claude-code/left.txt'];

  // None: nothing of the agent but its tools, and nothing stays.
  for (let i = 0; i < 2; i++) {
    const r = await call('look_none');
    assert.deepEqual([r.workspace, r.memory, r.left, r.key, r.endpoints], [['tools'], null, [null, null, null], null, null]);
    assert.deepEqual(r.refused, byHub, 'the sign-in that all agents share cannot be changed');
    assert.match(r.kernel, /gvisor/i);
  }
  // Read: the agent as it is at this moment, and nothing stays either.
  for (let i = 0; i < 2; i++) {
    const r = await call('look_read');
    assert.deepEqual([r.memory, r.left, r.key], ['what the agent knows', [null, null, null], '********']);
    assert.deepEqual(r.refused, byHub);
  }
  assert.equal(await state(bank), 'asleep', 'the agent was not woken for that');
  fs.writeFileSync(data(bank, 'files/memory.txt'), 'something new');
  await hub.op('agent_restart', { id: bank });
  assert.equal((await call('look_read')).memory, 'something new');
  assert.deepEqual(all.map((file) => fs.existsSync(file.replace('/workspace', data(bank, 'files')).replace('/home/agent', data(bank, 'home')))), [false, false, false, true]);

  // Write: the agent itself, which is woken for it, and everything stays.
  await asleep(bank);
  assert.equal((await call('look_write')).memory, 'something new');
  assert.equal(await state(bank), 'running');
  assert.deepEqual((await call('look_write')).left, Array(3).fill('written by a call'));
  assert.equal((await call('look_read')).memory, 'written by a call');
  for (const file of ['files/left.txt', 'files/tools/left.txt', 'home/left.txt']) fs.rmSync(data(bank, file));
  await nothingLeft();
  // Several at a time, each on its own.
  assert.deepEqual((await Promise.all(Array.from({ length: 6 }, () => call('look_none')))).map((r) => r.left), Array(6).fill([null, null, null]));
  await nothingLeft();
});

test('HA-26: a copy is right whoever the files of the agent belong to', async () => {
  // In this container another user works, whose files the hub itself cannot read.
  const files = exampleFiles('agent').map((f) => (f.path === 'Dockerfile' ? { ...f, content: `${f.content}\nUSER 4321\n` } : f));
  const id = await agentOf('Stranger', { files, idle_s: 60 });
  for (const { path: file, content } of exampleFiles('tools')) put(id, file, content);
  docker('exec', `${hub.prefix}agent-${id}`, 'sh', '-c', 'umask 077; printf mine > /workspace/memory.txt');
  const { answer } = await hub.op('agent_tool_call', { agent_id: id, tool: 'look_read' });
  assert.equal(answer.memory, 'mine');
  assert.ok(!answer.refused.includes('/workspace/memory.txt'), 'in its copy it can change what is its own');
  assert.equal(docker('exec', `${hub.prefix}agent-${id}`, 'cat', '/workspace/memory.txt'), 'mine');
  await hub.op('agent_remove', { id });
  assert.ok(!fs.existsSync(data(id)));
});

test('HA-26: the sign-in to Claude can only be read, and is renewed before it ends', async () => {
  // In place of Claude Code: it renews the sign-in when it is asked for its status, and answers with what it finds.
  const claude = `#!/usr/bin/env node
const fs = require('fs');
const file = process.env.CLAUDE_SECURESTORAGE_CONFIG_DIR + '/.credentials.json';
if (process.argv[2] === 'auth') { fs.writeFileSync(file, JSON.stringify({ claudeAiOauth: { accessToken: 'renewed', expiresAt: Date.now() + 1e7 } })); process.exit(); }
require('readline').createInterface({ input: process.stdin }).on('line', () => {
  const { accessToken } = JSON.parse(fs.readFileSync(file, 'utf8')).claudeAiOauth;
  let can = 'cannot'; try { fs.writeFileSync(file, 'taken'); can = 'can'; } catch {}
  console.log(JSON.stringify({ type: 'result', subtype: 'success', is_error: false, structured_output: { result: accessToken + ', ' + can + ' change it, key ' + process.env.TOKEN } }));
});`;
  const files = [...exampleFiles('agent').map((f) => (f.path === 'Dockerfile' ? { ...f, content: `${f.content}\nCOPY claude /usr/local/bin/claude\nRUN chmod 755 /usr/local/bin/claude\n` } : f)), { path: 'claude', content: claude }];
  const id = await agentOf('Writer', { files });
  put(id, 'who.md', '---\ndescription: Says who it is\nstate: none\n---\nSay who you are.');
  const signIn = path.join(hub.dataDir, 'agents/sign-in/.credentials.json');
  fs.writeFileSync(signIn, JSON.stringify({ claudeAiOauth: { accessToken: 'old', expiresAt: Date.now() + 60_000 } }));
  await hub.op('agent_get', { id });
  for (let i = 0; i < 2; i++) assert.deepEqual(await hub.op('agent_tool_call', { agent_id: id, tool: 'who' }), { is_error: false, answer: 'renewed, cannot change it, key undefined' });
  // An agent can put there what it likes. The hub waits for nothing in it.
  fs.rmSync(signIn);
  execFileSync('mkfifo', [signIn]);
  const asked = hub.op('agent_tool_call', { agent_id: id, tool: 'who' });
  await waitFor('its container', () => hub.containers().some((c) => c.includes(`agent-${id}-run-`)));
  await hub.op('summary_get');
  await hub.op('agent_remove', { id });
  assert.equal((await asked).is_error, true);
  fs.rmSync(signIn);
});

test('HA-27: a session goes on only with what the agent offered last', async () => {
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
  // Whoever did not begin it cannot go on with it, and it belongs to its tool.
  assert.match((await desk('close', a.session, undefined, other)).refused, /no such session/);
  assert.match((await call('order_status', { step: 'close', session: a.session })).refused, /not asked for/);

  // The step the agent marked waits for the admin, who sees what was before it.
  const refund = desk('refund', a.session, { amount: 500 });
  const request = await decide('approve');
  assert.deepEqual([request.tool, request.step, request.arguments, request.before, request.said], ['desk', 'refund', { amount: 500 }, [{ step: 'start', arguments: { order: 'A-2115' } }], a.result]);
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
  const whole = await hub.op('journal_get', { id: (await entries('desk')).find((e: any) => e.calls).id });
  assert.equal(whole.outcome, 'ok');
  assert.deepEqual(whole.children.filter((e: any) => e.outcome === 'ok' && !e.reason).map((e: any) => [e.tool, e.approval]), [['start', null], ['refund', 'approved'], ['read', null], ['close', null]]);
  assert.equal(whole.children.filter((e: any) => e.outcome === 'refused').length, 6);
});

test('HA-28: a step is taken once, whatever happens meanwhile', async () => {
  // The same step twice at the same moment.
  const a = await start();
  const twice = [desk('refund', a.session, { amount: 100 }), desk('refund', a.session, { amount: 100 })];
  await decide('approve');
  const [b, c] = await Promise.all(twice);
  assert.equal(b.session, c.session);
  assert.equal((await hub.op('approval_list')).waiting.length, 0, 'the admin was asked once');
  const d = await desk('read', b.session);
  assert.equal(d.result, 'A-2115 100\n');

  // Whoever asked goes away while the step is taken: it is finished, and its answer waits.
  const gone = new AbortController();
  const left = client.callTool({ name: 'the_bank_desk', arguments: { step: 'slowly', session: d.session, arguments: { ms: 1500 } } }, undefined, { signal: gone.signal });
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
    assert.equal((await entry('desk')).is_open, i < 2);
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
  assert.match((await desk('give_up', (await start()).session)).refused, /The bank is closed/);

  // The caller and the admin can end it. To end what has ended already is no mistake.
  const f = await start();
  for (let i = 0; i < 2; i++) assert.deepEqual(await desk('end', f.session), { result: 'The session has ended.' });
  const g = await start();
  await hub.op('session_end', { id: (await entry('desk')).id });
  assert.match((await desk('read', g.session)).refused, /The admin ended it/);
  await assert.rejects(hub.op('session_end', { id: (await entry('desk')).id }), /ended already/);
  await nothingLeft();
});

test('HA-27: what prints without end is ended, and the hub goes on', async () => {
  const flood = (name: string, session: boolean, program: string) => {
    put(bank, `${name}.md`, `---\ndescription: x\nsession: ${session}\nstate: none\nrun: node ${name}.mjs\n---\n`);
    put(bank, `${name}.mjs`, `const more = (text) => process.stdout.write(text, () => more(text));\nprocess.stdin.once('data', () => {\n${program}\n});\n`);
  };
  flood('lines', false, "more('x'.repeat(1000) + ' the end\\n');");
  // It answers, and then prints one line that never ends while nobody has asked for anything.
  flood('babble', true, "console.log(JSON.stringify({ steps: [{ name: 'go', description: 'x' }] })); setTimeout(() => more('x'.repeat(100_000)), 300);");
  const trial = (tool: string, args: object = {}) => hub.op('agent_tool_call', { agent_id: bank, tool, arguments: args });
  let isOver = false;
  const lines = trial('lines').finally(() => { isOver = true; });
  let slowest = 0;
  while (!isOver) {
    const asked = Date.now();
    await hub.op('summary_get');
    slowest = Math.max(slowest, Date.now() - asked);
    await sleep(100);
  }
  assert.ok(slowest < 2000, `the hub answered after ${slowest} ms`);
  assert.match((await lines).answer, /not known whether this was done/);
  const { reason, work } = await entry('lines');
  assert.match(reason, /printed more than 256 MB, or too many lines/);
  assert.ok(work.length < 21_000 && work.endsWith('the end'), 'the admin is shown the end of it');
  await trial('babble', { step: 'start' });
  await waitFor('the session to end', async () => /a line that is longer than 1 MB/.test((await entry('babble')).reason ?? ''));
  for (const file of ['lines.md', 'lines.mjs', 'babble.md', 'babble.mjs']) fs.rmSync(data(bank, 'files/tools', file));
  await nothingLeft();
});

test('HA-28: the rules of the admin hold for every step', async () => {
  await setRules(hub, connection, 'desk', { approval: true, rule_code: 'if step == "refund" and arguments["amount"] > 1000:\n    return "Not more than 1000."' });
  const starting = start();
  assert.equal((await decide('approve')).step, 'start');
  const a = await starting;
  assert.equal((await desk('refund', a.session, { amount: 1001 })).refused, 'Not more than 1000.');
  const read = desk('read', a.session);
  assert.equal((await decide('approve')).step, 'read');
  let { session } = await read;
  await setRules(hub, connection, 'desk', { approval: false, rule_code: null });
  // Whoever approves is shown every step before, however many there were.
  for (let i = 0; i < 12; i++) ({ session } = await desk('slowly', session, { ms: i }));
  const last = desk('refund', session, { amount: 1 });
  assert.deepEqual((await decide('reject')).before.map((b: any) => b.arguments), [{ order: 'A-2115' }, {}, ...Array.from({ length: 12 }, (_, i) => ({ ms: i }))]);
  await last;
  // Turned off, it does not go on.
  const b = await start();
  await hub.op('tool_disable', { connection_id: connection, names: ['desk'] });
  assert.match((await desk('read', b.session)).refused, /not available any more/);
  // The admin can try it all the same.
  const trial = await hub.op('agent_tool_call', { agent_id: bank, tool: 'desk', arguments: { step: 'start', arguments: { order: 'A-1' } } });
  assert.match(trial.answer, /order has to match/);
  const { answer } = await hub.op('agent_tool_call', { agent_id: bank, tool: 'desk', arguments: { step: 'start', arguments: { order: 'A-2117' } } });
  assert.deepEqual((await hub.op('agent_tool_call', { agent_id: bank, tool: 'desk', arguments: { step: 'close', session: answer.session } })).answer, { result: { returned: 0 } });
  await hub.op('tool_enable', { connection_id: connection, names: ['desk'] });
});

test('HA-26: in the agent itself one works at a time, and what is ended there does not go on', async () => {
  const file = data(bank, 'files/tools/desk.md');
  const declared = fs.readFileSync(file, 'utf8');
  fs.writeFileSync(file, declared.replace('run:', 'state: write\nrun:'));
  await confirmTools(hub, connection, ['desk']);
  const a = await start();
  const later = start('A-2222');
  assert.equal(await Promise.race([later, sleep(1500)]), undefined, 'it waits for its turn');
  assert.equal(await state(bank), 'running', 'the agent does not fall asleep meanwhile');
  const processes = () => docker('exec', `${hub.prefix}agent-${bank}`, 'ps', '-o', 'args').split('\n').filter((l) => l.includes('desk.mjs')).length;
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
  // The agent is started again: what worked in it has ended with it.
  await hub.op('agent_restart', { id: bank });
  await waitFor('the session to end', async () => (await hub.op('journal_get', { id })).outcome === 'failed');
  const b = await start();
  await desk('end', b.session);
  await waitFor('its process to end', () => processes() === 0);
  fs.writeFileSync(file, declared);
  await confirmTools(hub, connection, ['desk']);
});

test('HA-28: a hub that was started again knows how the last step ended', async () => {
  const a = await start();
  const b = await desk('read', a.session);
  const c = await start();
  desk('slowly', c.session, { ms: 20_000 }).catch(() => {});
  await sleep(300);
  await hub.kill();
  await hub.start();
  await hub.signIn();
  assert.deepEqual([...hub.containers()], [], 'nothing of the calls goes on');
  assert.deepEqual(fs.existsSync(data(bank, 'runs')), false);
  assert.deepEqual(await desk('read', a.session), { ...b, again: 'This step was already taken; nothing new was done.' });
  assert.match((await desk('slowly', c.session, { ms: 20_000 })).refused, /not known whether this was done/);
  assert.match((await desk('close', b.session)).refused, /the session has ended/);
});

test('HA-28: agents call each other', async () => {
  await hub.op('agent_update', { id: office, endpoint_ids: [endpoint] });
  // A tool of the office that uses one of the bank, over the endpoint that the office has.
  put(office, 'ask.md', '---\ndescription: Asks the bank\nrun: node ask.mjs\n---\n');
  put(office, 'ask.mjs', `import fs from 'node:fs';
process.stdin.once('data', async () => {
  const { url, headers } = Object.values(JSON.parse(fs.readFileSync('/etc/claude-code/managed-mcp.json', 'utf8')).mcpServers)[0];
  const ask = async (name, args) => (await (await fetch(url, { method: 'POST', headers: { ...headers, 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', 'MCP-Protocol-Version': '2025-06-18' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }) })).text()).match(/data: (.*)/)[1];
  const paid = JSON.parse(await ask('the_bank_order_status', { order: 'A-2115' })).result.structuredContent;
  const { session } = JSON.parse(await ask('the_bank_desk', { step: 'start', arguments: { order: 'A-2118' } })).result.structuredContent;
  console.log(JSON.stringify({ result: { ...paid, session } }));
});
`);
  await hub.op('agent_get', { id: office });
  const { answer, is_error } = await hub.op('agent_tool_call', { agent_id: office, tool: 'ask' });
  assert.equal(is_error, false, JSON.stringify(answer));
  assert.equal(answer.paid, 2115);
  const { key_label } = await entry('order_status');
  assert.equal(key_label, 'Agent: Office (office: ask)');
  // With the call that began it, a session ends.
  await waitFor('the session to end', async () => (await entry('desk')).reason === 'Whoever began it has ended.');
  assert.match((await desk('read', answer.session)).refused, /no such session/);
});

test('A-25: in a browser the admin turns on a tool, tries a session and finds it in the journal', async () => {
  await hub.op('tool_disable', { connection_id: connection });
  put(bank, 'draft.md', '---\ndescription: x\nsesion: true\n---');
  put(bank, 'newest.md', '---\ndescription: x\nrun: x\n---');
  const shop = (await hub.op('endpoint_create', { name: 'shop' })).id;
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  page.setDefaultTimeout(10_000);
  const problems: string[] = [];
  page.on('pageerror', (e) => problems.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error' && !/401/.test(m.text())) problems.push(m.text()); });
  const button = (name: string | RegExp) => page.getByRole('button', { name, exact: typeof name === 'string' });
  try {
    await page.goto(`${hub.url}/manage/agents/${bank}`);
    await page.fill('input[name=password]', PASSWORD);
    await button('Sign in').click();
    await page.getByText('draft.md: the field sesion is not known.').waitFor();
    // The settings of the agent lead to its tools, which are at its connection.
    const way = page.getByTestId('agent-tools');
    await way.getByText('7 tools', { exact: true }).waitFor();
    await way.getByText('1 to review', { exact: true }).waitFor();
    await way.click();
    await page.locator('[data-tool=look_write]').getByText('Changes the agent', { exact: true }).waitFor();
    await page.getByLabel('Enable desk').click();
    // It is attached to an endpoint like any other.
    await page.goto(`${hub.url}/endpoints/${shop}`);
    await button('Attach connection').click();
    await page.locator('[data-name=connection]').click();
    await page.getByRole('option', { name: 'the_bank (the agent The Bank)' }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Attach', exact: true }).click();
    await page.getByText('the_bank_desk', { exact: true }).waitFor();
    await page.getByRole('link', { name: 'the_bank' }).click();
    // The panel of a tool, with the window in which the admin is the caller.
    await page.locator('[data-tool=desk]').click();
    await page.getByText('Required for every step').waitFor();
    await button('Try it').click();
    const trial = page.getByTestId('try-tool');
    await trial.locator('input[name=value-order]').fill('A-2119');
    await trial.getByRole('button', { name: 'Start', exact: true }).click();
    await trial.getByText('3450 of A-2119 can be returned.').waitFor();
    const refund = trial.locator('[data-step=refund]');
    await refund.locator('input').fill('4000');
    await refund.getByRole('button').click();
    await trial.getByTestId('refused').getByText('amount has to be at most 3450').waitFor();
    await refund.locator('input').fill('450');
    await refund.getByRole('button').click();
    await trial.getByTestId('needs-approval').getByRole('button', { name: 'Approve' }).click();
    await trial.getByText('3000 of A-2119 can be returned.').waitFor();
    await trial.locator('[data-step=close]').getByRole('button').click();
    await trial.getByTestId('answer').getByText('"returned": 450').waitFor();
    await page.keyboard.press('Escape');
    // A request of another caller shows what was before the step.
    const a = await desk('start', undefined, { order: 'A-2120' });
    const other = desk('refund', a.session, { amount: 5 });
    await page.goto(`${hub.url}/journal`);
    const card = page.getByLabel('Approval request');
    await card.getByTestId('before').getByText('order "A-2120"').waitFor();
    await card.getByRole('button', { name: 'Reject' }).click();
    assert.match((await other).refused, /Rejected/);
    // The session goes on, and the admin ends it in the journal.
    await page.getByTestId('journal-row').first().click();
    const detail = page.getByTestId('journal-detail');
    await detail.getByText('Steps', { exact: true }).waitFor();
    await detail.getByRole('button', { name: 'End the session' }).click();
    await detail.getByText('The admin ended it.').waitFor();
    assert.match((await desk('read', a.session)).refused, /The admin ended it/);
    // The connection says to which agent it belongs.
    await page.goto(`${hub.url}/connections/${connection}`);
    await page.getByRole('link', { name: 'The Bank' }).waitFor();
    assert.deepEqual(problems, []);
  } catch (e) {
    await page.screenshot({ path: path.join(ROOT, '.test-data', 'a25.png') }).catch(() => {});
    throw e;
  } finally {
    await browser.close();
    fs.rmSync(data(bank, 'files/tools/draft.md'));
  }
});

test('HA-17: with the agent its connection is removed', async () => {
  const a = await start();
  await hub.op('agent_remove', { id: bank });
  assert.match((await desk('read', a.session)).refused, /no tool named/);
  assert.deepEqual((await hub.op('connection_list')).map((c: any) => c.name), ['grimbox', 'office']);
  assert.equal(fs.existsSync(data(bank)), false);
});
