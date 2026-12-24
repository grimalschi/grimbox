// Calls of the tools of hosted agents (HA-27, HA-28). A tool answers once. A session is a tool that
// answers step by step: every answer of the agent says which steps it takes next and with which
// values, and the hub lets through nothing else. The first step is always `start`.
import crypto from 'node:crypto';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { refreshAgentTools, type Declared } from './agent-tools.ts';
import { NotNow, startRun, type Run } from './agent-runs.ts';
import { Broken, Talk, claudeCommand, type Answer, type Step } from './agent-talk.ts';
import { CallFailure, approved, cancelled, check, journalEnd, journalStart, type CallContext } from './calls.ts';
import { get, getAgent, isAvailable, parseTool, run as write, type Tool } from './db.ts';
import { cutBefore, mask } from './mask.ts';
import { secretsOf } from './service.ts';
import { fixedValues } from './tools.ts';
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

// The tool that is called: its connection, and what it belongs to.
type Called = { toolId: number; agentId: number; connection: string; approver: number | null };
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

// The values as they are asked for, with what was left out. What the admin has fixed for the first
// step is given too, unless the caller has given something else, which is refused with the rules.
function accepted(asked: Schema, given: Values, tool?: Tool): Values {
  try { return fit(asked, { ...fixedValues(tool?.rule_schema), ...given }) as Values; } catch (e: any) { throw refused(`${e.message}.`); }
}

// Nothing that the hub passes on or keeps has a secret value of the agent in it (CON-2).
function masked<T>(agentId: number, value: T): T {
  const secrets = secretsOf(getAgent(agentId));
  return JSON.parse(JSON.stringify(value), (_, part) => (typeof part === 'string' ? mask(part, secrets) : part));
}

// ---------- what does it ----------

// Something that does a tool, from its start to its end.
type Worker = { run: Run; talk: Talk };

// `over` is told when it can do nothing more, although nobody ended it.
async function hire(ctx: CallContext, { agentId, connection }: Called, tool: Declared, signal: AbortSignal, over: (why: string) => void): Promise<Worker> {
  const depth = (ctx.depth ?? 0) + 1;
  if (depth > DEPTH_MAX) throw refused(`agents have called each other ${DEPTH_MAX} times already.`);
  const run = await startRun({
    agentId, state: tool.state, isClaude: !tool.run, depth, signal, makeRoom: () => makeRoom(agentId, tool.state === 'write'),
    ...(tool.run ? { command: ['sh', '-c', tool.run], workdir: '/workspace/tools' } : { command: claudeCommand(tool, crypto.randomUUID()), workdir: '/workspace' }),
    label: `Agent: ${getAgent(agentId)!.name} (${connection}: ${tool.name})`,
  });
  void run.gone.then(() => {
    endSessionsOf(run.credential);
    over('What does it has ended by itself.');
  });
  return { run, talk: new Talk(tool, run, secretsOf(getAgent(agentId)), over) };
}

// Asks and waits for the answer, but no longer than a step may take.
async function answerOf({ run, talk }: Worker, ...said: Parameters<Talk['ask']>): Promise<Answer> {
  let late = false;
  const limit = setTimeout(() => { late = true; run.end(); }, STEP_MS);
  try {
    return await talk.ask(...said);
  } catch (e) {
    throw late ? new Broken(`It did not answer within ${STEP_MS / 60_000} minutes.`) : e;
  } finally {
    clearTimeout(limit);
  }
}

const keepWork = (journalId: number, { talk }: Worker) => {
  const text = talk.takeWork();
  if (text) write('UPDATE journal SET work = ? WHERE id = ?', cutBefore(text), journalId);
};

