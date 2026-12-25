// The server of the interface: a list of chats, each of them the console of Claude Code.
// The page and this server talk over one WebSocket. What a console prints goes to the page as it
// is and what is typed in the page goes to the console; everything else is a short JSON message.
import fs from 'node:fs';
import path from 'node:path';
import { listSessions } from '@anthropic-ai/claude-agent-sdk';
import serialize from '@xterm/addon-serialize';
import unicode from '@xterm/addon-unicode11';
import headless from '@xterm/headless';
import type { ServerWebSocket } from 'bun';
import { clock, saying, schedule, useZone, watch } from './tasks';
import { answerTrigger, answering } from './triggers';

// The hub gives the port to listen on, and a secret that its requests carry.
const { PORT = '8080', GRIMBOX_SECRET, ...ENV } = process.env;
// The folder of the agent, in which Claude Code works and the interface lies.
const FOLDER = path.dirname(import.meta.dir);
// The page as it is at the start: a change of it takes effect with a restart, like every other change.
const PAGE = fs.readFileSync(path.join(import.meta.dir, 'index.html'), 'utf8');
// Another one after any change in this folder. By it an open page notices that it is outdated.
const VERSION = Bun.hash(fs.readdirSync(import.meta.dir, { recursive: true, withFileTypes: true })
  .filter((file) => file.isFile() && !file.parentPath.includes('node_modules'))
  .map((file) => fs.readFileSync(path.join(file.parentPath, file.name), 'latin1')).join()).toString(36);
// How long the console of a chat keeps running when nobody looks at it and nothing goes on in it.
const UNUSED_MS = 60_000;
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
process.on('uncaughtException', failed);
process.on('unhandledRejection', failed);

// ---------- chats ----------

// The hub hides a page while another one is open there in its place.
type PageData = { chat?: Chat; isHidden?: boolean };
type Page = ServerWebSocket<PageData>;
type State = 'idle' | 'working' | 'blocked' | 'done' | 'error';

const pages = new Set<Page>();
const send = (page: Page, message: object) => page.send(JSON.stringify(message));

// Whether Claude Code has saved a chat, which it does once something has been said in it.
const isSaved = (id: string) => fs.globSync(`${ENV.HOME}/.claude/projects/*/${id}.jsonl`).length > 0;

// The chats in which something happened that nobody has seen. The hub shows how many there are. They
// are kept in a file, for the agent may have slept by the time somebody looks.
const UNSEEN = `${ENV.HOME}/.config/unseen.json`;
const unseen = new Set<string>(fs.existsSync(UNSEEN) ? JSON.parse(fs.readFileSync(UNSEEN, 'utf8')) : []);
function markSeen(id: string, isSeen: boolean): void {
  if (unseen.has(id) !== isSeen) return;
  if (isSeen) unseen.delete(id); else unseen.add(id);
  try {
    fs.mkdirSync(path.dirname(UNSEEN), { recursive: true });
    fs.writeFileSync(UNSEEN, JSON.stringify([...unseen]));
  } catch (e) {
    failed(e);
  }
}

// The consoles run on their own, each under dtach, so that they go on while the interface is
// restarted. Each has three files here: the socket of dtach, the number of its process, and what
// the interface that is started next has to know about it.
const CONSOLES = `/tmp/consoles-${PORT}`;
fs.mkdirSync(CONSOLES, { recursive: true });
type Known = { id: string; state: State; startedAt: number; cols: number; rows: number; picture: string };

// A chat whose console is running. The others are only saved.
class Chat {
  id: string;
  state: State;
  // Nothing has been said in it yet.
  fresh: boolean;
  readonly startedAt: number;
  printedAt = Date.now();
  // The name of the console, by which it also reports a move to another chat.
  readonly key: string;
  // What shows the console here. It ends together with the console.
  readonly process: Bun.Subprocess;
  private readonly file: string;
  private readonly viewers = new Set<Page>();
  // What the console shows, kept here for a page that opens the chat later.
  private readonly screen: InstanceType<typeof headless.Terminal>;
  private readonly picture = new serialize.SerializeAddon();
  private unused: Timer | undefined;

