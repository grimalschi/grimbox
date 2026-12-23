// What the page knows, and its connection to the server.
import { useSyncExternalStore } from 'react';
import { apply, type Change, type Item, type Items, type State } from '../item';
import type { Step } from '../sign-in';
import type { Task } from '../tasks';

export type Row = { id: string; title: string; at: number; state?: State; unseen?: boolean; isRun?: boolean };
export type Planned = Omit<Task, 'text'>;
export type Chat = { id: string; items: Items; state: State; since: number; doing: string; tasks: string[] };
export type Model = { value: string; displayName: string; description: string; supportedEffortLevels?: string[] };
export type Command = { name: string; description: string; argumentHint?: string };
export type Attached = { name: string; file?: string };
export type Draft = { text: string; files: Attached[] };

const known = {
  // Whether it is known which chat to show first.
  isReady: false,
  chats: undefined as Row[] | undefined,
  // The open one; without one, a new chat is about to begin.
  chat: undefined as Chat | undefined,
  offers: { model: '', effort: '', models: [] as Model[], commands: [] as Command[] },
  signIn: undefined as Step | undefined,
  tasks: [] as Planned[],
  // The tasks are shown in place of a chat.
  isTasks: false,
  // What stands above the place to write: what is wrong with the connection for example.
  notice: undefined as { text: string; action?: string; act?: () => void } | undefined,
  // What is written in the chats and not sent, by their identifiers; '' is the new one.
  drafts: { '': { text: '', files: [] } } as Record<string, Draft>,
};
export type Known = typeof known;

let now: Known = known;
const listeners = new Set<() => void>();
function become(news: Partial<Known>): void {
  now = { ...now, ...news };
  for (const listener of listeners) listener();
}
const listen = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };
export const useKnown = <T,>(pick: (known: Known) => T): T => useSyncExternalStore(listen, () => pick(now));

// ---------- the connection ----------

// The code with which the server says that the agent goes to sleep.
const ASLEEP = 4000;
// How long the server may take to answer before the connection counts as lost.
const SILENCE_MS = 5000;
let socket: WebSocket | undefined;
let version: string | undefined;
let failures = 0;
let retry: ReturnType<typeof setTimeout>;
let silence: ReturnType<typeof setTimeout> | undefined;
// What people did while there was no connection, for when it is there.
let undone: object[] = [];
// What was said and has not reached Claude Code for all we know, by its identifier. It is said again
// with each new connection.
const unheard = new Map<string, { say: { id: string; text: string; files: string[] }; to: string }>();
// The chat to open; `undefined` once a new one is meant.
let wanted: string | undefined = location.hash.slice(1) || 'last';
// Counts how often the page has turned to another chat. One that arrives late is not shown any more.
let turn = 0;
// The chat that begins when something is said while none is open.
let next = newId();
// What will be written in the fork that was asked for.
let brought: Draft | undefined;

function newId(): string {
  // crypto.randomUUID would do, but only a page that came over HTTPS has it.
  return '10000000-1000-4000-8000-100000000000'.replace(/[018]/g, (c) => (Number(c) ^ (crypto.getRandomValues(new Uint8Array(1))[0] & (15 >> (Number(c) / 4)))).toString(16));
}

function send(order: object): void {
  if (socket?.readyState === WebSocket.OPEN) return socket.send(JSON.stringify(order));
  undone.push(order);
  if (!socket) { failures = 0; connect(); }
}

// What index.html has asked for: what the page begins with, which has a mark by which the server
// knows it again, and the first connection, with what has arrived on it.
declare const early: { beginning: Promise<{ messages: object[]; known?: string } | undefined>; socket: WebSocket; heard: string[] };
let isTaken = false;

