// The chats of the boxes (section 12). Claude Code works in the container of its box; here is what people
// need besides: the list, what was said, who looks at it, and what is passed on to Claude and back. What
// Claude Code prints is read by another process, chat-reader.ts. How the web interface comes to it is in live.ts.
import { spawn, type ChildProcess } from 'node:child_process';
import crypto from 'node:crypto';
import path from 'node:path';
import type { Duplex } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { FOLDERS } from './places.ts';
import { startClaude, type Run } from './runs.ts';
import { boxRunners } from './boxes.ts';
import { isFile, listFolder, readText, removeAt } from './box-files.ts';
import { apply, type Change, type Item, type Items, type State } from './chat-item.ts';
import { beginningIn, nameIn, withFiles, withoutFiles } from './chat-messages.ts';
import type { FromReader, Order, ToReader } from './chat-reader.ts';
import { all, get, getBox, run, tx } from './db.ts';
import * as docker from './docker.ts';
import { entriesOf } from './entries.ts';
import { Lines } from './lines.ts';
import { lookAt } from './pages.ts';
import { isBehind } from './versions.ts';

// How long a chat keeps running when nobody looks at it and nothing goes on in it.
const UNUSED_MS = 60_000;
// How long what goes on in its background keeps it running, and the box awake, after Claude has ended its
// work. Some of it never ends, such as a server that was started for a trial.
const BACKGROUND_MS = 3_600_000;
// How long Claude Code may take to end by itself.
const END_MS = 6_000;

const IDENTIFIER = /^[\da-f]{8}(-[\da-f]{4}){3}-[\da-f]{12}$/;

// ---------- what reads Claude Code ----------

let reader: ChildProcess | undefined;
const answers = new Map<number, (items: Item[]) => void>();
let asks = 0;

// A line that waits for the reader is a line that a container has printed. This many characters may wait.
const WAITING_MAX = 128 * 1024 * 1024;

function toReader(message: ToReader): void {
  reader ??= startReader();
  reader.stdin!.write(`${JSON.stringify(message)}\n`);
}
const isLate = () => (reader?.stdin?.writableLength ?? 0) > WAITING_MAX;

function startReader(): ChildProcess {
  const here = path.dirname(fileURLToPath(import.meta.url));
  // It may read its own files and nothing else, and start nothing. Bun knows no such limits.
  const limits = process.versions.bun ? [] : ['--permission', `--allow-fs-read=${here}/`, `--allow-fs-read=${path.join(here, '..', 'package.json')}`];
  const child = spawn(process.execPath, [...limits, path.join(here, 'chat-reader.ts')], { env: {}, stdio: ['pipe', 'pipe', 'inherit'] });
  const lines = new Lines();
  child.stdout.setEncoding('utf8').on('data', (text: string) => { for (const line of lines.add(text)) hear(JSON.parse(line)); });
  child.stdin.on('error', () => {});
  // The chats that go on end with it. The next one starts another.
  child.on('exit', (code) => {
    if (reader !== child) return;
    reader = undefined;
    if (code) console.error(`What reads the chats has ended with ${code}.`);
    for (const settle of answers.values()) settle([]);
    answers.clear();
    for (const chats of boxes.values()) chats.lost();
  });
  return child;
}

function hear({ id = '', answer, items, ...rest }: FromReader): void {
  if (answer !== undefined) {
    answers.get(answer)?.(items ?? []);
    answers.delete(answer);
    return;
  }
  owners.get(id)?.hear(rest);
}
// The chats that go on, by their identifiers.
const owners = new Map<string, Live>();

// The items of a chat that is only saved.
function read(saved: string, upTo?: string): Promise<Item[]> {
  return new Promise((resolve) => {
    const ask = ++asks;
    answers.set(ask, resolve);
    toReader({ ask, saved, upTo });
  });
}

// ---------- what is kept of a chat ----------

