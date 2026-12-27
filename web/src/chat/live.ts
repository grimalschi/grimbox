// What is known of the chats of each box, and what people do in them. All boxes share one connection to the hub.
import { useSyncExternalStore } from 'react';
import { apply, type Change, type Item, type Items, type State } from '../../../src/chat-item.ts';

export type Row = { id: string; title: string; at: number; state?: State; unseen?: boolean; isRun?: boolean };
export type PageOf = { name: string; title: string; isFirst?: boolean };
// The page that is open. `times` counts how often it was loaded.
export type OpenPage = { name: string; state: 'starting' | 'open' | 'asleep' | 'failed'; address?: string; why?: string; times: number };
// One that is coming has been asked for, and what is in it is not known yet.
export type Chat = { id: string; items: Items; state: State; since: number; doing: string; tasks: string[]; isComing?: boolean };
export type Model = { value: string; displayName: string; description: string; supportedEffortLevels?: string[] };
type Command = { name: string; description: string; argumentHint?: string };
export type Attached = { name: string; file?: string };
type Draft = { text: string; files: Attached[] };
type Notice = { text: string; action?: string; act?: () => void };

export type Known = {
  // Whether it is known which chat to show first.
  isReady: boolean;
  list?: Row[];
  pages?: PageOf[];
  // The page that is open, and the one with which the box opens: the last one, or the first, until somebody turns to a chat.
  page?: OpenPage;
  home?: string;
  // The open one; without one, a new chat is about to begin.
  chat?: Chat;
  choices: { model: string; effort: string; models: Model[]; commands: Command[] };
  // What went wrong with the last thing that was done.
  notice?: Notice;
  // What is written in the chats and not sent, by their identifiers; '' is the new one.
  drafts: Record<string, Draft>;
};

const NOTHING: Draft = { text: '', files: [] };

function newId(): string {
  // crypto.randomUUID would do, but only a page that came over HTTPS has it.
  return '10000000-1000-4000-8000-100000000000'.replace(/[018]/g, (c) => (Number(c) ^ (crypto.getRandomValues(new Uint8Array(1))[0] & (15 >> (Number(c) / 4)))).toString(16));
}

// ---------- the connection ----------

// How long the hub may take to answer before the connection counts as lost.
const SILENCE_MS = 5000;
let socket: WebSocket | undefined;
let version: string | undefined;
let failures = 0;
let retry: ReturnType<typeof setTimeout>;
let silence: ReturnType<typeof setTimeout> | undefined;
const boxes = new Map<number, BoxChats>();

// What is wrong with the connection, for everybody who writes something.
let trouble: Notice | undefined;
const troubled = new Set<() => void>();
function tellTrouble(notice?: Notice): void {
  trouble = notice;
  for (const listener of troubled) listener();
}
export const useTrouble = () => useSyncExternalStore((listener) => { troubled.add(listener); return () => { troubled.delete(listener); }; }, () => trouble);

const isOpen = () => socket?.readyState === WebSocket.OPEN;
const pass = (message: object) => socket!.send(JSON.stringify(message));

function connect(): void {
  clearTimeout(retry);
  const own = socket = new WebSocket(new URL('/api/live', location.href).href.replace(/^http/, 'ws'));
  own.onopen = () => {
    failures = 0;
    tellTrouble();
    // Times are meant as they are where people are.
    pass({ zone: Intl.DateTimeFormat().resolvedOptions().timeZone });
    for (const chats of boxes.values()) chats.connected();
  };
  own.onmessage = ({ data }) => {
    clearTimeout(silence);
    const { box, ...message } = JSON.parse(data);
    if (message.version) compare(message.version); else boxes.get(box)?.hear(message);
  };
  own.onclose = () => { if (socket === own) closed(); };
}
const tryAgain = () => { failures = 0; connect(); };

function closed(): void {
  clearTimeout(silence);
  socket = undefined;
  if (++failures > 6) return tellTrouble({ text: 'The hub cannot be reached.', action: 'Try again', act: tryAgain });
  if (failures > 1) tellTrouble({ text: 'Connecting…' });
  retry = setTimeout(connect, failures * 500);
}

// There may be a newer version of the hub since this page was loaded.
function compare(current: string): void {
  if (version && version !== current) {
    if (![...boxes.values()].some((chats) => chats.hasUnsaid)) return location.reload();
    tellTrouble({ text: 'There is a newer version of this page.', action: 'Load it', act: () => location.reload() });
  }
  version = current;
}

// A connection can be dead without anybody being told, after a phone was asleep for example. So the
// hub is asked whether it is there whenever it matters.
function check(): void {
  if (!isOpen()) return;
  const own = socket;
  pass({ ping: true });
  clearTimeout(silence);
  silence = setTimeout(() => {
    if (socket !== own) return;
    closed();
    own!.close();
  }, SILENCE_MS);
}
addEventListener('online', check);
document.addEventListener('visibilitychange', () => {
  for (const chats of boxes.values()) chats.turned();
  if (!document.hidden) check();
});

