// The server of the interface: chats with Claude Code, shown as a messenger. The page and this
// server talk over one WebSocket in short JSON messages. A chat that is going on is a process of
// its own, chat.ts; this server passes on what it tells and what people say to it.
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { deleteSession, forkSession, listSessions, renameSession, tagSession, type EffortLevel } from '@anthropic-ai/claude-agent-sdk';
import type { ServerWebSocket } from 'bun';
import type { Order, Start } from './chat';
import { apply, type Change, type Item, type Items, type State } from './item';
import { fileOf, FOLDER, itemsIn, MARK, saved, UPLOADS, whole, withFiles, withoutFiles } from './messages';
import { begun, change, clock, NOTHING, saying, schedule, type Task, tasks, useZone, watch } from './tasks';
import { answerTrigger, answering } from './triggers';

// The hub gives the port to listen on, and a secret that its requests carry.
const { PORT = '8080', GRIMBOX_SECRET, ...ENV } = process.env;
// How long a chat keeps running when nobody looks at it and nothing goes on in it.
const UNUSED_MS = 60_000;
// How long what goes on in its background keeps it running, and the agent awake, after Claude has
// ended its work. Some of it never ends, such as a server that was started for a trial.
const BACKGROUND_MS = 3_600_000;
// The code with which a page is told that the agent goes to sleep.
const ASLEEP = 4000;

// What goes wrong with one page or one chat does not end the others. The agent does not see what
// its container prints, so it is written down as well.
const LOG = '/tmp/interface.log';
function failed(what: unknown): void {
  console.error(what);
  try {
    fs.appendFileSync(LOG, `${new Date().toISOString()} ${what instanceof Error ? what.stack : what}\n`);
  } catch { /* the disk is full */ }
}

// The page is put together from the files in `page` at the start, so a change of it takes effect
// with a restart, like every other change. The names in it are kept: they say where a mistake is.
const built = await Bun.build({
  entrypoints: [path.join(import.meta.dir, 'page/index.html')],
  define: { 'process.env.NODE_ENV': '"production"' },
  minify: { whitespace: true, syntax: true },
  // Otherwise every font would be written into the styles. So the browser loads those it needs.
  external: ['*.woff2'],
  splitting: true,
  publicPath: './',
});
const PAGE = new Map(built.outputs.map((file) => [path.basename(file.path), file]));
// Another one after any change in this folder. By it an open page notices that it is outdated.
const VERSION = Bun.hash(fs.readdirSync(import.meta.dir, { recursive: true, withFileTypes: true })
  .filter((file) => file.isFile() && !file.parentPath.includes('node_modules'))
  .map((file) => fs.readFileSync(path.join(file.parentPath, file.name), 'latin1')).join()).toString(36);

process.on('uncaughtException', failed);
process.on('unhandledRejection', failed);

// ---------- what is remembered ----------

type Memory = {
  // Chosen for all chats; without a choice Claude Code decides.
  model?: string;
  effort?: EffortLevel;
  // What Claude Code offered last, to be shown before a chat is started.
  models?: object[];
  commands?: object[];
  // The chats with an answer or a question that nobody has seen.
  unseen?: string[];
  // When people said something last in each chat. The time of its file is another one: Claude Code
  // also writes there when it ends.
  said?: Record<string, number>;
};
const MEMORY = `${ENV.HOME}/.config/interface.json`;
const memory: Memory = fs.existsSync(MEMORY) ? JSON.parse(fs.readFileSync(MEMORY, 'utf8')) : {};
function remember(news: Memory): void {
  Object.assign(memory, news);
  fs.mkdirSync(path.dirname(MEMORY), { recursive: true });
  fs.writeFileSync(`${MEMORY}.new`, JSON.stringify(memory));
  fs.renameSync(`${MEMORY}.new`, MEMORY);
}
const offers = () => ({ model: memory.model ?? '', effort: memory.effort ?? '', models: memory.models ?? [], commands: memory.commands ?? [] });