// What was said in it is kept by Claude Code in the home of the box, and the rest here. `said_at` is when
// people said something last, and there is none where nobody has yet: in a chat for a task, and in one that was
// begun inside. A fork is no more than where it goes on from, until something is said in it.
type Row = {
  id: string; box_id: number; title: string; created_at: number; said_at: number | null; unseen: number;
  task: string | null; fork_of: string | null; fork_at: string | null;
};

const inFolder = (boxId: number, folder: string) => { try { return listFolder(boxId, folder); } catch { return []; } };
// Claude Code has a folder here for each one in which it works. A chat moves when Claude goes into another, such as a worktree.
const PROJECTS = `${FOLDERS.home}/.claude/projects`;
const foldersOf = (boxId: number) => inFolder(boxId, PROJECTS).filter(({ isFolder }) => isFolder).map(({ name }) => `${PROJECTS}/${name}`);
const fileOf = (boxId: number, chat: string) => foldersOf(boxId).map((folder) => `${folder}/${chat}.jsonl`).find((file) => isFile(boxId, file));
const savedOf = (boxId: number, chat: string) => readText(boxId, fileOf(boxId, chat) ?? '');
// Its notes of what goes on, and how much is read of a file to know what it is.
const NOTES = `${FOLDERS.home}/.claude/sessions`;
const START_MAX = 256 * 1024;
export const UPLOADS = `${FOLDERS.home}/uploads`;

export const titleOf = (text: string) => withoutFiles(text).split('\n')[0].trim().slice(0, 100) || 'New chat';
const rowOf = (id: string) => get<Row>('SELECT * FROM chats WHERE id = ?', id);
// Whether what is saved of it is needed: that of a deleted one is while a fork goes on from it.
const isNeeded = (id: string) => !!get('SELECT 1 FROM chats WHERE id = ? OR fork_of = ?', id, id);

// How many chats of each box hold something that nobody has seen.
export const unseenOf = (boxId: number) => get<{ n: number }>('SELECT COUNT(*) AS n FROM chats WHERE box_id = ? AND unseen = 1', boxId)!.n;

// ---------- a chat that goes on ----------

const STARTING = 'Starting the box';

type Shown = { id: string; items: Items; state: State; since: number; doing: string; tasks: string[] };

class Live implements Shown {
  readonly id: string;
  readonly box: BoxChats;
  items: Items = new Map();
  state: State = 'idle';
  since = 0;
  doing = '';
  tasks: string[] = [];
  // It was told to end.
  ending = false;
  // Something was said in it, and Claude has not ended its work on that. Whoever waits for the end.
  isAwaited = false;
  // Somebody gives it another name with a command of Claude Code, which had saved this much of it before.
  isNamedAfter: number | undefined;
  private readonly waiting: (() => void)[] = [];
  readonly ended: Promise<void>;
  // Resolves once everything that was saved is known.
  readonly known: Promise<void>;
  private isKnown!: () => void;
  private isOver!: () => void;
  private run: Run | undefined;
  // What Claude Code is told before it listens.
  private early: string[] = [];
  private unused: NodeJS.Timeout | undefined;
  private idleSince = Date.now();

  constructor(box: BoxChats, id: string, isForTask = false) {
    this.box = box;
    this.id = id;
    this.known = new Promise((resolve) => { this.isKnown = resolve; });
    this.ended = new Promise((resolve) => { this.isOver = resolve; });
    owners.set(id, this);
    const { fork_of, fork_at } = rowOf(id) ?? {};
    const own = savedOf(box.id, id);
    const from = own === undefined && fork_of ? fork_of : undefined;
    toReader({ id, begin: { saved: own ?? (from ? savedOf(box.id, from) : undefined) ?? '', upTo: (from && fork_at) ?? undefined } });
    const session = own !== undefined ? [`--resume=${id}`]
      : from ? [`--resume=${from}`, '--fork-session', ...(fork_at ? [`--resume-session-at=${fork_at}`] : []), `--session-id=${id}`] : [`--session-id=${id}`];
    // While a task is done nobody is there who could be asked.
    if (isForTask) session.push('--permission-prompts=none');
    this.start(session).catch((e: any) => this.over(`Claude Code could not be started: ${e.message}`));
    this.rest();
  }