// ---------- the chats of a box ----------

type Said = { say: { id: string; text: string; files: string[] }; to: string };
const asItem = ({ say: { id, text, files } }: Said): Item => ({ id, kind: 'user', text, files, waits: true });
const blankChat = (id: string): Chat => ({ id, items: new Map(), state: 'idle', since: 0, doing: '', tasks: [] });

export class BoxChats {
  readonly box: number;
  now: Known = { isReady: false, choices: { model: '', effort: '', models: [], commands: [] }, drafts: { '': NOTHING } };
  private readonly listeners = new Set<() => void>();
  // Whether a page shows this box, and whether that is in view.
  private isJoined = false;
  private isShown = false;
  // The chat to open; `undefined` once a new one is meant.
  private wanted: string | undefined = 'last';
  // Counts how often another chat was turned to. One that arrives late is not shown any more.
  private turn = 0;
  // The chat that begins when something is said while none is open.
  private next = newId();
  // What will be written in the fork that was asked for.
  private brought: Draft | undefined;
  // What people did while there was no connection, for when it is there.
  private undone: object[] = [];
  // What was said and has not reached Claude Code for all we know, by its identifier. It is said again
  // with each new connection.
  private readonly unheard = new Map<string, Said>();
  // What changes in the open chat is drawn once for each picture of the screen.
  private changes: (Change & { id: string })[] = [];

  constructor(box: number) {
    this.box = box;
  }

  readonly listen = (listener: () => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; };
  private become(news: Partial<Known>): void {
    this.now = { ...this.now, ...news };
    for (const listener of this.listeners) listener();
  }
  tell(text: string): void {
    this.become({ notice: { text, action: 'Close', act: () => this.become({ notice: undefined }) } });
  }

  get hasUnsaid(): boolean {
    return this.unheard.size > 0 || this.undone.length > 0 || Object.values(this.now.drafts).some(({ text, files }) => text || files.length);
  }

  private send(order: object): void {
    if (isOpen() && this.isJoined) return pass({ box: this.box, ...order });
    this.undone.push(order);
    if (!socket) tryAgain();
  }

  // A page shows this box from now on, or no more. Whoever comes back finds the same chat.
  join(): void {
    this.isJoined = true;
    if (isOpen()) this.connected(); else if (!socket) tryAgain();
  }
  leave(): void {
    this.isJoined = false;
    if (isOpen()) pass({ box: this.box, leave: true });
  }
  connected(): void {
    if (!this.isJoined) return;
    if (this.isHidden) this.turned();
    this.send(this.wanted ? { open: this.wanted, turn: this.turn } : { blank: true, turn: this.turn });
    if (this.now.page) this.send({ page: this.now.page.name });
    for (const order of [...this.unheard.values(), ...this.undone.splice(0)]) this.send(order);
  }

  // What comes while nobody looks counts as not seen.
  private get isHidden(): boolean {
    return document.hidden || !this.isShown;
  }
  show(isShown: boolean): void {
    this.isShown = isShown;
    this.turned();
  }
  turned(): void {
    if (isOpen() && this.isJoined) this.send({ isHidden: this.isHidden, isAway: document.hidden });
  }

  hear(message: any): void {
    if (message.choices) this.become({ choices: message.choices });
    if (message.chats) this.become({ list: message.chats });
    if (message.pages) this.become({ pages: message.pages, ...(!this.now.pages && !this.now.home && { home: message.pages.find((page: PageOf) => page.isFirst)?.name }) });
    // Each time it is opened anew, the page is loaded anew.
    if (message.page && message.page.name === this.now.page?.name) this.become({ page: { ...message.page, times: this.now.page!.times + Number(message.page.state === 'open') } });
    if (message.heard) this.unheard.delete(message.heard);
    if (message.none && !this.now.chat) this.blank();
    if (message.removed) {
      for (const [id, { to }] of this.unheard) if (to === message.removed) this.unheard.delete(id);
      if (message.removed === this.now.chat?.id) this.blank();
    }
    if (message.failed) this.tell(message.failed);
    if (message.chat && message.turn === this.turn) {
      const { items, ...chat } = message.chat;
      const all: Items = new Map(items.map((item: Item) => [item.id, item]));
      for (const said of this.unheard.values()) if (said.to === chat.id && !all.has(said.say.id)) all.set(said.say.id, asItem(said));
      this.changes = [];
      this.wanted = chat.id;
      if (this.brought) this.draft(this.brought, chat.id);
      this.brought = undefined;
      this.become({ isReady: true, chat: { ...chat, items: all } });
    }
    if (message.id && message.id === this.now.chat?.id) {
      if (!this.changes.length) requestAnimationFrame(() => this.draw());
      this.changes.push(message);
    }
  }