  // Starts the console of a chat, or with `key` goes on with one that is running.
  constructor({ id, state, startedAt, cols, rows, picture }: Known, key?: string, said?: string) {
    this.id = id;
    this.state = state;
    this.startedAt = startedAt;
    this.fresh = !isSaved(id);
    this.key = key ?? crypto.randomUUID();
    this.file = `${CONSOLES}/${this.key}`;
    this.screen = new headless.Terminal({ cols, rows, scrollback: 5000, allowProposedApi: true });
    this.screen.loadAddon(this.picture);
    this.screen.loadAddon(new unicode.Unicode11Addon());
    this.screen.unicode.activeVersion = '11';
    // What Claude Code asks its terminal is answered here, whether or not a page is open.
    this.screen.onData((answer) => this.type(answer));
    // The Program Status Protocol: the program tells its terminal what it is doing.
    this.screen.parser.registerOscHandler(7501, (text) => {
      if (text === '?') this.type('\x1b]7501;?\x07');
      else this.report(Object.fromEntries(text.split(':').map((pair) => pair.split('='))));
      return true;
    });
    this.screen.write(picture);
    // One that is running is asked to draw its screen again, for what it printed meanwhile is lost.
    // No key is meant for dtach itself (-E, -z): all of them go to Claude Code.
    const how = key ? ['-a', this.file, '-E', '-z', '-r', 'ctrl_l'] : ['-A', this.file, '-E', '-z', '-r', 'winch', ...this.command(said)];
    this.process = Bun.spawn(['dtach', ...how], {
      cwd: FOLDER,
      env: { ...ENV, ...clock(), INTERFACE_PORT: PORT, CHAT_ID: id, TERM: 'xterm-256color', COLORTERM: 'truecolor' },
      terminal: { cols, rows, data: (_terminal, bytes) => this.print(bytes) },
      onExit: () => this.ended(),
    });
    running.add(this);
    if (!key) this.keep();
    this.rest();
  }

  private command(said?: string): string[] {
    const move = `curl -s --data-binary @- http://127.0.0.1:${PORT}/moved/${this.key}`;
    return ['sh', '-c', `echo $$ > ${this.file}.pid; exec claude "$@"`, 'claude',
      '--dangerously-skip-permissions', this.fresh ? '--session-id' : '--resume', this.id,
      '--settings', JSON.stringify({ hooks: { SessionStart: [{ hooks: [{ type: 'command', command: move }] }] } }), ...(said ? ['--', said] : [])];
  }

  // Writes down what the interface that is started next has to know. What was written before stays
  // until that is done.
  keep(): void {
    const { id, state, startedAt, screen: { cols, rows } } = this;
    try {
      fs.writeFileSync(`${this.file}.new`, JSON.stringify({ id, state, startedAt, cols, rows, picture: this.picture.serialize() } satisfies Known));
      fs.renameSync(`${this.file}.new`, `${this.file}.json`);
    } catch (e) {
      failed(e);
    }
  }

  private print(bytes: Uint8Array): void {
    this.printedAt = Date.now();
    this.screen.write(bytes, () => {
      for (const page of this.viewers) page.send(bytes);
    });
    refresh(2000);
  }

  // A report with an identifier is about one of the things the program does, not about the program.
  report({ state, id }: { state?: string; id?: string }): void {
    if (id) return;
    if (this.state === 'working' && state !== 'working' && [...this.viewers].every((page) => page.data.isHidden)) markSeen(this.id, false);
    this.state = state === 'clear' ? 'idle' : state as State;
    if (state === 'working') this.fresh = false;
    this.keep();
    this.rest();
    refresh(100);
  }

  // Ctrl+Z would put Claude Code into the background, from where nothing here could bring it back.
  // So it does what it does elsewhere: it takes back what was typed, for which the key is Ctrl+_.
  type(text: string): void {
    this.process.terminal?.write(text.replaceAll('\x1a', '\x1f'));
  }

  // The console has the size of the page used last; the other pages show it in that size.
  resize(cols: number, rows: number, by?: Page): void {
    if (cols === this.screen.cols && rows === this.screen.rows) return;
    this.screen.resize(cols, rows);
    this.process.terminal?.resize(cols, rows);
    for (const page of this.viewers) if (page !== by) send(page, { cols, rows });
  }

  // Shows the chat in a page: first the screen as it is, then what the console prints from there on.
  show(page: Page, cols: number, rows: number): void {
    page.data.chat?.hide(page);
    page.data.chat = this;
    latest = this.id;
    if (!page.data.isHidden) markSeen(this.id, true);
    this.resize(cols, rows);
    this.screen.write('', () => {
      if (page.data.chat !== this) return;
      this.viewers.add(page);
      this.rest();
      send(page, { shown: this.id, screen: this.picture.serialize() });
    });
  }