  private async start(session: string[]): Promise<void> {
    const { model, effort } = getBox(this.box.id)!;
    const run = await startClaude(this.box.id, [
      '--output-format', 'stream-json', '--verbose', '--input-format', 'stream-json', '--include-partial-messages', '--replay-user-messages',
      '--thinking=adaptive', '--thinking-display=summarized', '--permission-prompt-tool=stdio',
      ...(model ? [`--model=${model}`] : []), ...(effort ? [`--effort=${effort}`] : []), ...session,
    ], ['CLAUDE_CODE_ENTRYPOINT=sdk-ts', `CHAT_ID=${this.id}`]);
    this.run = run;
    if (this.doing === STARTING) this.change({ state: this.state, since: this.since, doing: '' });
    this.listen(run.stream);
    for (const line of this.early.splice(0)) run.stream.write(line);
    void run.gone.then(() => this.over(this.ending ? '' : 'Claude Code has ended.'));
    if (this.ending) this.finish();
  }

  private listen(stream: Duplex): void {
    const pass = (what: 'out' | 'err') => (text: string) => {
      toReader({ id: this.id, [what]: text });
      if (!isLate()) return;
      stream.pause();
      reader?.stdin?.once('drain', () => stream.resume());
    };
    docker.demux(stream, pass('out'), pass('err'));
  }

  // It is over, for the reason that is given or because somebody ended it.
  over(why: string): void {
    if (!owners.delete(this.id)) return;
    clearTimeout(this.unused);
    if (reader) toReader({ id: this.id, over: '' });
    if (why) this.change({ item: { id: crypto.randomUUID(), kind: 'note', bad: true, text: why } });
    this.change({ state: 'idle', since: this.since, doing: '', tasks: [] });
    this.isKnown();
    this.isOver();
    this.box.ended(this);
  }

  hear({ tell, line, choices }: FromReader): void {
    if (line) {
      const text = `${JSON.stringify(line)}\n`;
      if (this.run) this.run.stream.write(text); else this.early.push(text);
    }
    if (choices) this.box.canChoose(choices);
    if (!tell) return;
    const { items, ...change } = tell;
    if (items) {
      // The first that it tells: all that was saved.
      for (const item of items) this.items.set(item.id, this.box.named(item) as Item);
      Object.assign(this, change);
      return this.isKnown();
    }
    this.change(change);
  }

  private change(change: Change): void {
    if (change.item) change = { ...change, item: this.box.named(change.item) };
    if (change.state === 'working' && !this.run && boxRunners.state(this.box.id) !== 'running') change = { ...change, doing: STARTING };
    apply(this.items, change);
    this.box.changed(this, change);
    if (!change.state) return;
    const before = this.state;
    Object.assign(this, { state: change.state, since: change.since ?? this.since, doing: change.doing ?? '', tasks: change.tasks ?? this.tasks });
    // The box sleeps when nothing has gone on in it for the idle time.
    boxRunners.of(this.box.id).touch();
    if (change.state === 'idle' && before !== 'idle') this.idleSince = Date.now();
    if (change.state !== 'working' && before === 'working') {
      this.isAwaited = false;
      if (this.isNamedAfter !== undefined) this.box.takeName(this.id, this.isNamedAfter);
      this.isNamedAfter = undefined;
      for (const settle of this.waiting.splice(0)) settle();
      this.box.stopped(this, change.state);
    }
    this.rest();
  }

  order(order: Order): void {
    if (order.say) this.isAwaited = true;
    toReader({ id: this.id, order });
  }