  private draw(): void {
    if (!this.now.chat) return;
    const chat = { ...this.now.chat, items: new Map(this.now.chat.items) };
    for (const { id, item, more, drop, ...rest } of this.changes.splice(0)) {
      apply(chat.items, { item, more, drop });
      Object.assign(chat, rest);
    }
    this.become({ chat });
  }

  // ---------- what people do ----------

  open(id: string): void {
    if (this.now.chat?.id === id) return;
    this.wanted = id;
    this.brought = undefined;
    // One can write in it already.
    this.become({ isReady: true, chat: { ...blankChat(id), isComing: true } });
    this.turnTo();
  }

  // A new chat. It begins when something is said in it.
  blank(written?: Draft): void {
    this.wanted = undefined;
    this.brought = undefined;
    this.next = newId();
    this.become({ isReady: true, chat: undefined });
    if (written) this.draft(written, '');
    this.turnTo();
  }

  // A page of the box, for which the box is woken.
  openPage(name: string): void {
    this.become({ page: { name, state: 'starting', times: this.now.page?.times ?? 0 }, home: name });
    if (isOpen() && this.isJoined) this.send({ page: name });
  }
  // Somebody has turned to the chats, with which the box opens from now on.
  leaveHome(): void {
    if (this.now.home) this.become({ home: undefined });
  }
  leavePage(): void {
    this.become({ page: undefined });
    if (isOpen() && this.isJoined) this.send({ page: null });
  }

  // Without a connection the hub is told once there is one.
  private turnTo(): void {
    this.turn++;
    if (isOpen() && this.isJoined) this.send(this.wanted ? { open: this.wanted, turn: this.turn } : { blank: true, turn: this.turn });
  }

  draft(written: Partial<Draft>, id = this.now.chat?.id ?? ''): void {
    const old = this.now.drafts[id] ?? NOTHING;
    // The first letter: Claude Code is started, so that the answer comes sooner.
    if (written.text && !old.text && isOpen()) this.send({ writing: id || this.next });
    this.become({ drafts: { ...this.now.drafts, [id]: { ...old, ...written } } });
  }

  say(text: string, files: string[] = [], to = this.now.chat?.id ?? this.next): void {
    const said: Said = { say: { id: newId(), text, files }, to };
    this.unheard.set(said.say.id, said);
    // The new chat is there from now on.
    this.wanted = to;
    const chat = this.now.chat ?? blankChat(to);
    this.become({ chat: { ...chat, items: new Map([...chat.items, [said.say.id, asItem(said)]]) } });
    if (isOpen()) {
      this.send({ ...said, turn: this.turn });
      check();
    } else if (!socket) tryAgain();
  }

  answer(id: string, given: { answers?: Record<string, string>; no?: string }): void {
    this.send({ answer: { id, ...given }, to: this.now.chat!.id });
    check();
  }
  stop(): void { this.send({ stop: true }); }
  rename(id: string, title: string): void { this.send({ rename: id, title }); }
  remove(id: string): void { this.send({ remove: id }); }
  choose(choice: { model?: string; effort?: string }): void { this.send(choice); }

  // A copy of a chat, up to a message of it or whole, and what is to be written in it.
  fork(id: string, at?: string, written?: Draft): void {
    this.brought = written;
    this.send({ fork: id, at, turn: ++this.turn });
  }

  // ---------- files ----------

  addressOf(name: string, how?: 'download' | 'run'): string {
    return `/api/files/${this.box}/file?name=${encodeURIComponent(name)}${how ? `&${how}` : ''}`;
  }

  async attach(list: Iterable<File>): Promise<void> {
    const id = this.now.chat?.id ?? '';
    const files = () => this.now.drafts[id]?.files ?? [];
    await Promise.all([...list].map(async (blob) => {
      const attached: Attached = { name: blob.name || 'file' };
      this.draft({ files: [...files(), attached] }, id);
      const reply = await fetch(`/api/files/${this.box}/upload?name=${encodeURIComponent(attached.name)}`, { method: 'POST', headers: { 'X-Upload': '1' }, body: blob }).catch(() => undefined);
      const file = reply?.ok ? (await reply.json()).file : undefined;
      this.draft({ files: files().flatMap((other) => (other !== attached ? [other] : file ? [{ ...attached, file }] : [])) }, id);
      if (!file) this.tell(`“${attached.name}” could not be attached.`);
    }));
  }
}

// The address of a chat; without one, of a new chat.
export const addressOf = (box: number, chat = 'new') => `/boxes/${box}/chats/${chat}`;

export const pageAddressOf = (box: number, page: string) => `/boxes/${box}/pages/${page}`;

export function chatsOf(box: number): BoxChats {
  if (!boxes.has(box)) boxes.set(box, new BoxChats(box));
  return boxes.get(box)!;
}

export const useChats = <T,>(chats: BoxChats, pick: (known: Known) => T): T => useSyncExternalStore(chats.listen, () => pick(chats.now));
