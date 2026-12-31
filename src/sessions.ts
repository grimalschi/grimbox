// Calls that a box answers itself: Claude in it, or a program (SL-4, SL-5). A slot answers once, or step by step
// in a session: then every answer says which steps can be taken next and with which values, and the hub lets
// through nothing else. The first step is always `start`.
import crypto from 'node:crypto';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { limitBefore } from './allowances.ts';
import type { Answering } from './box-file.ts';
import { NotNow, asCommand, askOnce, startAnswering, type Run } from './runs.ts';
import { Broken, Talk, claudeCommand, readOutcome, type Answer, type Step } from './talk.ts';
import { CallFailure, approved, calledFor, cancelled, mayGo, staysWithin, type CallContext } from './checks.ts';
import { getBox, type Connection } from './db.ts';
import type { Entry } from './entries.ts';
import { journalEnd, journalStart, keepWork, wentThrough } from './journal.ts';
import { LARGE_BODY } from './http.ts';
import { mask, maskAll, secretsOf } from './mask.ts';
import { aboutRefused } from './sites.ts';
import { calledOf, shownBy, type Shown } from './slots.ts';
import { fit, type Schema } from './values.ts';

// How long one step may take, how long a session waits for the next one, and how long and how many
// steps it may last in all. What the admin takes to decide does not count.
const STEP_MS = 10 * 60_000;
const IDLE_MIN = 5;
// How soon a session that nobody goes on with gives way when another call waits for a place.
const LEFT_MS = 30_000;
const WHOLE_MS = 60 * 60_000;
const STEPS_MAX = 100;
// How long the last answer of a session that has ended can still be asked for.
const AGAIN_MS = 5 * 60_000;
const REJECTIONS_MAX = 3;
const DEPTH_MAX = 3;

const NOT_KNOWN = 'It is not known whether this was done. Look before you try again.';

// The connection over which somebody calls, and the slot that says who answers.
type Called = { connection: Connection; slot: Entry<'slots'> };
type Values = Record<string, unknown>;

const refused = (why: string) => new CallFailure('refused', `Refused: ${why}`);
const result = (told: object, isError = false): CallToolResult => ({ content: [{ type: 'text', text: JSON.stringify(told) }], structuredContent: told as Values, ...(isError && { isError }) });

// Some clients send the values inside a call as text.
function valuesOf(given: unknown): Values {
  let values = given ?? {};
  if (typeof values === 'string') try { values = JSON.parse(values); } catch { /* told below */ }
  if (!values || typeof values !== 'object' || Array.isArray(values)) throw refused('the arguments have to be an object.');
  return values as Values;
}

// The values as they are asked for, with what was left out.
function accepted(asked: Schema, given: Values): Values {
  try { return fit(asked, given) as Values; } catch (e: any) { throw refused(`${e.message}.`); }
}

// Nothing that the hub passes on or keeps has a secret value of the box in it.
const masked = <T>(boxId: number, value: T): T => maskAll(value, secretsOf(getBox(boxId)));

// ---------- what does it ----------

// What is to answer, who asks, in a sentence for Claude, and when nobody waits for it any more.
// What answers for the sake of advice `isAdvising` as well (AP-12).
export type Asking = { boxId: number; asks: Answering; who: string; label: string; depth: number; signal: AbortSignal; isAdvising?: boolean };
const askingFor = ({ slot }: Called, asks: Answering, ctx: CallContext, signal: AbortSignal): Asking => ({
  boxId: slot.box_id, asks, who: `You are asked through your slot “${slot.says!.title}”.`, label: `${getBox(slot.box_id)!.name} (${slot.name})`, depth: ctx.caller.depth + 1, signal, isAdvising: ctx.caller.isAdvising,
});