  // Settles once Claude has ended its work, or asks something.
  async settled(): Promise<void> {
    if (this.isAwaited) await new Promise<void>((resolve) => { this.waiting.push(resolve); });
  }

  // Whether it keeps the box awake.
  get isAtWork(): boolean {
    return this.state === 'working' || (this.tasks.length > 0 && Date.now() - this.idleSince < BACKGROUND_MS);
  }

  // Ends a chat that nobody needs after a while. It goes on when something is said in it again.
  rest(): void {
    clearTimeout(this.unused);
    if (this.state !== 'idle' || this.box.isWatched(this.id)) return;
    this.unused = setTimeout(() => void this.end(), this.isAtWork ? BACKGROUND_MS : UNUSED_MS);
    this.unused.unref();
  }

  // Claude Code ends when nothing more can be said to it, and is ended when it does not.
  private finish(): void {
    this.run?.stream.end();
    setTimeout(() => this.run?.end(), END_MS / 2).unref();
  }

  // `why` is told if it was at work.
  async end(why = ''): Promise<void> {
    if (!this.ending) {
      this.ending = true;
      if (why && this.state === 'working') this.change({ item: { id: crypto.randomUUID(), kind: 'note', text: why } });
      if (this.run) this.finish();
    }
    const late = setTimeout(() => this.over(''), END_MS + 4000);
    await this.ended;
    clearTimeout(late);
  }
}

// ---------- the chats of a box ----------

// Somebody who looks at the chats of a box, and how they are told something. `chat` is the one that is open. `turn` is
// a number that comes each time another chat is turned to: by it is known whether a chat is still asked for when it
// arrives. It is hidden while another tab of the browser is in front of it, or something else of the hub in its place.
// `leavePage` is there while a page of the box is open in place of its chats, and `isAway` says that the tab is not in front.
export type Viewer = { tell: (message: object) => void; chat?: string; turn?: number; isHidden?: boolean; isAway?: boolean; leavePage?: () => void };

// What stands in a chat in which nobody needs to look: a task found nothing to tell.
export const NOTHING = 'Nothing to report.';
const UNPUBLISHED = 'box.yaml or a program was changed, and that does not hold before you run hub publish. If it is to wait, say so.';

export class BoxChats {
  readonly id: number;
  private readonly viewers = new Set<Viewer>();
  private readonly live = new Map<string, Live>();
  // The chat that was shown last.
  private latest: string | undefined;
  private sent = '';
  private due = Infinity;
  private timer: NodeJS.Timeout | undefined;
  private quiet: NodeJS.Timeout | undefined;
  // What Claude Code has saved and the hub has looked at.
  private readonly seen = new Set<string>();

  constructor(id: number) {
    this.id = id;
    boxRunners.of(id).chats = this;
  }

  // ---------- what the hub asks ----------

  get isAtWork(): boolean {
    return [...this.live.values()].some((chat) => chat.isAtWork);
  }

  // The box is stopped: Claude Code is given the time to end.
  async sleep(): Promise<void> {
    await Promise.all([...this.live.values()].map((chat) => chat.end('The box was stopped. Say something to go on.')));
  }

  // The process that read them has ended.
  lost(): void {
    for (const chat of this.live.values()) chat.over('The hub could not go on reading this chat. Say something to go on.');
  }

  has(chat: string): boolean {
    return get('SELECT 1 FROM chats WHERE id = ? AND box_id = ?', chat, this.id) !== undefined;
  }

  // Says something in a chat in place of a person: what the hub has to tell, or what a task is.
  async tell(chat: string, text: string): Promise<void> {
    (await this.started(chat)).order({ say: { id: crypto.randomUUID(), text } });
  }

  // Begins a chat for a task, and says in it what is to be done. With the name of the task it is found with that.
  async begin(title: string, text: string, task?: string): Promise<string> {
    const id = crypto.randomUUID();
    this.add(id, title, task);
    (await this.started(id, true)).order({ say: { id: crypto.randomUUID(), text } });
    this.refresh(100);
    return id;
  }