// Whatever goes wrong while an agent works is told to the admin; the caller learns what follows for it.
function failure(e: any, begun: boolean, label: string): CallFailure {
  if (e instanceof CallFailure) return e;
  const why = String(e?.message ?? e);
  if (e instanceof NotNow) return new CallFailure('failed', `Failed: nothing was done. ${why}`);
  if (!begun) return new CallFailure('failed', `Failed: ${label} could not be started, so nothing was done. The admin can see why in the journal.`, why);
  return new CallFailure('failed', `Failed: ${NOT_KNOWN}`, why);
}

// ---------- calls ----------

// Calls a tool of an agent. What it is at this moment is read from the files of the agent first (TL-5).
export async function callAgentTool(ctx: CallContext, called: Called, label: string, given: Values): Promise<CallToolResult> {
  const declared = refreshAgentTools(called.agentId).tools;
  const row = get('SELECT * FROM tools WHERE id = ?', called.toolId);
  if (!row) throw refused(`${label} is not available.`);
  const tool = parseTool(row);
  const its = declared.find(({ name }) => name === tool.name);
  // The admin and the agent can try a tool before it is on. Anybody else has it only as it was confirmed.
  const has = its && (ctx.isTrial || isAvailable(tool)) ? its : undefined;
  return (its?.session ?? tool.definition.agent?.session) ? takeStep(ctx, called, tool, has, label, given) : callOnce(ctx, called, tool, has, label, given);
}

// A tool that answers once.
async function callOnce(ctx: CallContext, called: Called, tool: Tool, its: Declared | undefined, label: string, given: Values): Promise<CallToolResult> {
  const started = Date.now();
  const jid = journalStart(ctx, called.connection, tool.name, given);
  let args = given;
  let worker: Worker | undefined;
  let begun = false;
  const stop = () => worker?.run.end();
  try {
    if (!its) throw refused(`${label} is not available.`);
    args = await check(tool, label, accepted(its.input, given, tool));
    if (tool.approval || its.approval) await approved(label, { endpoint: ctx.endpoint, key: ctx.keyLabel, connection: called.connection, tool: tool.name, arguments: args }, called.approver, jid, ctx.signal);
    worker = await hire(ctx, called, its, ctx.signal, () => {});
    // Whoever asked has gone: nobody could be told any more.
    ctx.signal.addEventListener('abort', stop);
    if (ctx.signal.aborted) throw cancelled();
    begun = true;
    const { error, result: out } = masked(called.agentId, await answerOf(worker, 'start', args));
    journalEnd(jid, started, error ? 'tool error' : 'ok', error, args);
    if (error) return { content: [{ type: 'text', text: error }], isError: true };
    const isStructured = !!out && typeof out === 'object' && !Array.isArray(out);
    return { content: [{ type: 'text', text: typeof out === 'string' ? out : JSON.stringify(out) }], ...(isStructured && { structuredContent: out as Values }) };
  } catch (e) {
    const failed = ctx.signal.aborted ? cancelled() : failure(e, begun, label);
    journalEnd(jid, started, failed.kind, failed.detail ?? failed.message, args);
    throw failed;
  } finally {
    ctx.signal.removeEventListener('abort', stop);
    if (worker) keepWork(jid, worker);
    stop();
  }
}

// ---------- sessions ----------