// ---------- chats ----------

// `chat` is the one that a page shows. `turn` is a number that the page gives each time it turns to
// another chat: by it the page knows whether it still asks for a chat when that arrives. A page is
// hidden while another tab of the browser is in front of it, or another page of the hub in its place.
type PageData = { chat?: string; turn?: number; isHidden?: boolean };
type Page = ServerWebSocket<PageData>;
const pages = new Set<Page>();
// What is long is compressed on the way, a whole chat above all.
const sendText = (page: Page, text: string) => page.send(text, text.length > 1000);
const send = (page: Page, message: object) => sendText(page, JSON.stringify(message));
const sendAll = (message: object) => { for (const page of pages) send(page, message); };
const viewers = (id: string) => [...pages].filter((page) => page.data.chat === id);

// Whether something in a chat has not been seen. The hub shows the number of these chats.
function markSeen(id: string | undefined, isSeen: boolean): void {
  const unseen = new Set(memory.unseen);
  if (!id || unseen.has(id) !== isSeen) return;
  if (isSeen) unseen.delete(id); else unseen.add(id);
  remember({ unseen: [...unseen] });
  refresh(0);
}

// Each chat that is going on has a socket here.
const CHATS = `/tmp/chats-${PORT}`;
fs.mkdirSync(CHATS, { recursive: true, mode: 0o700 });

const asItem = ({ id, text }: { id: string; text: string }) => itemsIn({ type: 'user', uuid: id, message: { content: text } })[0];

// A chat that is going on. The others are only saved.
class Chat {
  items: Items = new Map();
  state: State = 'idle';
  since = 0;
  doing = '';
  tasks: string[] = [];
  // It was told to end, and hears nothing any more.
  ending = false;
  readonly ended: Promise<unknown>;
  private socket: net.Socket | undefined;
  // What it is told before it listens.
  private early: Order[] = [];
  private unused: Timer | undefined;
  private idleSince = Date.now();

  // Starts a chat, or takes over one that went on while the interface was restarted.
  constructor(readonly id: string, isRunning = false, title?: string) {
    const socket = `${CHATS}/${id}`;
    if (!isRunning) {
      const start: Start = { id, socket, fresh: !fileOf(id), title, model: memory.model, effort: memory.effort };
      const log = fs.openSync(LOG, 'a');
      Bun.spawn(['bun', path.join(import.meta.dir, 'chat.ts'), JSON.stringify(start)], {
        cwd: FOLDER, env: { ...ENV, ...clock(), INTERFACE_PORT: PORT, CHAT_ID: id, NODE_NO_WARNINGS: '1' }, stdio: ['ignore', 'ignore', log], detached: true,
      }).unref();
      fs.closeSync(log);
    }
    // A loaded machine takes its time to start one.
    this.ended = this.listen(socket, isRunning ? 1 : 600).catch((e) => {
      fs.rmSync(socket, { force: true });
      if (!isRunning) this.hear({ item: { id: crypto.randomUUID(), kind: 'note', bad: true, text: `The chat was not started: ${e.message}` }, state: 'idle' });
    }).then(() => {
      clearTimeout(this.unused);
      live.delete(id);
      for (const page of viewers(id)) send(page, { id, state: 'idle' });
      refresh(100);
    });
    this.rest();
  }

  private async listen(address: string, tries: number): Promise<void> {
    let socket: net.Socket | undefined;
    while (!socket) {
      socket = await new Promise<net.Socket>((resolve, reject) => {
        const attempt = net.connect(address, () => resolve(attempt)).on('error', reject);
      }).catch(async (e) => {
        if (--tries <= 0) throw e;
        await Bun.sleep(100);
        return undefined;
      });
    }
    this.socket = socket;
    let rest = '';
    socket.setEncoding('utf8').on('data', (text) => {
      const lines = (rest + text).split('\n');
      rest = lines.pop()!;
      for (const line of lines) {
        const change = JSON.parse(line);
        this.hear(change);
        // The page that sent these words knows by this that they have arrived.
        if (change.item?.kind === 'user') sendAll({ heard: change.item.id });
      }
    });
    await new Promise((resolve) => socket.on('close', resolve).on('error', () => {}));
  }

