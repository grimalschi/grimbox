// Approvals (section 19): what the admin decides. What waits is only here, and goes when nobody waits for it any more.
// How it ended is in the journal.
import { setTimeout as wait } from 'node:timers/promises';
import type { Said } from './box-file.ts';
import { get, getSettings, run } from './db.ts';

export type Ending = 'approved' | 'rejected' | 'timed out' | 'cancelled';
// Some things can be approved for good (AP-6, AP-9, AP-10).
export type Decision = 'approve' | 'always' | 'reject';

type OfTool = { who: string; slot: string; tool: string };
// A call as the server will receive it (AP-1). Of a step of a session also the steps before it, and what came of the last one.
export type Call = OfTool & { arguments: Record<string, unknown>; step?: string; before?: { step: string; arguments: object }[]; said?: unknown };
// More calls of a tool than its limit lets through (AP-9), with what would be the limit for good: how many
// were made and the last ones as JSON, or what the box says that it needs more for.
export type More = OfTool & { limit: string; always: string; made?: number; calls?: string[]; why?: string };
// Calls of one form, about which nobody is asked any more (AP-10). `values` says in words what can stand in each place.
export type Alike = OfTool & { form: object; values: Record<string, string[]>; why: string };
export type Sites = { who: string; sites: string[]; why: string; time?: string };
export type Request = Call | More | Alike | Sites;

// `boxId` is the box that asks, and `signal` tells that nobody waits any more. `always` keeps what is approved for good, and
// `beyond` says which limit a call would go beyond if it was approved now. What `isPatient` waits for as long as it takes.
// About a call others can give advice, for which `called` says what they are told besides.
export type Asked = { boxId?: number; signal?: AbortSignal; always?: (sites: string[]) => void; beyond?: () => string | undefined; isPatient?: boolean; called?: Called };
export type Called = { slotId: number | null; connectionId: number; description: string; depth: number };
type Waiting = Asked & { request: Request; created_at: number; advice: Advice[]; end: (how: Ending) => void };

// What an adviser says of a call (AP-12), or why it says nothing. Until one of them is there it is at work.
export type Advice = { box: string; title: string; failed?: string } & Partial<Said>;
// Asks for advice about a call that waits, until the request is `over`, and returns what comes of it, which is filled in later.
type Advise = (id: number, call: Call, asked: Called & { boxId?: number; beyond?: string }, over: AbortSignal) => Advice[];
let advise: Advise = () => [];
export function adviceIsGivenBy(its: Advise): void {
  advise = its;
}

// By the number of the entry in the journal that each belongs to.
const waiting = new Map<number, Waiting>();

export const isAskedBy = (id: number, boxId: number) => waiting.get(id)?.boxId === boxId;
export const listWaiting = () => [...waiting].map(([id, { request, created_at, beyond, advice }]) => {
  const limit = beyond?.();
  return { id, request: { ...request, ...(limit && { beyond: limit }) }, created_at, advice };
}).reverse();

export const keepHow = (id: number, how: Ending | 'waiting') => run('UPDATE journal SET approval = ? WHERE id = ?', how, id);

// Asks the admin, and returns how that ended. When only some of the sites were approved, `request` names only these.
export function ask(id: number, request: Request, asked: Asked): Promise<Ending> {
  const { signal, isPatient, called } = asked;
  const over = new AbortController();
  keepHow(id, 'waiting');
  return new Promise((resolve) => {
    const end = (how: Ending) => {
      if (!waiting.delete(id)) return;
      clearTimeout(timer);
      signal?.removeEventListener('abort', leave);
      keepHow(id, how);
      resolve(how);
      over.abort(new Error('The request has ended.'));
    };
    const leave = () => end('cancelled');
    const timer = isPatient ? undefined : setTimeout(() => end('timed out'), getSettings().approval_wait_s * 1000);
    const it: Waiting = { ...asked, request, created_at: Date.now(), advice: [], end };
    waiting.set(id, it);
    if (signal?.aborted) return leave();
    signal?.addEventListener('abort', leave);
    if (called) it.advice = advise(id, request as Call, { ...called, boxId: asked.boxId, beyond: asked.beyond?.() }, over.signal);
  });
}

export const cancel = (id: number) => waiting.get(id)?.end('cancelled');

// Decides, and returns how the request stands afterwards: one that has ended stays as it is. With `chosen` only these
// of its sites are approved, and the others are rejected. Nothing is returned when there is nothing to decide so.
export function decide(id: number, decision: Decision, chosen?: string[]): { status: string } | undefined {
  const it = waiting.get(id);
  if (it) {
    const { request, always } = it;
    const isOfSites = 'sites' in request;
    if ((chosen && !isOfSites) || (decision === 'always' && !always)) return undefined;
    const approved = isOfSites ? request.sites.filter((site) => chosen?.includes(site) ?? true) : [];
    if (decision === 'reject' || (isOfSites && !approved.length)) it.end('rejected');
    else {
      if (isOfSites) request.sites = approved;
      if (decision === 'always') always!(approved);
      it.end('approved');
    }
  }
  const row = get<{ approval: string }>('SELECT approval FROM journal WHERE id = ? AND approval IS NOT NULL', id);
  return row && { status: row.approval };
}

// ---------- when a box asks (HB-4) ----------

// What a box says that it needs something for stands beside it where somebody decides. So it is one line, not a long one,
// and without signs that nobody sees.
const WHY_MAX = 200;
export function inOneLine(why: string): string {
  const line = why.replace(/[\s\p{C}]+/gu, ' ').trim();
  return line.length > WHY_MAX ? `${line.slice(0, WHY_MAX - 1)}…` : line;
}

// A chat of the box that can be told later what was decided.
export type Chat = { id: string; tell: (text: string) => void };

// How long a box waits for a decision before it hears that there is none yet: only for a moment when its
// chat can be told later. Otherwise for as long as Claude Code lets a command run, which is two minutes.
const SOON_MS = 20_000;
const LATER_MS = 100_000;
export const awhile = (decided: Promise<unknown>, chat: Chat | undefined): Promise<unknown> => Promise.race([decided, wait(chat ? SOON_MS : LATER_MS, undefined, { ref: false })]);

const NOT_YET = 'The admin has not decided yet.';
export const notYet = (chat: Chat | undefined): string => (chat
  ? `${NOT_YET} You are told in this chat when it is done, also hours later. Go on with something else until then, or tell people what you wait for and what it is for and end your answer.`
  : `${NOT_YET} Nothing tells you in this chat when it is done: run the command again to go on waiting. If you give that up, say what you waited for and what it is for.`);