export function connect(): void {
  clearTimeout(retry);
  const beginning = isTaken ? undefined : early.beginning.then((it) => {
    // The connection may have been faster, and what it tells is newer. It does not tell the chat yet.
    const isNew = !version;
    for (const message of it?.messages ?? []) if (isNew || 'chat' in message || 'none' in message) hear(message);
    return it?.known;
  });
  const own = socket = !isTaken && early.socket.readyState <= WebSocket.OPEN ? early.socket : new WebSocket(early.socket.url);
  isTaken = true;
  const opened = async () => {
    failures = 0;
    become({ notice: undefined });
    if (document.hidden) send({ isHidden: true });
    // Times are meant as they are where people are.
    send({ zone: Intl.DateTimeFormat().resolvedOptions().timeZone });
    // What has come already is not asked for again.
    const known = await beginning;
    if (socket !== own) return;
    if (wanted) send({ open: wanted, turn, known });
    for (const order of [...unheard.values(), ...undone.splice(0)]) send(order);
  };
  own.onmessage = ({ data }) => {
    clearTimeout(silence);
    hear(JSON.parse(data));
  };
  own.onclose = ({ code }) => { if (socket === own) closed(code); };
  if (own === early.socket) for (const data of early.heard.splice(0)) hear(JSON.parse(data));
  if (own.readyState === WebSocket.OPEN) void opened();
  else own.onopen = opened;
}

function closed(code?: number): void {
  clearTimeout(silence);
  socket = undefined;
  if (code === ASLEEP) return become({ notice: { text: 'The agent is asleep. It wakes up when you write.' }, chat: now.chat && { ...now.chat, state: 'idle', doing: '', tasks: [] } });
  if (++failures > 6) return become({ notice: { text: 'The agent cannot be reached.', action: 'Try again', act: () => { failures = 0; connect(); } } });
  if (failures > 1) become({ notice: { text: 'Connecting…' } });
  retry = setTimeout(connect, failures * 500);
}

// A connection can be dead without anybody being told, after a phone was asleep for example. So the
// server is asked whether it is there whenever it matters.
function check(): void {
  if (socket?.readyState !== WebSocket.OPEN) return;
  const own = socket;
  send({ ping: true });
  clearTimeout(silence);
  silence = setTimeout(() => {
    if (socket !== own) return;
    closed();
    own.close();
  }, SILENCE_MS);
}
addEventListener('online', check);
document.addEventListener('visibilitychange', () => {
  // What comes while nobody looks counts as not seen.
  if (socket) send({ isHidden: document.hidden });
  if (!document.hidden) check();
});

const asItem = ({ id, text, files }: { id: string; text: string; files: string[] }): Item => ({ id, kind: 'user', text, files, waits: true });

function hear(message: any): void {
  if (message.version) {
    // The agent has changed its interface since this page was loaded.
    if (version && version !== message.version) {
      if (!Object.values(now.drafts).some(({ text, files }) => text || files.length) && !undone.length && !unheard.size) return location.reload();
      become({ notice: { text: 'The interface has changed.', action: 'Load it', act: () => location.reload() } });
    }
    version = message.version;
  }
  if (message.offers) become({ offers: message.offers });
  if ('signIn' in message) hearSignIn(message.signIn ?? undefined);
  if (message.heard) unheard.delete(message.heard);
  if (message.tasks) become({ tasks: message.tasks });
  if (message.chats) become({ chats: message.chats });
  if (message.none && !now.chat) blank();
  if (message.removed) {
    for (const [id, { to }] of unheard) if (to === message.removed) unheard.delete(id);
    if (message.removed === now.chat?.id) blank();
  }
  if (message.failed) become({ notice: { text: message.failed, action: 'Close', act: () => become({ notice: undefined }) } });
  if (message.chat && message.turn === turn) {
    const { items, ...chat } = message.chat;
    const all: Items = new Map(items.map((item: Item) => [item.id, item]));
    for (const { say, to } of unheard.values()) if (to === chat.id && !all.has(say.id)) all.set(say.id, asItem(say));
    changes = [];
    wanted = chat.id;
    history.replaceState(null, '', `#${chat.id}`);
    if (brought) draft(brought, chat.id);
    brought = undefined;
    become({ isReady: true, chat: { ...chat, items: all } });
  }
  if (message.id && message.id === now.chat?.id) {
    if (!changes.length) requestAnimationFrame(draw);
    changes.push(message);
  }
}

// What changes in the open chat is drawn once for each picture of the screen.
let changes: (Change & { id: string })[] = [];
function draw(): void {
  if (!now.chat) return;
  const chat = { ...now.chat, items: new Map(now.chat.items) };
  for (const { id, item, more, drop, ...rest } of changes.splice(0)) {
    apply(chat.items, { item, more, drop });
    Object.assign(chat, rest);
  }
  become({ chat });
}

// ---------- what people do ----------

const blankChat = (id: string): Chat => ({ id, items: new Map(), state: 'idle', since: 0, doing: '', tasks: [] });