// Starts Claude or the program that is to answer.
async function engage({ boxId, asks, label, depth, signal, isAdvising }: Asking): Promise<Run> {
  if (depth > DEPTH_MAX) throw refused(`boxes have called each other ${DEPTH_MAX} times already.`);
  const run = await startAnswering({
    boxId, ephemeral: asks.ephemeral, isPublished: !!asks.run, isClaude: !asks.run, isAdvising, label, depth, signal, makeRoom: () => makeRoom(boxId, asks.ephemeral),
    command: asks.run ? asCommand(asks.run) : claudeCommand(asks, crypto.randomUUID()),
  });
  void run.gone.then(() => endSessionsOf(run.credential));
  return run;
}

// Whoever can be spoken with, from the start to the end: Claude, or a program that leads a session. `over` is told when it
// can do nothing more, although nobody ended it.
type Worker = { run: Run; talk: Talk };
async function hire(it: Asking, over: (why: string) => void = () => {}): Promise<Worker> {
  const run = await engage(it);
  void run.gone.then(() => over('Whoever answered has ended without being asked to.'));
  return { run, talk: new Talk(it.asks, it.who, run, secretsOf(getBox(it.boxId)), over) };
}
// What was done and printed on the way is kept for the admin, and which sites were refused to the box meanwhile.
const keepDone = (journalId: number, boxId: number, since: number, work: string) => keepWork(journalId, [work, aboutRefused(boxId, since)].filter(Boolean).join('\n'));

// It has taken longer than a step may.
export class Late extends Broken {
  constructor() { super(`It did not answer within ${STEP_MS / 60_000} minutes.`); }
}

// Waits for what a run says, but no longer than a step may take, and ends it when one of these signals does.
async function inTime<T>(run: Run, work: () => Promise<T>, ...signals: AbortSignal[]): Promise<T> {
  const limit = AbortSignal.timeout(STEP_MS);
  const all = [limit, ...signals];
  for (const signal of all) signal.addEventListener('abort', run.end);
  try {
    const it = await work();
    for (const signal of all) signal.throwIfAborted();
    return it;
  } catch (e) { throw limit.aborted ? new Late() : e; } finally {
    for (const signal of all) signal.removeEventListener('abort', run.end);
  }
}

// Has Claude or a program answer once, and keeps what it did on the way. `onStart` is told when it has begun: from then on it
// may have been done, whatever happens.
export async function answerOnce(it: Asking, given: object, journalId: number, onStart = () => {}): Promise<Answer> {
  const { boxId, asks, signal } = it;
  const started = Date.now();
  const worker = asks.run ? undefined : await hire(it);
  const run = worker?.run ?? await engage(it);
  try {
    signal.throwIfAborted();
    onStart();
    if (worker) return await inTime(run, () => worker.talk.ask('start', given), signal);
    return await inTime(run, async () => {
      const its = await askOnce(run, given, LARGE_BODY, run.end);
      let said = its.log;
      try { return readOutcome(asks, its); } catch (e) {
        // What it has printed is no answer, so it is for the admin too.
        said += `\n${its.printed}`;
        throw e;
      } finally { keepDone(journalId, boxId, started, mask(said.trim(), secretsOf(getBox(boxId)))); }
    }, signal);
  } finally {
    if (worker) keepDone(journalId, boxId, started, worker.talk.takeWork());
    run.end();
  }
}

// Whatever goes wrong while a box works is told to the admin; the caller learns what follows for it.
function failure(e: any, begun: boolean, label: string): CallFailure {
  if (e instanceof CallFailure) return e;
  const why = String(e?.message ?? e);
  if (e instanceof NotNow) return new CallFailure('failed', `Failed: nothing was done. ${why}`);
  if (!begun) return new CallFailure('failed', `Failed: ${label} could not be started, so nothing was done. The admin can see why in the journal.`, why);
  return new CallFailure('failed', `Failed: ${NOT_KNOWN}`, why);
}

// ---------- calls ----------

