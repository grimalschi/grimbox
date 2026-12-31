// A-28 Chats that were begun inside a box, without the hub: by Claude with a command, and at the terminal. The hub finds them
// when somebody opens the box, and while something goes on in a chat. A stand-in answers in place of the model.
import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { startHub, askingModel, awake, dockerHostAddress, makeBox, openChat, port, waitFor } from './helpers.ts';
import { beginningIn, nameIn } from '../src/chat-messages.ts';
import { startModel } from './doubles.ts';

const model = await startModel(dockerHostAddress(), await port());
const hub = await startHub('a28');
let box = 0;
let chat: Awaited<ReturnType<typeof openChat>>;
before(async () => {
  await hub.signIn();
  box = await makeBox(hub, 'Clerk', { env: askingModel(model), offers: {
    tasks: { asking: { title: 'Asking', when: '0 1 * * *', run: 'claude -p "asked by a program"' } }, webhooks: { news: { title: 'News', claude: 'Say what is new.' } },
  } });
  await open();
});
after(async () => { chat.close(); model.close(); await hub.cleanup(); });

// Somebody opens the box, in a new chat or in the one that is given.
async function open(id?: string): Promise<void> {
  chat?.close();
  chat = await openChat(hub, box, id);
  await chat.items();
}
type Row = { id: string; title: string; unseen: boolean };
const list = (): Row[] => chat.heard.findLast((m) => m.chats).chats;
const named = (title: string) => list().find((it) => it.title === title);
const inList = (title: string) => waitFor(`“${title}” to be in the list`, () => named(title));
// Has Claude run a command in the chat, and returns what it printed.
const runs = async (command: string): Promise<string> => (await chat.say(`run: ${command}`)).find((item) => item.kind === 'tool')!.result!;
// What was said in a chat, and what is answered when somebody goes on in it.
const goesOn = async (id: string) => {
  const its = await openChat(hub, box, id);
  try { return [(await its.items()).map(({ kind, text }) => [kind, text]), (await its.say('and from outside')).at(-1)!.text]; } finally { its.close(); }
};
// What Claude Code has saved, in whatever folder, and what it has of a chat.
const projects = () => path.join(hub.dataDir, 'boxes', String(box), 'home/.claude/projects');
const saved = () => (fs.existsSync(projects()) ? fs.readdirSync(projects(), { recursive: true }).map(String) : []);
const filesOf = (id: string) => saved().filter((name) => name.includes(id));

test('CH-16: what Claude has begun with a command is in the list once it has ended, but not what a program has asked', async () => {
  // Neither what a program asks nor the answer to a service is a chat of people.
  await hub.op('task_do', { box_id: box, name: 'asking' });
  const { webhooks: [{ id: hook }] } = await hub.op('box_get', { id: box });
  assert.ok((await fetch((await hub.op('secret_show', { kind: 'webhook_address', id: hook })).value, { method: 'POST', body: 'x' })).ok);

  await runs('claude -p --name "The lease" "read the lease"; mkdir -p sub; cd sub; claude -p "in another folder"');
  const [lease, elsewhere] = [await inList('The lease'), await inList('in another folder')];
  assert.deepEqual(await goesOn(lease.id), [[['user', 'read the lease'], ['text', 'You said: read the lease']], 'You said: and from outside']);
  assert.equal((await goesOn(elsewhere.id))[1], 'You said: and from outside');
  assert.ok(!lease.unseen, 'whoever began it has had the answer');

  // What would end with the container without the hub knowing of it is not possible.
  assert.match(await runs('claude --bg "in the background"'), /'--bg' is disabled/);

  // One in the background is there when it has ended, of which Claude is told.
  const begin = { type: 'tool_use', name: 'Bash', input: { command: 'claude -p --name Slow "slowly 5 and with care"', description: 'Begin another chat', run_in_background: true } };
  await chat.say(`replies: ${JSON.stringify([[begin], [{ type: 'text', text: 'It has begun.' }]])}`);
  await open(chat.id);
  assert.equal(named('Slow'), undefined, 'it still goes on');
  await inList('Slow');
  assert.equal(list().length, 4);
  assert.equal(saved().filter((name) => /^[^/]+\/[^/]+\.jsonl$/.test(name)).length, 6, 'Claude Code has the other two as well');
});

test('CH-16: what was said at the terminal is there when the box is opened', async () => {
  await hub.op('box_terminal_start', { id: box });
  let screen = '';
  const shows = (what: RegExp) => waitFor(`the terminal to show ${what}`, async () => { screen += (await hub.op('box_terminal_read', { id: box })).output; return what.test(screen); });
  await shows(/bypass permissions on/);
  await hub.op('box_terminal_write', { id: box, input: 'terminal-talk' });
  await shows(/terminal-talk/);
  await hub.op('box_terminal_write', { id: box, input: '\r' });
  await waitFor('the answer', () => saved().some((name) => name.endsWith('.jsonl') && fs.readFileSync(path.join(projects(), name), 'utf8').includes('"You said: terminal-talk"')));
  // It is given a name after something was said in it.
  await hub.op('box_terminal_write', { id: box, input: '/rename named-there' });
  await shows(/named-there/);
  await hub.op('box_terminal_write', { id: box, input: '\r' });
  await waitFor('the name', () => saved().some((name) => name.endsWith('.jsonl') && nameIn(fs.readFileSync(path.join(projects(), name), 'utf8')) === 'named-there'));
  await hub.op('box_terminal_end', { id: box });
  // It takes a moment to end.
  const { id } = await waitFor('it to be there', async () => { await open(); return named('named-there'); });
  assert.deepEqual(await goesOn(id), [[['user', 'terminal-talk'], ['text', 'You said: terminal-talk'], ['user', '/rename named-there'], ['note', 'Session renamed to: named-there']], 'You said: and from outside']);
});