// How a session looks to whoever calls it: one tool that always has this form. What it takes at the
// moment is said in its answers, because it can be something else every time (HA-27). `start` is
// what the first step takes.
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
  readonly tool: Declared;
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
  since = 0;
  rejections = 0;
  idle: NodeJS.Timeout | undefined;

  constructor(called: Called, tool: Declared, owner: string, journalId: number) {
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
    write('UPDATE agent_sessions SET ended_at = ? WHERE id = ?', Date.now(), this.id);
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
function makeRoom(agentId: number, isInside: boolean): boolean {
  const left = [...sessions.values()].filter((s) => s.called.agentId === agentId && (s.tool.state === 'write') === isInside && s.ended === undefined && !s.doing && Date.now() - s.since > LEFT_MS);
  left.sort((a, b) => a.since - b.since)[0]?.end('ok', 'It made room for another call, because nobody took a step.');
  return left.length > 0;
}

const openAt = (journalId: number) => [...sessions.values()].find((s) => s.journalId === journalId && s.ended === undefined);

// Whether the session goes on whose entry in the journal this is, and what ends it.
export const isOpen = (journalId: number) => !!openAt(journalId);
export const endSession = (journalId: number, why: string) => openAt(journalId)?.end('cancelled', why);

export function endSessions(why: string): void {
  for (const s of sessions.values()) s.end('cancelled', why);
}

// After a start of the hub no session goes on. What each did last is known for a while (HA-28).
export function closeOldSessions(): void {
  write('UPDATE agent_sessions SET ended_at = ? WHERE ended_at IS NULL', Date.now());
}

export function forgetOldSessions(): void {
  write('DELETE FROM agent_sessions WHERE ended_at < ?', Date.now() - AGAIN_MS);
}

// A step as callers see it: with the values that it takes by their names, as in a file of a tool.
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
const note = (ctx: CallContext, s: Session, step: string, args: Values, why?: string, outcome = 'ok') => journalEnd(journalStart({ ...ctx, parentId: s.journalId }, s.called.connection, step, args), Date.now(), outcome, why);

async function takeStep(ctx: CallContext, called: Called, tool: Tool, its: Declared | undefined, label: string, given: Values): Promise<CallToolResult> {
  let s: Session | undefined;
  try {
    const args = valuesOf(given.arguments);
    const strange = Object.keys(given).find((name) => !['step', 'session', 'arguments'].includes(name));
    if (strange) throw refused(`${strange} is not asked for.`);
    if (typeof given.step !== 'string') throw refused('say in step what is to be done; `start` begins.');
    if (given.step === 'start') {
      if (given.session) throw refused('`start` begins a new session and takes no session.');
      if (!its) throw refused(`${label} is not available.`);
      accepted(its.input, args, tool);
      forgetOldSessions();
      s = new Session(called, its, ctx.credential, journalStart(ctx, called.connection, tool.name, args));
      return await taking(ctx, s, tool, label, s.steps[0], args);
    }
    if (!given.session) throw refused('begin with the step `start`; its answer says which session and which steps there are.');
    const [, id, number] = /^([\w-]+)\.(\d{1,4})$/.exec(String(given.session)) ?? [];
    const n = Number(number);
    const asked = JSON.stringify([given.step, args]);
    // A session belongs to its tool and to whoever began it.
    s = [sessions.get(id)].find((found) => found?.owner === ctx.credential && found.called.toolId === tool.id);
    if (!s) return remembered(id, n, asked, ctx, tool);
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
    if (!its) {
      s.end('failed', 'The tool was changed or turned off.');
      throw refused(`${label} is not available any more, and the session has ended.`);
    }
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
      else journalEnd(journalStart(ctx, called.connection, tool.name, given), Date.now(), e.kind, why);
    }
    throw e;
  }
}
const recorded = new WeakSet<Error>();

// Takes a step that fits what the session asked for last. From here on the session is taken by it,
// so that the same step cannot be taken twice at the same moment.
function taking(ctx: CallContext, s: Session, tool: Tool, label: string, step: Step, args: Values): Promise<CallToolResult> {
  clearTimeout(s.idle);
  const outcome = pass(ctx, s, tool, label, step, args);
  const taken = { n: s.n, asked: JSON.stringify([step.name, args]), outcome };
  s.doing = taken;
  return outcome.finally(() => { s.doing = undefined; });
}