  // Whether another page than this one shows the chat.
  isShown(besides: Page): boolean {
    return [...this.viewers].some((page) => page !== besides);
  }

  hide(page: Page): void {
    page.data.chat = undefined;
    this.viewers.delete(page);
    this.rest();
  }

  // A command such as /clear goes on in another chat, in the same console.
  moved(id: string): void {
    if (id === this.id) return;
    if (latest === this.id) latest = id;
    this.id = id;
    this.fresh = !isSaved(id);
    this.keep();
    for (const page of this.viewers) send(page, { moved: id });
    refresh(100);
  }

  // Ends a console that nobody needs after a while. The chat goes on when it is opened again.
  private rest(): void {
    clearTimeout(this.unused);
    if (this.viewers.size || this.state === 'working' || this.state === 'blocked') return;
    this.unused = setTimeout(() => this.end(), UNUSED_MS);
  }

  // Tells Claude Code to end.
  end(): void {
    try {
      process.kill(Number(fs.readFileSync(`${this.file}.pid`, 'utf8')) || NaN);
    } catch {
      this.process.kill();
    }
  }

  private ended(): void {
    clearTimeout(this.unused);
    running.delete(this);
    for (const end of ['', '.pid', '.json', '.new']) fs.rmSync(this.file + end, { force: true });
    for (const page of pages) {
      if (page.data.chat !== this) continue;
      page.data.chat = undefined;
      send(page, { ended: true });
    }
    refresh(100);
  }
}

const running = new Set<Chat>();
const runningChat = (id?: string) => [...running].find((chat) => chat.id === id);
// The chat that was shown last.
let latest: string | undefined;

// The chats people held with the agent. Claude Code keeps more, such as those of a program that uses it.
const savedChats = () => listSessions({ dir: FOLDER, includeWorktrees: false, includeProgrammatic: false });

// The chats, the newest first: the saved ones, and new ones in which nothing has been said yet.
async function list(): Promise<string> {
  const chats = (await savedChats()).map((s) => ({ id: s.sessionId, title: s.summary, at: s.createdAt ?? s.lastModified }));
  for (const chat of running) if (!chats.some((c) => c.id === chat.id)) chats.push({ id: chat.id, title: 'New chat', at: chat.startedAt });
  chats.sort((a, b) => b.at - a.at);
  return JSON.stringify({ chats: chats.map(({ id, title }) => ({ id, title, state: runningChat(id)?.state, unseen: unseen.has(id) })) });
}

// Sends the list to every page if it has changed.
let sent = '';
async function sendList(): Promise<void> {
  const text = await list();
  if (text === sent) return;
  sent = text;
  for (const page of pages) page.send(text);
}

// Looks at the list within the given time, and once more when nothing has happened for a while:
// Claude Code saves what it did a little later than it shows it. This is asked for only when a
// console does something, so that an agent nobody uses sends nothing and can go to sleep.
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

// The consoles that went on while the interface was restarted.
for (const file of fs.globSync(`${CONSOLES}/*.json`)) new Chat(JSON.parse(fs.readFileSync(file, 'utf8')), path.basename(file, '.json'));

// A console at work prints something every second. One that has fallen silent reported the end of
// its work while nobody listened, which can happen during a restart.
setInterval(() => {
  for (const chat of running) if (chat.state === 'working' && Date.now() - chat.printedAt > 30_000) chat.report({ state: 'idle' });
}, 10_000);

// ---------- HTTP and WebSocket ----------

// The packages the page loads files from, by the beginning of their addresses.
const PACKAGES: Record<string, string> = { xterm: '@xterm', font: '@fontsource-variable' };