  private add(id: string, title: string, task?: string): void {
    run('INSERT INTO chats (id, box_id, title, created_at, task) VALUES (?, ?, ?, ?, ?) ON CONFLICT (id) DO NOTHING', id, this.id, title, Date.now(), task ?? null);
  }

  // Removes one in which a task was done, unless people have said something in it.
  async forget(chat: string): Promise<void> {
    if (rowOf(chat)?.said_at === null) await this.remove(chat);
  }

  // Whether Claude works in a chat, and when it has ended that.
  isBusy(chat: string): boolean {
    return !!this.live.get(chat)?.isAwaited;
  }
  async settled(chat: string): Promise<void> {
    await this.live.get(chat)?.settled();
  }

  // ---------- what a chat tells ----------

  // Of the names in what Claude says, those of files that are there can be opened.
  named(item: Change['item'] & object): Change['item'] {
    return item.kind === 'text' && item.files ? { ...item, files: item.files.filter((name) => isFile(this.id, name)) } : item;
  }

  isWatched(chat: string): boolean {
    return this.viewersOf(chat).length > 0;
  }

  canChoose(choices: object): void {
    run('UPDATE boxes SET choices = ? WHERE id = ?', JSON.stringify(choices), this.id);
    this.tellAll({ choices: this.choices() });
  }

  changed(chat: Live, change: Change): void {
    for (const viewer of this.viewersOf(chat.id)) viewer.tell({ id: chat.id, ...change });
    // Whoever sent these words knows by this that they have arrived.
    if (change.item?.kind === 'user') this.tellAll({ heard: change.item.id });
    if (!change.more) this.refresh(change.state ? 100 : 2000);
  }

  // Claude has ended its work, or asks something.
  stopped(chat: Live, state: State): void {
    // What was changed while it worked and is not published would be forgotten (OF-5).
    if (state === 'idle' && !chat.ending && isBehind(this.id, chat.since)) return chat.order({ say: { id: crypto.randomUUID(), text: `<grimbox>\n${UNPUBLISHED}\n</grimbox>` } });
    const isTold = [...chat.items.values()].findLast((item) => item.kind === 'text')?.text?.trim() !== NOTHING;
    if ((isTold || state === 'asking') && this.viewersOf(chat.id).every((viewer) => viewer.isHidden)) this.markSeen(chat.id, false);
  }

  ended(chat: Live): void {
    if (this.live.get(chat.id) === chat) this.live.delete(chat.id);
    for (const viewer of this.viewersOf(chat.id)) viewer.tell({ id: chat.id, state: 'idle' });
    this.refresh(100);
  }

  // ---------- whoever looks at them ----------

  private viewersOf(chat: string): Viewer[] {
    return [...this.viewers].filter((viewer) => viewer.chat === chat);
  }

  private tellAll(message: object): void {
    for (const viewer of this.viewers) viewer.tell(message);
  }

  private choices(): object {
    const { model, effort, choices } = getBox(this.id)!;
    return { model, effort, models: [], commands: [], ...choices };
  }

  // Whether something in a chat has not been seen. The hub shows the number of these chats.
  private markSeen(id: string | undefined, isSeen: boolean): void {
    if (id && run('UPDATE chats SET unseen = ? WHERE id = ? AND unseen = ?', Number(!isSeen), id, Number(isSeen)).changes) this.refresh(0);
  }

  // The chat with this identifier, going on. One that is about to end is started anew.
  private async started(id: string, isForTask = false): Promise<Live> {
    const old = this.live.get(id);
    if (old?.ending) await old.ended;
    let chat = this.live.get(id);
    if (!chat) {
      chat = new Live(this, id, isForTask);
      this.live.set(id, chat);
    }
    await chat.known;
    return chat;
  }