  private hear({ items, models, commands, ...change }: Change & { items?: Item[]; models?: object[]; commands?: object[] }): void {
    if (models) {
      remember({ models, commands });
      sendAll({ offers: offers() });
      if (!items) return;
    }
    // The first that it tells: all it knows. What was said to it meanwhile comes after that.
    if (items) {
      this.items = new Map(items.map((item) => [item.id, item]));
      const { early } = this;
      this.early = [];
      if (!early.some(({ say }) => say)) Object.assign(this, change);
      for (const { say } of early) if (say) apply(this.items, { item: asItem(say) });
      for (const page of viewers(this.id)) show(page, this);
      for (const order of early) this.order(order);
      this.rest();
      return;
    }
    apply(this.items, change);
    for (const page of viewers(this.id)) send(page, { id: this.id, ...change });
    if (change.state) {
      const isTold = [...this.items.values()].findLast((item) => item.kind === 'text')?.text?.trim() !== NOTHING;
      if (change.state !== 'working' && this.state === 'working' && isTold && viewers(this.id).every((page) => page.data.isHidden)) markSeen(this.id, false);
      if (change.state === 'idle' && this.state !== 'idle') this.idleSince = Date.now();
      Object.assign(this, change);
      this.rest();
    }
    if (!change.more) refresh(change.state ? 100 : 2000);
  }

  order(order: Order): void {
    if (this.socket) return void this.socket.write(`${JSON.stringify(order)}\n`);
    this.early.push(order);
    if (order.say) this.hear({ item: asItem(order.say), state: 'working', since: Date.now() });
  }

  // Whether it keeps the agent awake.
  get isAtWork(): boolean {
    return this.state === 'working' || (this.tasks.length > 0 && Date.now() - this.idleSince < BACKGROUND_MS);
  }

  // Whether everything that was said in it has reached Claude Code.
  get isHeard(): boolean {
    return !this.early.length;
  }

  // Ends a chat that nobody needs after a while. It goes on when something is said in it again.
  rest(): void {
    clearTimeout(this.unused);
    if (this.state === 'idle' && !viewers(this.id).length) this.unused = setTimeout(() => this.end(), this.isAtWork ? BACKGROUND_MS : UNUSED_MS);
  }

  async end(): Promise<void> {
    if (!this.ending) this.order({ end: true });
    this.ending = true;
    const kill = setTimeout(() => {
      this.socket?.destroy();
      Bun.spawnSync(['pkill', '-KILL', '-f', `chat.ts .*${this.id}`]);
    }, 6000);
    await this.ended;
    clearTimeout(kill);
  }
}

const live = new Map<string, Chat>();
// The chat that was shown last.
let latest: string | undefined;

// The chat with this identifier, going on. One that is about to end is started anew.
async function started(id: string, title?: string): Promise<Chat> {
  const old = live.get(id);
  if (old?.ending) await old.ended;
  if (!live.has(id)) {
    const chat = new Chat(id, false, title);
    live.set(id, chat);
    // Until it tells what it knows, it is shown as it was saved.
    for (const item of (await saved(id)).values()) if (!chat.items.has(item.id)) apply(chat.items, { item });
  }
  return live.get(id)!;
}

type Shown = Pick<Chat, 'id' | 'items' | 'state' | 'since' | 'doing' | 'tasks'>;
const asShown = ({ id, items, state, since, doing, tasks }: Shown) => ({ id, items: [...items.values()], state, since, doing, tasks });
const show = (page: Page, chat: Shown) => send(page, { chat: asShown(chat), turn: page.data.turn });
// A chat as it is now, going on or only saved.
const found = async (id: string): Promise<Shown> => live.get(id) ?? { id, items: await saved(id), state: 'idle', since: 0, doing: '', tasks: [] };
// By this it is recognised whether a page shows it as it is.
const markOf = (chat: Shown) => Bun.hash(JSON.stringify(asShown(chat))).toString(36);