export const showTasks = () => become({ isTasks: true });
export const changeTask = (task: string, what: 'run' | 'pause' | 'resume' | 'remove') => send({ task, what });

export function openChat(id: string): void {
  become({ isTasks: false });
  if (now.chat?.id === id) return;
  wanted = id;
  brought = undefined;
  // It is empty until the server has told what is in it, but one can write in it already.
  become({ chat: blankChat(id) });
  send({ open: id, turn: ++turn });
}

// A new chat. It begins when something is said in it.
export function blank(written?: Draft): void {
  wanted = undefined;
  brought = undefined;
  next = newId();
  turn++;
  history.replaceState(null, '', location.pathname);
  become({ isReady: true, isTasks: false, chat: undefined });
  if (written) draft(written, '');
  if (socket) send({ blank: true, turn });
}

export function draft(written: Partial<Draft>, id = now.chat?.id ?? ''): void {
  const old = now.drafts[id] ?? { text: '', files: [] };
  // The first letter: Claude Code is started, so that the answer comes sooner.
  if (written.text && !old.text && socket) send({ writing: id || next });
  become({ drafts: { ...now.drafts, [id]: { ...old, ...written } } });
}

export function say(text: string, files: string[] = [], to = now.chat?.id ?? next): void {
  const order = { say: { id: newId(), text, files }, to };
  unheard.set(order.say.id, order);
  if (!now.chat) {
    // The new chat is there from now on.
    wanted = to;
    history.replaceState(null, '', `#${to}`);
    become({ chat: blankChat(to) });
  }
  if (now.chat!.id === to) {
    const items = new Map(now.chat!.items);
    apply(items, { item: asItem(order.say) });
    become({ chat: { ...now.chat!, items } });
  }
  if (socket?.readyState === WebSocket.OPEN) {
    send({ ...order, turn });
    check();
  } else if (!socket) {
    failures = 0;
    connect();
  }
}

export function answer(id: string, given: { answers?: Record<string, string>; no?: string }): void {
  send({ answer: { id, ...given }, to: now.chat!.id });
  check();
}
export const stop = () => send({ stop: true });
export const rename = (id: string, title: string) => send({ rename: id, title });
export const remove = (id: string) => send({ remove: id });
export const choose = (choice: { model?: string; effort?: string }) => send(choice);

// A copy of a chat, up to a message of it or whole, and what is to be written in it.
export function fork(id: string, at?: string, written?: Draft): void {
  brought = written;
  send({ fork: id, at, turn: ++turn });
}

// ---------- files ----------

export const addressOf = (name: string, asDownload = false) => `file?name=${encodeURIComponent(name)}${asDownload ? '&download' : ''}`;

export async function attach(list: Iterable<File>): Promise<void> {
  const id = now.chat?.id ?? '';
  const files = () => now.drafts[id]?.files ?? [];
  await Promise.all([...list].map(async (blob) => {
    const attached: Attached = { name: blob.name || 'file' };
    draft({ files: [...files(), attached] }, id);
    const reply = await fetch(`upload?name=${encodeURIComponent(attached.name)}`, { method: 'POST', body: blob }).catch(() => undefined);
    const file = reply?.ok ? (await reply.json()).file : undefined;
    draft({ files: files().flatMap((other) => (other !== attached ? [other] : file ? [{ ...attached, file }] : [])) }, id);
    if (!file) become({ notice: { text: `“${attached.name}” could not be attached.`, action: 'Close', act: () => become({ notice: undefined }) } });
  }));
}

// ---------- signing in ----------

// What is said again once somebody has signed in, and where.
let unanswered: { text: string; files: string[]; to: string } | undefined;

export function signIn(): void {
  const [said, answer] = [...now.chat?.items.values() ?? []].slice(-2);
  unanswered = answer?.signIn && said.kind === 'user' ? { text: said.text ?? '', files: said.files ?? [], to: now.chat!.id } : undefined;
  send({ signIn: true });
}
export const stopSignIn = () => send({ signIn: false });
export const enterCode = (code: string) => send({ code });

function hearSignIn(step?: Step): void {
  become({ signIn: step });
  if (!step?.done || !unanswered) return;
  const { text, files, to } = unanswered;
  unanswered = undefined;
  say(text, files, to);
}