  // A chat as it is now, going on or only saved.
  private async found(id: string): Promise<Shown> {
    const chat = this.live.get(id);
    if (chat) {
      await chat.known;
      return chat;
    }
    const { fork_of, fork_at } = rowOf(id) ?? {};
    const own = savedOf(this.id, id);
    const saved = own ?? (fork_of ? savedOf(this.id, fork_of) : undefined);
    const items = saved === undefined ? [] : await read(saved, own === undefined ? fork_at ?? undefined : undefined);
    return { id, items: new Map(items.map((item) => [item.id, this.named(item) as Item])), state: 'idle', since: 0, doing: '', tasks: [] };
  }

  // Turns to a chat, or to none.
  private turn(viewer: Viewer, id?: string): void {
    const left = this.live.get(viewer.chat ?? '');
    viewer.chat = id;
    left?.rest();
    if (!id) return;
    this.live.get(id)?.rest();
    this.latest = id;
    if (!viewer.isHidden) this.markSeen(id, true);
  }

  private async open(viewer: Viewer, id: string): Promise<void> {
    this.turn(viewer, id);
    const chat = await this.found(id);
    if (viewer.chat === id) show(viewer, chat);
  }

  private async say(viewer: Viewer, { id: said, text, files }: { id: string; text: string; files?: string[] }, id: string): Promise<void> {
    this.add(id, titleOf(text));
    const chat = await this.started(id);
    // Whoever lost the connection says everything again of which is not known that it was heard.
    if (chat.items.has(said)) return viewer.tell({ heard: said });
    if (viewer.chat !== id) {
      this.turn(viewer, id);
      show(viewer, chat);
    }
    if (/^\s*\/rename(?:\s|$)/.test(text)) chat.isNamedAfter ??= savedOf(this.id, id)?.length ?? 0;
    chat.order({ say: { id: said, text: withFiles(text, files ?? []) } });
    run('UPDATE chats SET said_at = ? WHERE id = ?', Date.now(), id);
  }

  // A copy of a chat up to a message, which goes on in another direction.
  private async fork(viewer: Viewer, id: string, at?: string): Promise<void> {
    const from = rowOf(id);
    if (!from) throw new Error('There is no such chat.');
    const own = crypto.randomUUID();
    // Of a fork in which nothing was said yet the chat is what it goes on from.
    const isSaved = !!fileOf(this.id, id);
    run('INSERT INTO chats (id, box_id, title, created_at, said_at, fork_of, fork_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
      own, this.id, `${from.title.replace(/( \(fork\))+$/, '')} (fork)`, Date.now(), Date.now(), isSaved ? id : from.fork_of, at ?? (isSaved ? null : from.fork_at));
    await this.open(viewer, own);
    this.sendList();
  }

  // Deletes a chat for good, with the files that were attached in it and in no other. It is ended first,
  // because Claude Code saves a chat as it ends.
  async remove(id: string): Promise<void> {
    await this.live.get(id)?.end();
    // A fork that begins with it needs what was said until then. It is said in it as well by now, or not yet.
    const forks = all<Row>('SELECT * FROM chats WHERE fork_of = ?', id).filter((fork) => !fileOf(this.id, fork.id));
    const source = rowOf(id)?.fork_of;
    const attached = [...(await this.found(id)).items.values()].flatMap((item) => (item.kind === 'user' ? item.files ?? [] : [])).filter((file) => file.startsWith(`${UPLOADS}/`));
    tx(() => {
      run('DELETE FROM chats WHERE id = ?', id);
      // Nobody can go on from it any more once it is gone, and until then it is not in the list.
      if (!forks.length) run('UPDATE chats SET fork_of = NULL, fork_at = NULL WHERE fork_of = ?', id);
      // What is saved goes too, also of a deleted one that was only kept for this one.
      const gone = [id, source].filter((its) => its && !isNeeded(its));
      for (const folder of foldersOf(this.id)) for (const its of gone) for (const file of [its, `${its}.jsonl`]) removeAt(this.id, `${folder}/${file}`);
    });
    for (const viewer of this.viewersOf(id)) this.turn(viewer);
    this.tellAll({ removed: id });
    this.sendList();
    if (!attached.length || forks.length) return;
    const others = all<{ id: string }>('SELECT id FROM chats WHERE box_id = ?', this.id).map((other) => savedOf(this.id, other.id) ?? '');
    for (const file of attached) if (!others.some((text) => text.includes(path.posix.dirname(file)))) removeAt(this.id, path.posix.dirname(file));
  }