// Makes a page show a chat, or nothing.
function turn(page: Page, id?: string): void {
  const left = live.get(page.data.chat ?? '');
  page.data.chat = id;
  left?.rest();
  if (!id) return;
  live.get(id)?.rest();
  latest = id;
  if (!page.data.isHidden) markSeen(id, true);
}

async function open(page: Page, id: string, known?: string): Promise<void> {
  turn(page, id);
  const chat = await found(id);
  if (page.data.chat === id && !(known && known === markOf(chat))) show(page, chat);
}

async function say(page: Page, said: { id: string; text: string }, id: string): Promise<void> {
  const chat = await started(id);
  // A page that lost its connection says everything again of which it does not know that it was heard.
  if (chat.items.has(said.id)) return void send(page, { heard: said.id });
  if (page.data.chat !== id) {
    turn(page, id);
    show(page, chat);
  }
  chat.order({ say: said });
  remember({ said: { ...memory.said, [id]: Date.now() } });
}

// A copy of a chat up to a message, which goes on in another direction.
async function fork(page: Page, id: string, at?: string): Promise<void> {
  const title = (await list()).find((chat) => chat.id === id)?.title.replace(/( \(fork\))+$/, '');
  const { sessionId } = await forkSession(id, { dir: FOLDER, upToMessageId: at, title: title && `${title} (fork)` });
  await tagSession(sessionId, MARK, { dir: FOLDER });
  remember({ said: { ...memory.said, [sessionId]: Date.now() } });
  await open(page, sessionId);
  await sendList();
}

// Deletes a chat for good, with the files that were attached in it and in no other. It is ended
// first, because Claude Code saves a chat as it ends.
async function remove(id: string): Promise<void> {
  await live.get(id)?.end();
  const attached = [...(await saved(id)).values()].flatMap((item) => (item.kind === 'user' ? item.files ?? [] : [])).filter((file) => file.startsWith(UPLOADS));
  if (fileOf(id)) await deleteSession(id, { dir: FOLDER });
  for (const page of viewers(id)) turn(page);
  markSeen(id, true);
  const { [id]: _, ...said } = memory.said ?? {};
  remember({ said });
  sendAll({ removed: id });
  await sendList();
  const others = attached.length ? fs.globSync(`${ENV.HOME}/.claude/projects/*/*.jsonl`).map((file) => fs.readFileSync(file, 'utf8')) : [];
  for (const file of attached) if (!others.some((text) => text.includes(path.dirname(file)))) fs.rmSync(path.dirname(file), { recursive: true, force: true });
}

// The chats people held with the agent, first the one in which something was said last. Claude Code
// keeps more, such as those of a program that uses it.
async function list(): Promise<{ id: string; title: string }[]> {
  const options = { dir: FOLDER, includeWorktrees: false };
  const consoles = new Set((await listSessions({ ...options, includeProgrammatic: false })).map((s) => s.sessionId));
  const chats = (await listSessions(options)).filter((s) => s.tag === MARK || s.tag === CALLED || consoles.has(s.sessionId))
    .map((s) => ({ id: s.sessionId, isCalled: s.tag === CALLED, title: s.customTitle ?? withoutFiles(s.firstPrompt ?? s.summary), at: memory.said?.[s.sessionId] ?? s.createdAt ?? s.lastModified }));
  // One in which something was said just now may not be saved yet.
  for (const chat of live.values()) {
    const first = [...chat.items.values()].find((item) => item.kind === 'user');
    if (first && !chats.some(({ id }) => id === chat.id)) chats.push({ id: chat.id, isCalled: false, title: first.text!, at: memory.said?.[chat.id] ?? chat.since });
  }
  // A chat in which only a task was done is found with the task.
  const runs = new Set(tasks().flatMap((task) => task.runs));
  return chats.sort((a, b) => b.at - a.at).map((chat) => ({
    ...chat, isRun: ((runs.has(chat.id) || chat.isCalled) && !memory.said?.[chat.id]) || undefined, title: chat.title.split('\n')[0].slice(0, 100) || 'New chat', state: live.get(chat.id)?.state, unseen: memory.unseen?.includes(chat.id),
  }));
}