// Calls the tool of a slot in which Claude or a program answers. One that is not offered any more has none.
export function callAnswering(ctx: CallContext, called: Called, label: string, given: Values): Promise<CallToolResult> {
  const its = called.slot.says?.asks;
  const [tool] = its ? shownBy(called.connection) : [];
  return its?.session || (!its && 'step' in given) ? takeStep(ctx, called, tool, its, label, given) : callOnce(ctx, called, tool, its, label, given);
}
const GONE = (label: string) => refused(`${label} is not available any more.`);

// One that answers once.
async function callOnce(ctx: CallContext, called: Called, tool: Shown | undefined, its: Answering | undefined, label: string, given: Values): Promise<CallToolResult> {
  const { caller, signal } = ctx;
  const started = Date.now();
  const jid = journalStart(caller, calledOf(called.connection), its?.name ?? label, given);
  let args = given;
  let begun = false;
  try {
    if (!its || !tool) throw GONE(label);
    args = accepted(its.input, given);
    await mayGo({ ctx, connection: called.connection, tool, label, journalId: jid }, given, args);
    const { error, result: out } = masked(called.slot.box_id, await answerOnce(askingFor(called, its, ctx, signal), args, jid, () => { begun = true; }));
    journalEnd(jid, started, error ? 'tool error' : 'ok', error, args);
    if (error) return { content: [{ type: 'text', text: error }], isError: true };
    const isStructured = !!out && typeof out === 'object' && !Array.isArray(out);
    return { content: [{ type: 'text', text: typeof out === 'string' ? out : JSON.stringify(out) }], ...(isStructured && { structuredContent: out as Values }) };
  } catch (e) {
    // Nobody could be told any more.
    const failed = signal.aborted ? cancelled() : failure(e, begun, label);
    journalEnd(jid, started, failed.kind, failed.detail ?? failed.message, args);
    throw failed;
  }
}

// ---------- sessions ----------