  // ---------- the list ----------

  // Claude Code keeps every talk in the box, also one that Claude has begun with a command, or somebody at the terminal. Once it
  // has ended it is a chat like the others (CH-16).
  private takeOver(): void {
    // It keeps a note of each that goes on. In a box that sleeps none does.
    const notes = boxRunners.of(this.id).container ? inFolder(this.id, NOTES).map(({ name }) => readText(this.id, `${NOTES}/${name}`, START_MAX)).join() : '';
    for (const folder of foldersOf(this.id)) for (const { name } of inFolder(this.id, folder)) {
      const id = name.replace(/\.jsonl$/, '');
      if (id === name || !IDENTIFIER.test(id) || this.seen.has(id) || notes.includes(id)) continue;
      this.seen.add(id);
      const its = isNeeded(id) ? undefined : beginningIn(readText(this.id, `${folder}/${name}`, START_MAX, true) ?? '');
      // It can have been given a name later than at its beginning.
      if (its) run('INSERT INTO chats (id, box_id, title, created_at) VALUES (?, ?, ?, ?)', id, this.id, titleOf(nameIn(readText(this.id, `${folder}/${name}`, START_MAX) ?? '') ?? its.name), its.at);
    }
  }

  // Claude Code keeps the name that a chat was given with its command /rename where it saves the chat. One that was there
  // before does not count: people may have given it another one here since.
  takeName(id: string, after: number): void {
    const name = nameIn((savedOf(this.id, id) ?? '').slice(after));
    if (name) run('UPDATE chats SET title = ? WHERE id = ?', titleOf(name), id);
    this.sendList();
  }

  // First the one in which something was said last.
  list(): object[] {
    return all<Row>('SELECT * FROM chats WHERE box_id = ? ORDER BY COALESCE(said_at, created_at) DESC', this.id).map((row) => ({
      id: row.id, title: row.title, at: row.said_at ?? row.created_at, unseen: !!row.unseen, state: this.live.get(row.id)?.state,
      // A chat in which only a task was done is found with the task.
      isRun: (row.said_at === null && row.task !== null) || undefined,
    }));
  }

  // The same with the pages of the box, which stand beside its chats.
  private lists(): object {
    this.takeOver();
    return { pages: entriesOf(this.id, 'pages').flatMap(({ name, says }) => (says ? [{ name, title: says.title, isFirst: says.isFirst || undefined }] : [])), chats: this.list() };
  }

  // Tells everybody what there is if that has changed.
  sendList(): void {
    const text = JSON.stringify(this.lists());
    if (text === this.sent) return;
    this.sent = text;
    this.tellAll(this.lists());
  }

  // Looks at the list within the given time, and once more when nothing has happened for a while.
  refresh(withinMs: number): void {
    clearTimeout(this.quiet);
    this.quiet = setTimeout(() => this.sendList(), 3000);
    this.quiet.unref();
    if (Date.now() + withinMs >= this.due) return;
    clearTimeout(this.timer);
    this.due = Date.now() + withinMs;
    this.timer = setTimeout(() => { this.due = Infinity; this.sendList(); }, withinMs);
    this.timer.unref();
  }