async function pass(ctx: CallContext, s: Session, tool: Tool, label: string, step: Step, given: Values): Promise<CallToolResult> {
  const { called } = s;
  const { agentId } = called;
  const started = Date.now();
  const jid = journalStart({ ...ctx, parentId: s.journalId }, called.connection, step.name, given);
  const asked = JSON.stringify([step.name, given]);
  const signal = AbortSignal.any([ctx.signal, s.closing.signal]);
  let begun = false;
  let args = given;
  try {
    args = await check(tool, label, accepted(step.input, given, step.name === 'start' ? tool : undefined), step.name);
    if (tool.approval || s.tool.approval || step.approval) {
      const since = Date.now();
      await approved(`${step.name} of ${label}`, { endpoint: ctx.endpoint, key: ctx.keyLabel, connection: called.connection, tool: tool.name, step: step.name, arguments: args, before: [...s.before], ...(s.result !== undefined && { said: cut(s.result) }) }, called.approver, jid, signal)
        .finally(() => { s.waited += Date.now() - since; });
    }
    s.worker ??= await hire(ctx, called, s.tool, signal, (why) => s.end('failed', why));
    signal.throwIfAborted();
    // From here on it may have been done, whatever happens. The caller is no longer waited for.
    begun = true;
    const { n } = s;
    s.before.push({ step: step.name, arguments: brief(args) });
    write(`INSERT INTO agent_sessions (id, tool_id, owner, n, asked) VALUES (?, ?, ?, ?, ?)
      ON CONFLICT (id) DO UPDATE SET n = excluded.n, asked = excluded.asked, answer = NULL`, s.id, tool.id, s.owner, n, asked);
    const { result: out, error, steps } = masked(agentId, await answerOf(s.worker, step.name, args));
    s.n++;
    s.result = out;
    s.steps = steps ?? [];
    const told = result({ ...(out !== undefined && { result: out }), ...(error && { error }), ...(steps && offered(s)) }, !!error);
    s.last = { n, asked, outcome: Promise.resolve(told) };
    write('UPDATE agent_sessions SET answer = ? WHERE id = ?', JSON.stringify(told), s.id);
    journalEnd(jid, started, error ? 'tool error' : 'ok', error, args);
    keepWork(jid, s.worker);
    if (steps) s.await(); else s.end(error ? 'tool error' : 'ok', error);
    return told;
  } catch (e: any) {
    const failed = !begun && ctx.signal.aborted ? cancelled() : !begun && s.closing.signal.aborted ? new CallFailure('cancelled', `Cancelled: the session has ended. ${s.ended ?? ''}`.trim()) : failure(e, begun, label);
    recorded.add(failed);
    journalEnd(jid, started, failed.kind, failed.detail ?? failed.message, args);
    if (s.worker) keepWork(jid, s.worker);
    if (begun) {
      const told = result({ error: failed.message }, true);
      s.last = { n: s.n, asked, outcome: Promise.resolve(told) };
      write('UPDATE agent_sessions SET answer = ? WHERE id = ?', JSON.stringify(told), s.id);
      s.end('failed', failed.detail ?? failed.message);
    } else if (step.name === 'start' || failed.kind === 'failed') s.end(failed.kind, failed.detail ?? failed.message);
    else if (failed.kind === 'rejected' && ++s.rejections >= REJECTIONS_MAX) s.end('rejected', `${REJECTIONS_MAX} steps were rejected.`);
    else if (s.ended === undefined) s.await();
    throw failed;
  }
}

// A session that this hub no longer holds, because it was started again since or some time has passed.
function remembered(id: string, n: number, asked: string, { credential }: CallContext, tool: Tool): CallToolResult {
  const row = get<{ n: number; asked: string; answer: string | null }>('SELECT n, asked, answer FROM agent_sessions WHERE id = ? AND owner = ? AND tool_id = ?', id ?? '', credential, tool.id);
  if (!row) throw refused('there is no such session, or it ended some time ago. Begin with the step `start`.');
  if (row.n !== n || row.asked !== asked) throw refused('the session has ended. Begin with the step `start`.');
  return again(row.answer ? JSON.parse(row.answer) : result({ error: `The hub was started again while this step was taken. ${NOT_KNOWN}` }, true));
}