// The chat with this identifier, or the last one.
const chosen = async (asked: string) => (/^[\da-f-]{36}$/.test(asked) ? asked : latest ?? (await list())[0]?.id);

// What a page begins with. It asks for this at once, while its connection is still being made, which
// takes several trips to the server and back. Over the connection it gets what has changed since.
async function beginning(asked: string): Promise<object> {
  const id = await chosen(asked);
  const chat = id ? await found(id) : undefined;
  const messages = [{ version: VERSION, offers: offers() }, { tasks: lasting() }, { chats: await list() }, chat ? { chat: asShown(chat), turn: 0 } : { none: true }];
  return { messages, known: chat && markOf(chat) };
}

// The mark of a chat in which the agent has answered a program.
const CALLED = 'trigger';

// ---------- tasks ----------

const lasting = () => tasks().map(({ text, ...task }) => task);

// Does a task: in the chat that it names, or in a new one, which has the name of the task.
function perform(task: Task): string | undefined {
  if (live.get(task.runs[0])?.isAtWork) return undefined;
  const isAsked = !!task.chat && !!fileOf(task.chat);
  const id = isAsked ? task.chat! : crypto.randomUUID();
  started(id, isAsked ? undefined : task.name).then((chat) => chat.order({ say: { id: crypto.randomUUID(), text: saying(task) } })).catch(failed);
  return id;
}

let sentTasks = '';
function sendTasks(): void {
  const text = JSON.stringify({ tasks: lasting() });
  if (text === sentTasks) return;
  sentTasks = text;
  for (const page of pages) sendText(page, text);
}

function changeTask(file: string, what: 'run' | 'pause' | 'resume' | 'remove'): void {
  const task = tasks().find((task) => task.file === file);
  if (what !== 'run') change(file, what);
  else if (task) {
    const chat = perform(task);
    if (!chat) throw new Error(`“${task.name}” is being done already.`);
    begun(task, chat);
  }
  sendTasks();
  refresh(100);
}

// Sends the list to every page if it has changed.
let sent = '';
async function sendList(): Promise<void> {
  const text = JSON.stringify({ chats: await list() });
  if (text === sent) return;
  sent = text;
  for (const page of pages) sendText(page, text);
}

// Looks at the list within the given time, and once more when nothing has happened for a while:
// Claude Code saves what it did a little later than it tells it. This is asked for only when a
// chat does something, so that an agent nobody uses sends nothing and can go to sleep.
let due = Infinity;
let timer: Timer | undefined;
let quiet: Timer | undefined;
function refresh(withinMs: number): void {
  clearTimeout(quiet);
  quiet = setTimeout(sendList, 3000);
  if (Date.now() + withinMs >= due) return;
  clearTimeout(timer);
  due = Date.now() + withinMs;
  timer = setTimeout(() => {
    due = Infinity;
    void sendList();
  }, withinMs);
}

// The chats that went on while the interface was restarted.
for (const id of fs.readdirSync(CHATS)) live.set(id, new Chat(id, true));

// ---------- HTTP and WebSocket ----------

// A file of the agent may be from a stranger, and its address holds the key to the agent. So nothing
// in it runs and nothing is loaded for it when a browser opens it at its address.
const APART = "sandbox; default-src 'none'; img-src data:; style-src 'unsafe-inline'";