  // The chat with this identifier, or the last one.
  private chosen(asked: string): string | undefined {
    if (IDENTIFIER.test(asked)) return asked;
    if (this.latest && this.has(this.latest)) return this.latest;
    return (this.list()[0] as { id: string } | undefined)?.id;
  }

  // ---------- what they ask for ----------

  // Lets somebody look at them until `leave`.
  join(viewer: Viewer): void {
    this.viewers.add(viewer);
    viewer.tell({ choices: this.choices(), ...this.lists() });
  }
  leave(viewer: Viewer): void {
    viewer.leavePage?.();
    this.viewers.delete(viewer);
    this.live.get(viewer.chat ?? '')?.rest();
  }

  async obey(viewer: Viewer, order: any): Promise<void> {
    viewer.turn = order.turn ?? viewer.turn;
    for (const id of [order.to, order.writing, order.fork, order.remove, order.rename]) if (id && !IDENTIFIER.test(id)) throw new Error('There is no such chat.');
    // A chat of another box is none of this one.
    for (const id of [order.to, order.open, order.writing, order.fork, order.remove, order.rename]) if (id && ![undefined, this.id].includes(rowOf(id)?.box_id)) throw new Error('There is no such chat.');
    if (order.isHidden !== undefined) {
      Object.assign(viewer, { isHidden: order.isHidden, isAway: order.isAway });
      if (!order.isHidden) this.markSeen(viewer.chat, true);
    }
    if (order.open) {
      const id = this.chosen(order.open);
      return id ? await this.open(viewer, id) : viewer.tell({ none: true });
    }
    if (order.blank) this.turn(viewer);
    // A page is opened, or with nothing the one that was open is left.
    if (order.page !== undefined) {
      viewer.leavePage?.();
      const name = String(order.page);
      viewer.leavePage = order.page === null ? undefined : lookAt(this.id, name, { tell: (how) => viewer.tell({ page: { name, ...how } }), isAway: () => !!viewer.isAway });
    }
    // Somebody begins to write: the chat is started now, so that the answer comes sooner.
    if (order.writing) void this.started(order.writing).catch(() => {});
    if (order.say) await this.say(viewer, order.say, order.to);
    if (order.stop) this.live.get(viewer.chat ?? '')?.order({ stop: true });
    if (order.answer) (await this.started(order.to)).order({ answer: order.answer });
    if (order.fork) await this.fork(viewer, order.fork, order.at);
    if (order.remove) await this.remove(order.remove);
    if (order.rename) {
      run('UPDATE chats SET title = ? WHERE id = ?', titleOf(String(order.title ?? '')), order.rename);
      this.sendList();
    }
    if (order.model !== undefined || order.effort !== undefined) {
      const { model, effort } = getBox(this.id)!;
      const chosen = { model: String(order.model ?? model), effort: String(order.effort ?? effort) };
      run('UPDATE boxes SET model = ?, effort = ? WHERE id = ?', chosen.model, chosen.effort, this.id);
      for (const chat of this.live.values()) chat.order(chosen);
      this.tellAll({ choices: this.choices() });
    }
  }
}

const show = (viewer: Viewer, { id, items, state, since, doing, tasks }: Shown) => viewer.tell({ chat: { id, items: [...items.values()], state, since, doing, tasks }, turn: viewer.turn });

// ---------- all boxes ----------

const boxes = new Map<number, BoxChats>();
export function chatsOf(boxId: number): BoxChats {
  if (!boxes.has(boxId)) boxes.set(boxId, new BoxChats(boxId));
  return boxes.get(boxId)!;
}

// A hub that stops ends every chat with its box. The reader goes last.
export function stopReading(): void {
  const old = reader;
  reader = undefined;
  old?.stdin?.end();
  for (const chats of boxes.values()) chats.lost();
}

// Whether something can be said to Claude in this chat.
export const canTell = (boxId: number, chat: string) => IDENTIFIER.test(chat) && chatsOf(boxId).has(chat);