// How a session looks to whoever calls it: one tool that always has this form. What it takes at the
// moment is said in its answers, because it can be something else every time. `start` is what the first step takes.
export const sessionTool = (description: string, start: Schema): { description: string; inputSchema: Schema } => ({
  description: `${description}\n\nWorks step by step: begin with the step \`start\`. Each answer says which steps are possible next, and they can be others every time; one without steps was the last. Take the step \`end\` as soon as you need no more of it; after ${IDLE_MIN} minutes without a step it ends by itself.`,
  inputSchema: {
    type: 'object',
    properties: {
      step: { type: 'string', description: '`start` begins a session. After that one of the steps in the last answer, or `end`.' },
      session: { type: 'string', description: 'From the last answer. Each answer gives a new one, good for one step. Not for `start`.' },
      arguments: { type: 'object', description: `The values that the step asks for. ${Object.keys(start.properties ?? {}).length ? `For \`start\`: ${JSON.stringify(start)}` : 'None for `start`.'}` },
    },
    required: ['step'],
    additionalProperties: false,
  },
});

// How a step ended for whoever took it. A step that was refused or not approved was not taken.
type Taken = { n: number; asked: string; outcome: Promise<CallToolResult> };

class Session {
  readonly id = crypto.randomBytes(16).toString('base64url');
  readonly called: Called;
  readonly tool: Answering;
  // Only whoever began it can go on with it.
  readonly owner: string;
  readonly journalId: number;
  readonly started = Date.now();
  // The number of the step that comes next, and what it can be.
  n = 0;
  steps: Step[];
  // What came of the last step.
  result: unknown;
  readonly before: { step: string; arguments: object }[] = [];
  doing: Taken | undefined;
  last: Taken | undefined;
  worker: Worker | undefined;
  // Ends what a step waits for, such as an approval.
  readonly closing = new AbortController();
  ended: string | undefined;
  waited = 0;
  // Since when nobody has taken a step.
  since = Date.now();
  rejections = 0;
  idle: NodeJS.Timeout | undefined;

  constructor(called: Called, tool: Answering, owner: string, journalId: number) {
    this.called = called;
    this.tool = tool;
    this.owner = owner;
    this.journalId = journalId;
    this.steps = [{ name: 'start', description: '', input: tool.input, approval: false }];
    sessions.set(this.id, this);
  }

  get handle(): string {
    return `${this.id}.${this.n}`;
  }

  // Ends the session for good; what its last step answered can be asked for a while longer.
  end(outcome: string, why?: string): void {
    if (this.ended !== undefined) return;
    this.ended = why ?? 'Its last answer had no steps.';
    clearTimeout(this.idle);
    this.closing.abort(new Error(this.ended));
    this.worker?.run.end();
    this.steps = [];
    journalEnd(this.journalId, this.started, outcome, why);
    setTimeout(() => { sessions.delete(this.id); }, AGAIN_MS).unref();
  }

  // Nobody has taken a step for a while.
  await(): void {
    clearTimeout(this.idle);
    this.since = Date.now();
    this.idle = setTimeout(() => this.end('ok', `Nobody took a step for ${IDLE_MIN} minutes.`), IDLE_MIN * 60_000);
    this.idle.unref();
  }
}

const sessions = new Map<string, Session>();

function endSessionsOf(owner: string): void {
  if (!owner.startsWith('run:')) return;
  for (const s of sessions.values()) if (s.owner === owner) s.end('ok', 'Whoever began it has ended.');
}

// Callers often leave a session without ending it. The one that was left first makes room.
function makeRoom(boxId: number, isBeside: boolean): boolean {
  const left = [...sessions.values()].filter((s) => s.called.slot.box_id === boxId && s.tool.ephemeral === isBeside && s.ended === undefined && !s.doing && Date.now() - s.since > LEFT_MS);
  left.sort((a, b) => a.since - b.since)[0]?.end('ok', 'It made room for another call, because nobody took a step.');
  return left.length > 0;
}

// Ends those of a slot that is not offered any more, or all when the hub stops.
export function endSessions(why: string, slotId?: number): void {
  for (const s of sessions.values()) if (slotId === undefined || s.called.slot.id === slotId) s.end('cancelled', why);
}

// A step as callers see it: with the values that it takes by their names.
const shown = ({ name, description, input: { properties }, approval }: Step) => ({ name, description, ...(Object.keys(properties).length && { input: properties }), ...(approval && { approval }) });
const offered = (s: Session) => ({ session: s.handle, steps: s.steps.map(shown) });
// What whoever has to approve a step sees of the ones before. All of them are shown, because the
// first may matter most, so what is long in one is cut, and says so.
function cut(value: unknown): unknown {
  const text = typeof value === 'string' ? value : JSON.stringify(value);
  return text.length <= 500 ? value : `${text.slice(0, 500)}… (cut; ${text.length} characters in all)`;
}
function brief(args: Values): Values {
  const all = Object.entries(args);
  return { ...Object.fromEntries(all.slice(0, 20).map(([name, value]) => [name, cut(value)])), ...(all.length > 20 && { '…': `${all.length - 20} more values` }) };
}
// A refusal tells what is possible instead, so that the caller can go on.
const notNow = (why: string, s: Session) => refused(`${why}${s.ended === undefined && !s.doing ? `\nPossible now: ${JSON.stringify(offered(s))}` : ''}`);
const again = (taken: CallToolResult) => ({ ...taken, ...result({ ...taken.structuredContent, again: 'This step was already taken; nothing new was done.' }, !!taken.isError) });

// Records a step that changes nothing.
const note = ({ caller }: CallContext, s: Session, step: string, args: Values, why?: string, outcome = 'ok') => journalEnd(journalStart(caller, calledOf(s.called.connection), step, args, s.journalId), Date.now(), outcome, why);

const UNKNOWN = 'there is no such session any more: it has ended, or the hub was started again. If a step was being taken then, it is not known whether it was done, so look before you begin again with the step `start`.';

async function takeStep(ctx: CallContext, called: Called, tool: Shown | undefined, its: Answering | undefined, label: string, given: Values): Promise<CallToolResult> {
  let s: Session | undefined;
  try {
    const args = valuesOf(given.arguments);
    const strange = Object.keys(given).find((name) => !['step', 'session', 'arguments'].includes(name));
    if (strange) throw refused(`${strange} is not asked for.`);
    if (typeof given.step !== 'string') throw refused('say in step what is to be done; `start` begins.');
    if (given.step === 'start') {
      if (given.session) throw refused('`start` begins a new session and takes no session.');
      if (!its || !tool) throw GONE(label);
      accepted(its.input, args);
      s = new Session(called, its, ctx.caller.credential, journalStart(ctx.caller, calledOf(called.connection), its.name, args));
      return await taking(ctx, s, tool, label, s.steps[0], args);
    }
    if (!given.session) throw refused('begin with the step `start`; its answer says which session and which steps there are.');
    const [, id, number] = /^([\w-]+)\.(\d{1,4})$/.exec(String(given.session)) ?? [];
    const n = Number(number);
    const asked = JSON.stringify([given.step, args]);
    // A session belongs to its connection and to whoever began it.
    s = [sessions.get(id)].find((found) => found?.owner === ctx.caller.credential && found.called.connection.id === called.connection.id);
    if (!s) throw refused(UNKNOWN);
    const before = [s.doing, s.last].find((taken) => taken?.n === n);
    if (before && given.step !== 'end') {
      if (before.asked === asked) {
        note(ctx, s, given.step, args, 'The same step again; nothing new was done.');
        return again(await before.outcome);
      }
      throw notNow('this session was already used for another step.', s);
    }
    if (given.step === 'end') {
      // What is being done is finished; what only waits for an approval is not. Callers also like to
      // end what has ended by itself, and that is no mistake.
      if (s.doing) s.closing.abort(new Error('The caller ended the session.'));
      await s.doing?.outcome.catch(() => {});
      note(ctx, s, 'end', args);
      s.end('ok', 'The caller ended it.');
      return result({ result: 'The session has ended.' });
    }
    if (s.ended !== undefined) throw refused(`the session has ended. ${s.ended} Begin with the step \`start\`.`);
    if (!tool) throw GONE(label);
    if (n !== s.n) throw notNow('this session is no longer good, because another step was taken since.', s);
    if (Date.now() - s.started - s.waited > WHOLE_MS || s.n >= STEPS_MAX) {
      s.end('ok', `It has lasted ${s.n >= STEPS_MAX ? `${STEPS_MAX} steps` : 'an hour'}, which is the most.`);
      throw refused(`the session has ended. ${s.ended}`);
    }
    const step = s.steps.find(({ name }) => name === given.step);
    if (!step) throw notNow(`${given.step} is not possible now.`, s);
    try { fit(step.input, args); } catch (e: any) { throw notNow(`${e.message}.`, s); }
    return await taking(ctx, s, tool, label, step, args);
  } catch (e) {
    // What went wrong while a step was taken is recorded with it, and what was refused before that here (J-1).
    if (e instanceof CallFailure && !recorded.has(e)) {
      const [why] = e.message.split('\n');
      if (s && s.ended === undefined) note(ctx, s, String(given.step), (given.arguments ?? {}) as Values, why, e.kind);
      else journalEnd(journalStart(ctx.caller, calledOf(called.connection), its?.name ?? label, given), Date.now(), e.kind, why);
    }
    throw e;
  }
}
const recorded = new WeakSet<Error>();

// Takes a step that fits what the session asked for last. From here on the session is taken by it,
// so that the same step cannot be taken twice at the same moment.
function taking(ctx: CallContext, s: Session, tool: Shown, label: string, step: Step, args: Values): Promise<CallToolResult> {
  clearTimeout(s.idle);
  const outcome = pass(ctx, s, tool, label, step, args);
  const taken = { n: s.n, asked: JSON.stringify([step.name, args]), outcome };
  s.doing = taken;
  return outcome.finally(() => { s.doing = undefined; });
}

async function pass(ctx: CallContext, s: Session, tool: Shown, label: string, step: Step, given: Values): Promise<CallToolResult> {
  const { called } = s;
  const { caller } = ctx;
  const started = Date.now();
  const jid = journalStart(caller, calledOf(called.connection), step.name, given, s.journalId);
  const asked = JSON.stringify([step.name, given]);
  const signal = AbortSignal.any([ctx.signal, s.closing.signal]);
  let begun = false;
  let args = given;
  try {
    args = accepted(step.input, given);
    const needsApproval = tool.rule.approval || step.approval;
    const since = Date.now();
    const goOn = () => { s.waited += Date.now() - since; };
    // The limit is about whole sessions, and not about their steps.
    const isStart = step.name === 'start';
    const { connection } = called;
    if (needsApproval) {
      const request = { who: caller.label, slot: calledOf(connection).label, tool: s.tool.name, step: step.name, arguments: args, before: [...s.before], ...(s.result !== undefined && { said: cut(s.result) }) };
      await approved(caller, `${step.name} of ${label}`, request, jid, { boxId: caller.boxId, signal, called: calledFor(caller, connection, step.description || tool.definition.description), ...(isStart && { beyond: () => limitBefore(connection, tool.name) }) }).finally(goOn);
      if (isStart) wentThrough(s.journalId);
    } else if (isStart) await staysWithin({ ctx: { caller, signal }, connection, tool, label, journalId: s.journalId }).finally(goOn);
    s.worker ??= await hire(askingFor(called, s.tool, ctx, signal), (why) => s.end('failed', why));
    const { run, talk } = s.worker;
    signal.throwIfAborted();
    // From here on it may have been done, whatever happens. The caller is no longer waited for.
    begun = true;
    const { n } = s;
    s.before.push({ step: step.name, arguments: brief(args) });
    const { result: out, error, steps } = masked(called.slot.box_id, await inTime(run, () => talk.ask(step.name, args, needsApproval)));
    s.n++;
    s.result = out;
    s.steps = steps ?? [];
    const told = result({ ...(out !== undefined && { result: out }), ...(error && { error }), ...(steps && offered(s)) }, !!error);
    s.last = { n, asked, outcome: Promise.resolve(told) };
    journalEnd(jid, started, error ? 'tool error' : 'ok', error, args);
    keepDone(jid, called.slot.box_id, started, talk.takeWork());
    if (steps) s.await(); else s.end(error ? 'tool error' : 'ok', error);
    return told;
  } catch (e: any) {
    const failed = !begun && ctx.signal.aborted ? cancelled() : !begun && s.closing.signal.aborted ? new CallFailure('cancelled', `Cancelled: the session has ended. ${s.ended ?? ''}`.trim()) : failure(e, begun, label);
    recorded.add(failed);
    journalEnd(jid, started, failed.kind, failed.detail ?? failed.message, args);
    if (s.worker) keepDone(jid, called.slot.box_id, started, s.worker.talk.takeWork());
    if (begun) {
      const told = result({ error: failed.message }, true);
      s.last = { n: s.n, asked, outcome: Promise.resolve(told) };
      s.end('failed', failed.detail ?? failed.message);
    } else if (step.name === 'start' || failed.kind === 'failed') s.end(failed.kind, failed.detail ?? failed.message);
    else if (failed.kind === 'rejected' && ++s.rejections >= REJECTIONS_MAX) s.end('rejected', `${REJECTIONS_MAX} steps were rejected.`);
    else if (s.ended === undefined) s.await();
    throw failed;
  }
}