test('CH-16: one that was cut off when the box fell asleep is there too', async () => {
  await runs('(claude -p --name "Cut off" "run: sleep 60" >/dev/null 2>&1 &); sleep 3');
  chat.close();
  await hub.op('box_update', { id: box, idle_s: 1 });
  await waitFor('the box to sleep', async () => (await hub.op('box_get', { id: box })).state === 'asleep');
  await open();
  const { id } = await inList('Cut off');
  await awake(hub, box);
  assert.equal((await goesOn(id))[1], 'You said: and from outside');
});

test('CH-4: the command /rename gives a chat its name here too', async () => {
  await open();
  await chat.say('what is said first');
  const name = async () => { await open(chat.id); return list().find(({ id }) => id === chat.id)!.title; };
  await chat.say('/rename By a command');
  assert.equal(await name(), 'By a command');
  // The last name counts, wherever it was given, and one that Claude Code has kept from before does not come back.
  chat.send({ rename: chat.id, title: 'By the menu' });
  await inList('By the menu');
  await chat.say('/rename');
  assert.equal(await name(), 'By the menu', 'it has found no name by itself');
  await chat.say('and on');
  assert.equal(await name(), 'By the menu');
  await chat.say('/rename By a command');
  assert.equal(await name(), 'By a command');
});

test('CH-3: a chat is found where Claude has taken it, and a deleted one does not come back', async () => {
  await open();
  const { id } = chat;
  const load = [{ type: 'tool_use', name: 'ToolSearch', input: { query: 'select:EnterWorktree' } }];
  await chat.say(`replies: ${JSON.stringify([load, [{ type: 'tool_use', name: 'EnterWorktree', input: { name: 'side' } }], [{ type: 'text', text: 'I am in the worktree.' }]])}`);
  assert.deepEqual(filesOf(id), [`-workspace--claude-worktrees-side/${id}.jsonl`]);
  // From now on it is only saved.
  const again = async () => { await hub.stop(); await hub.start(); await hub.signIn(); };
  await again();
  await open(id);
  assert.equal((await chat.items()).at(-1)!.text, 'I am in the worktree.');
  assert.equal((await chat.say('and on')).at(-1)!.text, 'You said: and on');

  // A fork in which nothing was said yet needs the chat from which it goes on, also when that is deleted.
  chat.send({ fork: id, turn: 50 });
  const { chat: fork } = await waitFor('the fork', () => chat.heard.find((m) => m.turn === 50 && m.chat));
  const remove = async (id: string) => { chat.send({ remove: id }); await waitFor('it to be gone', () => !list().some((it) => it.id === id)); };
  await remove(id);
  await again();
  await open(fork.id);
  assert.equal((await chat.items()).at(-1)!.text, 'You said: and on');
  await runs('claude -p --name "One more" "x"');
  await inList('One more');
  assert.ok(!list().some((it) => it.id === id), 'the hub has looked, and does not take it for a new one');
  await remove(fork.id);
  await waitFor('nothing to be left of both', () => !filesOf(id).length && !filesOf(fork.id).length);
});

test('CH-16: a chat has the name that it was given, or one after what was said first', () => {
  const said = (content: unknown, more = {}) => ({ type: 'user', uuid: 'u', timestamp: '2026-12-01T10:00:00.000Z', entrypoint: 'cli', message: { content }, ...more });
  const given = { type: 'custom-title', customTitle: 'Mine' };
  const begins = (...lines: unknown[]) => beginningIn(lines.map((line) => JSON.stringify(line)).join('\n'));
  assert.deepEqual([begins(said('hello')), begins(given, said('hello'))], ['hello', 'Mine'].map((name) => ({ name, at: Date.parse('2026-12-01T10:00:00.000Z') })));
  // After /clear Claude Code goes on in another file.
  assert.equal(begins(said('<command-name>/clear</command-name>'), said('and now'))?.name, 'and now');
  // What a program asks is none, and what a box has put there itself does no harm.
  assert.deepEqual([nameIn(['{"type":"custom-title","customTitle":"One"}', '{"type":"custom-title","customTitle":"Two"}', '{"type":"custom-title","customTitle":5}', '"custom-title"', '{"type":"custom-title","cust'].join('\n')), nameIn('')], ['Two', undefined]);
  for (const none of [[said('hello', { entrypoint: 'sdk-cli' })], [given], [null, 5, said([null]), said(5)], []]) assert.equal(begins(...none), undefined);
});