async function fileResponse(name: string, asDownload: boolean): Promise<Response> {
  const file = Bun.file(whole(name));
  if (!(await file.exists())) return new Response('There is no such file.', { status: 404 });
  const headers: Record<string, string> = { 'Content-Type': file.type, 'Cache-Control': 'no-cache', 'Content-Security-Policy': APART, 'X-Content-Type-Options': 'nosniff' };
  if (asDownload) headers['Content-Disposition'] = `attachment; filename*=UTF-8''${encodeURIComponent(path.basename(name))}`;
  return new Response(file, { headers });
}

function folderEntries(name: string): object[] {
  const folder = whole(name);
  return fs.readdirSync(folder, { withFileTypes: true })
    .filter((entry) => !['.git', 'node_modules'].includes(entry.name))
    .map((entry) => ({ name: entry.name, isFolder: fs.statSync(path.join(folder, entry.name), { throwIfNoEntry: false })?.isDirectory() ?? false }))
    .sort((a, b) => Number(b.isFolder) - Number(a.isFolder) || a.name.localeCompare(b.name));
}

const server = Bun.serve<PageData>({
  port: PORT,
  maxRequestBodySize: 1024 ** 3,
  async fetch(req, server) {
    const { pathname, searchParams } = new URL(req.url);
    // Other containers on the machine can reach this port as well. Only the hub knows the secret,
    // and what asks from inside this container is the agent itself.
    const inside = /^(::1|(::ffff:)?127\..*)$/.test(server.requestIP(req)?.address ?? '');
    if (GRIMBOX_SECRET && !inside && req.headers.get('x-grimbox-secret') !== GRIMBOX_SECRET) return new Response('This interface is reached through the hub.', { status: 403 });
    // A page from elsewhere, open in a browser that the agent uses, must not command the agent.
    const origin = req.headers.get('origin');
    if (origin && origin !== `http://${req.headers.get('host')}`) return new Response('This page may not use the interface.', { status: 403 });

    const name = pathname.slice(1) || 'index.html';
    const part = PAGE.get(name);
    const font = /^files\/((inter|jetbrains-mono)-[\w-]+\.woff2)$/.exec(name);
    if (font) return new Response(Bun.file(path.join(import.meta.dir, 'node_modules/@fontsource-variable', font[2], name)), { headers: { 'Cache-Control': 'max-age=604800' } });
    if (part) return new Response(part, { headers: { 'Cache-Control': name === 'index.html' ? 'no-cache' : 'max-age=31536000, immutable' } });
    if (name === 'beginning') return Response.json(await beginning(searchParams.get('chat') ?? ''));
    if (name === 'chats' && server.upgrade(req, { data: {} })) return;
    // The hub asks this before it puts the agent to sleep, and to show how many chats hold something new.
    if (name === 'ping') return Response.json({ status: [...live.values()].some((chat) => chat.isAtWork) ? 'HealthyBusy' : 'Healthy', unread: memory.unseen?.length ?? 0, schedule: schedule() });
    // The hub passes on what a program asks (HA-21). The chat can be found with the search.
    if (name === 'trigger' && req.method === 'POST') {
      server.timeout(req, 0);
      return answerTrigger(req, memory.model, (chat, name) => void tagSession(chat, CALLED, { dir: FOLDER }).then(() => renameSession(chat, name, { dir: FOLDER })).then(() => refresh(0)).catch(failed));
    }
    // The hub has something to say in a chat, or asks whether it can.
    if (name === 'say' && req.method === 'POST') {
      const { chat, text } = await req.json() as { chat: string; text?: string };
      if (!/^[\da-f-]{36}$/.test(chat) || !(live.has(chat) || fileOf(chat)) || answering.has(chat)) return new Response('Nothing can be said in this chat.', { status: 404 });
      if (text) (await started(chat)).order({ say: { id: crypto.randomUUID(), text } });
      return new Response();
    }
    // From a page in which something went wrong.
    if (name === 'failed' && req.method === 'POST') {
      failed(`In the page: ${await req.text()}`);
      return new Response();
    }
    if (name === 'upload' && req.method === 'POST') {
      const file = path.join(UPLOADS, crypto.randomUUID().slice(0, 8), path.basename(searchParams.get('name') ?? '').replace(/["\n\r]/g, ' ') || 'file');
      await Bun.write(file, new Response(req.body));
      return Response.json({ file });
    }
    if (name === 'file') return fileResponse(searchParams.get('name') ?? '', searchParams.has('download'));
    if (name === 'folder') return Response.json(folderEntries(searchParams.get('name') ?? '.'));
    return new Response('Not found', { status: 404 });
  },
  error(e) {
    failed(e);
    return new Response(String(e), { status: 500 });
  },
  websocket: {
    // A connection on which nothing is said is kept open with pings, which proxies want to see.
    idleTimeout: 30,
    maxPayloadLength: 64 * 1024 * 1024,
    perMessageDeflate: true,
    async open(page) {
      pages.add(page);
      send(page, { version: VERSION, offers: offers() });
      send(page, { tasks: lasting() });
      send(page, { chats: await list() });
    },
    async message(page, text) {
      const order = JSON.parse(String(text));
      page.data.turn = order.turn ?? page.data.turn;
      const chat = live.get(page.data.chat ?? '');
      try {
        for (const id of [order.to, order.writing, order.fork, order.remove, order.rename]) if (id && !/^[\da-f-]{36}$/.test(id)) throw new Error('There is no such chat.');
        if (order.isHidden !== undefined) {
          page.data.isHidden = order.isHidden;
          if (!order.isHidden) markSeen(page.data.chat, true);
        }
        // The page wants to know whether the connection still stands.
        if (order.ping) send(page, { pong: true });
        if (order.open) {
          const id = await chosen(order.open);
          return id ? await open(page, id, order.known) : void send(page, { none: true });
        }
        if (order.blank) turn(page);
        // Somebody begins to write: the chat is started now, so that the answer comes sooner.
        if (order.writing) await started(order.writing);
        if (order.say) await say(page, { id: order.say.id, text: withFiles(order.say.text, order.say.files) }, order.to);
        if (order.stop) chat?.order({ stop: true });
        if (order.answer) (await started(order.to)).order({ answer: order.answer });
        if (order.fork) await fork(page, order.fork, order.at);
        if (order.remove) await remove(order.remove);
        if (order.rename) {
          await renameSession(order.rename, order.title, { dir: FOLDER });
          await sendList();
        }
        if (order.model !== undefined || order.effort !== undefined) {
          const { model = memory.model ?? '', effort = memory.effort ?? '' } = order;
          remember({ model: model || undefined, effort: effort || undefined });
          for (const chat of live.values()) chat.order({ model, effort });
          sendAll({ offers: offers() });
        }
        if (order.zone) useZone(order.zone);
        if (order.task) changeTask(order.task, order.what);
        if (order.zone || order.task) sendTasks();
      } catch (e) {
        failed(e);
        send(page, { failed: (e as Error).message });
      }
    },
    close(page) {
      pages.delete(page);
      live.get(page.data.chat ?? '')?.rest();
    },
  },
});
console.log(`The interface listens on port ${server.port}`);

watch((task) => {
  refresh(500);
  return perform(task);
}, failed);
// What Claude writes into the folder of the tasks is shown soon after.
setInterval(sendTasks, 3000);

// The interface is restarted: the chats go on without it. What was just said has to reach them first.
process.on('SIGHUP', async () => {
  for (const until = Date.now() + 10_000; Date.now() < until && [...live.values()].some((chat) => !chat.isHeard);) await Bun.sleep(50);
  process.exit();
});

// The agent goes to sleep: the pages are told, and Claude Code is given the time to end.
process.on('SIGTERM', async () => {
  for (const page of pages) page.close(ASLEEP);
  await Promise.all([...live.values()].map((chat) => chat.end()));
  await server.stop();
  process.exit();
});