const server = Bun.serve<PageData>({
  port: PORT,
  async fetch(req, server) {
    const { pathname } = new URL(req.url);
    const [, first, ...rest] = pathname.split('/');
    // Other containers on the machine can reach this port as well. Only the hub knows the secret,
    // and what asks from inside this container is the agent itself.
    const inside = /^(::1|(::ffff:)?127\..*)$/.test(server.requestIP(req)?.address ?? '');
    if (GRIMBOX_SECRET && !inside && req.headers.get('x-grimbox-secret') !== GRIMBOX_SECRET) return new Response('This interface is reached through the hub.', { status: 403 });
    // A page from elsewhere, open in a browser that the agent uses, must not command the agent.
    const origin = req.headers.get('origin');
    if (origin && origin !== `http://${req.headers.get('host')}`) return new Response('This page may not use the interface.', { status: 403 });

    if (pathname === '/') return new Response(PAGE, { headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache' } });
    if (pathname === '/chats' && server.upgrade(req, { data: {} })) return;
    // The hub asks this before it puts the agent to sleep, and to show how many chats hold something new.
    if (pathname === '/ping') return Response.json({ status: [...running].some((chat) => chat.state === 'working') ? 'HealthyBusy' : 'Healthy', unread: unseen.size, schedule: schedule() });
    // The hub passes on what a program asks.
    if (pathname === '/trigger' && req.method === 'POST') {
      server.timeout(req, 0);
      return answerTrigger(req, undefined, () => {});
    }
    // The hub has something to say in a chat, or asks whether it can.
    if (pathname === '/say' && req.method === 'POST') {
      const { chat, text } = await req.json();
      if (!isSaved(chat) || answering.has(chat)) return new Response('Nothing can be said in this chat.', { status: 404 });
      if (text) say(chat, text);
      return new Response();
    }
    // From a hook in a console, and from a page in which something went wrong.
    if (req.method === 'POST' && first === 'moved') {
      [...running].find((chat) => chat.key === rest[0])?.moved((await req.json()).session_id);
      return new Response();
    }
    if (req.method === 'POST' && first === 'failed') {
      failed(`In the page: ${await req.text()}`);
      return new Response();
    }
    if (PACKAGES[first] && !rest.includes('..')) {
      const file = Bun.file(path.join(import.meta.dir, 'node_modules', PACKAGES[first], ...rest));
      if (await file.exists()) return new Response(file, { headers: { 'Cache-Control': 'max-age=86400' } });
    }
    return new Response('Not found', { status: 404 });
  },
  error(e) {
    failed(e);
    return new Response(String(e), { status: 500 });
  },
  websocket: {
    // A connection on which nothing is said is kept open with pings, which proxies want to see.
    idleTimeout: 30,
    async open(page) {
      pages.add(page);
      send(page, { version: VERSION });
      page.send(await list());
    },
    async message(page, text) {
      const { show, type, cols, rows, zone, hidden } = JSON.parse(String(text));
      if (zone) useZone(zone);
      else if (hidden !== undefined) {
        page.data.isHidden = hidden;
        if (hidden || !page.data.chat) return;
        markSeen(page.data.chat.id, true);
        refresh(100);
      } else if (show) {
        // The chat with this identifier, the last one, or a new one. One in which nothing has been
        // said yet is as good as a new one, unless somebody else is about to say something in it.
        const id = show === 'new' ? [...running].find((chat) => chat.fresh && !chat.isShown(page))?.id : show === 'last' ? latest ?? (await savedChats())[0]?.sessionId : show;
        // The page may have gone meanwhile.
        if (!pages.has(page)) return;
        (runningChat(id) ?? new Chat({ id: id ?? crypto.randomUUID(), state: 'idle', startedAt: Date.now(), cols, rows, picture: '' })).show(page, cols, rows);
        refresh(100);
      } else if (type) page.data.chat?.type(type);
      else page.data.chat?.resize(cols, rows, page);
    },
    close(page) {
      pages.delete(page);
      page.data.chat?.hide(page);
    },
  },
});
console.log(`The interface listens on port ${server.port}`);

// Says something in a chat, in place of a person.
function say(id: string, text: string): void {
  const open = runningChat(id);
  // Pasted, so that a new line does not send it.
  if (open) open.type(`\x1b[200~${text}\x1b[201~\r`);
  else new Chat({ id, state: 'working', startedAt: Date.now(), cols: 120, rows: 30, picture: '' }, undefined, text);
  refresh(500);
}

// A task is done in the chat that it names, or in a new one.
watch((task) => {
  if (runningChat(task.runs[0])?.state === 'working') return undefined;
  const id = task.chat && isSaved(task.chat) ? task.chat : crypto.randomUUID();
  say(id, saying(task));
  return id;
}, failed);

// The interface is restarted: the chats go on without it.
process.on('SIGHUP', () => {
  for (const chat of running) chat.keep();
  process.exit();
});

// The agent goes to sleep: the pages are told, and Claude Code is given the time to end.
process.on('SIGTERM', async () => {
  for (const page of pages) page.close(ASLEEP);
  for (const chat of running) chat.end();
  await Promise.all([...running].map((chat) => chat.process.exited));
  await server.stop();
  process.exit();
});
