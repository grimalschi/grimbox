// A-23 Data of an earlier version (DEP-7, DEP-8): agents, servers and functions become boxes, and what an agent had over
// an endpoint becomes its connections. The data is made here as that version had left it.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { STEPS } from '../src/layout.ts';
import { startHub, call, clientOf, docker, exampleFiles, inBox, isUp, openChat, port, sendEmail, waitFor, waiting, ROOT, SMALL } from './helpers.ts';

// The last version that had agents, servers, functions and endpoints had made the first nine steps.
const EARLIER = 9;
const dataDir = path.join(ROOT, '.test-data', `a23-${Date.now()}`);
const at = (...names: string[]) => path.join(dataDir, ...names);
const write = (name: string, content: string) => { fs.mkdirSync(path.dirname(at(name)), { recursive: true }); fs.writeFileSync(at(name), content); };
const [CHAT, OTHER] = [crypto.randomUUID(), crypto.randomUUID()];
const NOTES = exampleFiles('notes').map(({ path, content }) => ({ path, content: content.replaceAll('/data/variant', '/data/none') }));

function makeEarlier(): void {
  fs.mkdirSync(dataDir, { recursive: true });
  const db = new DatabaseSync(at('grimbox.db'));
  for (const step of STEPS.slice(0, EARLIER)) db.exec(step);
  db.exec(`PRAGMA user_version = ${EARLIER}`);
  const put = (table: string, row: Record<string, unknown>) => {
    const values = Object.values(row).map((value) => (value !== null && typeof value === 'object' ? JSON.stringify(value) : value)) as (string | number | null)[];
    db.prepare(`INSERT INTO ${table} (${Object.keys(row)}) VALUES (${values.map(() => '?')})`).run(...values);
  };
  const created_at = 1;
  put('settings', { key: 'journal_days', value: '30' });
  put('settings', { key: 'idle_s', value: '900' });
  for (const [id, name] of [[1, 'Clerk'], [2, 'Other']] as const) put('agents', { id, name, files: SMALL, env: [{ name: 'KEY', value: 'open-sesame', secret: true }], idle_s: 400, folder_id: null, created_at });
  // A server with two connections. An agent has the first over an endpoint, and an application outside had the second.
  put('servers', { id: 1, name: 'Notes', kind: 'files', files: NOTES, fields: [{ name: 'NOTES_TOKEN', description: 'What it wants to know', secret: true, required: true }], env: [{ name: 'TOKEN', value: 'x${NOTES_TOKEN}' }], created_at });
  put('servers', { id: 2, name: 'Unused', kind: 'remote', url: 'https://elsewhere.test/mcp', created_at });
  for (const [id, name] of [[1, 'notes'], [2, 'private']] as const) put('connections', { id, name, server_id: 1, vals: { NOTES_TOKEN: `the-${name}-token` }, created_at });
  const tool = (connection_id: number, name: string, input: string[], more: object = {}) => put('tools', {
    connection_id, name, definition: { name, description: `The tool ${name}`, inputSchema: { type: 'object', properties: Object.fromEntries(input.map((field) => [field, { type: 'string' }])), required: input } }, confirmed: 1, enabled: 1, ...more,
  });
  tool(1, 'list_notes', []);
  tool(1, 'add_note', ['text'], { rate_count: 5, rate_period_s: 60 });
  tool(1, 'send_message', ['channel', 'text'], { approval: 1, rule_schema: { type: 'object', properties: { channel: { const: 'support' }, text: { type: 'string' } }, required: ['channel', 'text'] } });
  tool(1, 'token_status', [], { rule_code: 'True' });
  tool(1, 'fail', [], { enabled: 0 });
  tool(2, 'list_notes', []);
  // The hub itself was one of the connections.
  put('connections', { id: 3, name: 'grimbox', server_id: null, created_at });
  tool(3, 'agent_list', []);
  tool(3, 'endpoint_list', []);
  tool(3, 'folder_create', ['name'], { approval: 1 });
  for (const [id, name] of [[1, 'work'], [2, 'outside']] as const) put('endpoints', { id, name, created_at });
  for (const [endpoint_id, connection_id] of [[1, 1], [1, 3], [2, 2]]) put('attachments', { endpoint_id, connection_id, prefix: '', position: 0 });
  put('agent_endpoints', { agent_id: 1, endpoint_id: 1 });
  put('keys', { endpoint_id: 2, label: 'Outside', key: 'gbk_x', created_at });
  put('functions', { id: 1, name: 'hello', kind: 'image', image: 'node:24-alpine', env: [], created_at });
  put('triggers', { agent_id: 1, name: 'New order', instruction: 'Look at the order.', input: { type: 'object', properties: { order: { type: 'integer' }, note: { type: 'string' } }, required: ['order'] }, output: { type: 'object', properties: { ok: { type: 'boolean' } } }, key: 'k' });
  for (const [id, name] of [[1, 'orders'], [2, 'nobody']] as const) put('mailboxes', { id, name, address: `${name}-abcdefgh`, created_at });
  put('emails', { mailbox_id: 1, at: Date.now(), sender: 'x', subject: 'First', attachments: [], folder: '000001-2026-12-01-first', hash: 'h' });
  for (const agent_id of [1, 2]) put('agent_mailboxes', { agent_id, mailbox_id: 1 });
  put('journal', { at: Date.now(), endpoint: 'work', key_label: 'Agent: Clerk', connection: 'notes', tool: 'add_note', arguments: { text: 'long ago' }, outcome: 'ok', duration_ms: 5 });
  db.close();

  // What it kept in files.
  for (const id of [1, 2]) {
    fs.mkdirSync(at(`agents/${id}/home`), { recursive: true });
    fs.mkdirSync(at(`agents/${id}/files`), { recursive: true });
  }
  write('agents/1/files/note.txt', 'of the agent');
  write('agents/1/files/tools/price.md', '---\ndescription: Tells a price\ninput:\n  item: { type: string, maxLength: 20 }\nrun: node price.mjs\n---\n');
  write('agents/1/files/tools/price.mjs', "process.stdin.once('data', (d) => console.log(JSON.stringify({ result: `${JSON.parse(d).arguments.item}: 5` })));");
  write('agents/1/files/tasks/report.md', '---\nname: The weekly report\nwhen: "0 18 * * 5"\npaused: true\n---\nWrite the report.\n');
  write('agents/1/files/tasks/orders.md', '---\nname: Orders\nwhen: mail orders\n---\nCount the orders.\n');
  write('agents/1/home/.config/interface.json', JSON.stringify({ unseen: [CHAT], model: 'opus' }));
  write('agents/1/home/.config/tasks.json', JSON.stringify({ zone: 'Asia/Tokyo' }));
  const said = { parentUuid: null, sessionId: CHAT, type: 'user', uuid: crypto.randomUUID(), timestamp: '2026-12-01T10:00:00.000Z', cwd: '/workspace', version: '2.1.0', isSidechain: false, userType: 'external', message: { role: 'user', content: 'what was said long ago' } };
  write(`agents/1/home/.claude/projects/-workspace/${CHAT}.jsonl`, [{ type: 'tag', tag: 'chat', sessionId: CHAT }, said].map((line) => `${JSON.stringify(line)}\n`).join(''));
  write(`agents/1/home/.claude/projects/-workspace/${OTHER}.jsonl`, `${JSON.stringify({ ...said, sessionId: OTHER, entrypoint: 'cli', message: { role: 'user', content: 'what was said at a console' } })}\n`);
  write('connections/1/notes.json', '["kept"]');
  write('functions/1/state.txt', 'of the function');
  write('mail/1/000001-2026-12-01-first/email.md', 'From: x\n\nFirst');
  for (const name of ['agents', 'connections', 'functions', 'mail']) docker('run', '--rm', '-v', `${dataDir}:/data`, 'node:24-alpine', 'chmod', '-R', 'a+rwX', `/data/${name}`);
}

makeEarlier();
const mailPort = await port();
// Somebody finds that the first start takes long, and breaks it off.
const hub = await startHub('a23', { dataDir, brokenOffAt: 'the agent Clerk is a box now', env: { GRIMBOX_MAIL_DOMAIN: 'in.example.test', GRIMBOX_MAIL_PORT: String(mailPort) } });
after(() => hub.cleanup());

test('A-23: the hub starts on data of an earlier version, and has everything in the new form', async () => {
  await hub.signIn();
  const boxes = Object.fromEntries((await hub.op('box_list')).map((it: any) => [it.name, it.id]));
  assert.deepEqual(Object.keys(boxes).sort(), ['Clerk', 'Notes', 'Other', 'Unused', 'hello']);
  const get = (name: string) => hub.op('box_get', { id: boxes[name] });
  assert.ok(fs.existsSync(at(`grimbox-${EARLIER}.db`)), 'a copy of the database is kept');
  assert.equal((await hub.op('settings_get')).journal_days, 30);

  // The agent, with what it offered and did.
  const clerk = await get('Clerk');
  assert.deepEqual([clerk.id, clerk.container, clerk.idle_s, clerk.env], [1, 'own', 400, [{ name: 'KEY', value: '********', secret: true }]]);
  assert.deepEqual(clerk.slots.map((it: any) => [it.name, it.title, it.kind, it.ephemeral]), [['price', 'Tells a price', 'program', true]]);
  assert.deepEqual(clerk.tasks.map((it: any) => [it.name, it.title, it.when, it.isPaused, it.problem]).sort(), [['orders', 'Orders', 'When an email comes to orders', false, null], ['report', 'The weekly report', 'At 18:00, only on Friday', true, null]]);
  assert.deepEqual(clerk.webhooks.map((it: any) => [it.name, it.title, it.answers]), [['new-order', 'New order', 'claude']]);
  assert.match(hub.output(), /the trigger New order of Clerk is a webhook now, with another address/);
  // What it did not have to be given may still be missing. Without a sign-in Claude cannot answer then.
  const { value: address } = await hub.op('secret_show', { kind: 'webhook_address', id: clerk.webhooks[0].id });
  const order = async (body: string) => (await fetch(address, { method: 'POST', body })).status;
  assert.deepEqual([await order('{"note": "x"}'), await order('{"order": 5}')], [400, 502]);

  // What it had over its endpoint is a connection to the server, which is a box, with the same restrictions or more.
  const { connections: [own, ofHub] } = await get('Clerk').then((it) => ({ connections: it.connections.sort((a: any) => (a.name === 'notes' ? -1 : 1)) }));
  assert.deepEqual([own.name, own.slot.box.name, own.values, ofHub.name, ofHub.slot.id], ['notes', 'Notes', { NOTES_TOKEN: '********' }, 'grimbox', 0]);
  const rules = Object.fromEntries(own.slot.tools.map((it: any) => [it.name, [it.approval, it.limit, it.input]]));
  assert.deepEqual(rules, {
    list_notes: [false, null, null], add_note: [false, '5 per minute', null],
    send_message: [true, null, { channel: { const: 'support' } }], token_status: [true, null, null],
  });
  assert.deepEqual((await hub.op('connection_get', { id: ofHub.id })).operations.filter((it: any) => it.on).map((it: any) => [it.name, it.approval]), [['box_list', false], ['folder_create', true]]);
  // What only an application outside used is there with its values, for the box itself.
  assert.deepEqual((await get('Notes')).connections.map((it: any) => [it.name, it.slot.name]), [['private', 'private']]);
  assert.deepEqual([(await get('Unused')).slots, (await get('hello')).slots], [[], []]);

  // It works. The server is started from the image that it had, with the data of the connection.
  await hub.op('box_restart', { id: 1 });
  await isUp(hub, 1);
  const client = await clientOf(hub, 1, 'notes');
  assert.deepEqual(await call(client, 'list_notes'), { notes: ['kept'] });
  const message = call(client, 'send_message', { text: 'hello' });
  assert.deepEqual((await waiting(hub)).request.arguments, { text: 'hello', channel: 'support' });
  await hub.op('approval_decide', { id: (await waiting(hub)).id, decision: 'approve' });
  assert.deepEqual(JSON.parse(await message).received, { channel: 'support', text: 'hello' });
  await client.close();
  // So does what it offers itself, and its files, chats and emails are where they belong.
  await hub.op('slot_connect', { box_id: boxes.Other, slot_id: clerk.slots[0].id });
  await hub.op('box_restart', { id: boxes.Other });
  await isUp(hub, boxes.Other);
  assert.equal((await inBox(hub, boxes.Other, ['hub', 'call', 'price.ask', '{"item": "Tea"}'])).out, 'Tea: 5');
  assert.equal((await inBox(hub, 1, ['sh', '-c', 'cat note.txt; ls /mail/orders'])).out, 'of the agent000001-2026-12-01-first');
  const chat = await openChat(hub, 1, CHAT);
  assert.equal((await chat.items())[0].text, 'what was said long ago');
  // One that the interface of the agent did not call a chat is found as well.
  await waitFor('the other chat', () => chat.heard.findLast((m) => m.chats).chats.some((it: any) => it.title === 'what was said at a console'));
  chat.close();
  assert.equal(fs.readFileSync(at('boxes', String(boxes.hello), 'files', 'data', 'state.txt'), 'utf8'), 'of the function');
  assert.deepEqual((await hub.op('journal_read', { q: 'long ago' })).map((e: any) => [e.caller, e.called]), [['Agent: Clerk', 'notes']]);

  // An email to the address from before reaches the box. The mailbox that nobody could read is gone.
  const [mailbox] = clerk.mailboxes;
  assert.deepEqual([mailbox.address, mailbox.emails, (await get('Other')).mailboxes], ['orders-abcdefgh@in.example.test', 1, []]);
  assert.match(hub.output(), /the mailbox orders belongs to Clerk now, and not to Other any more/);
  assert.match(hub.output(), /no agent could read the mailbox nobody, so nobody-abcdefgh takes no emails any more/);
  await sendEmail(mailPort, { from: 'a@b.example', to: mailbox.address, subject: 'Second', text: 'x' });
  await waitFor('the email to be there', async () => (await get('Clerk')).mailboxes[0].emails === 2);
});

test('A-23: it is done once, and nothing of it is left', async () => {
  await hub.stop();
  assert.deepEqual(['agents', 'old-connections'].filter((name) => fs.existsSync(at(name))), []);
  const db = new DatabaseSync(at('grimbox.db'));
  const left = db.prepare(`SELECT name FROM sqlite_master WHERE sql GLOB '*old_*' OR name GLOB '*agent*'`).all();
  db.close();
  assert.deepEqual(left, []);
  await hub.start();
  await hub.signIn();
  assert.doesNotMatch(hub.output(), /Bringing over/);
  assert.equal((await hub.op('box_list')).length, 5);
});
