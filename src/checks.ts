// What every call has to pass before anything is started for it (SL-6), whoever answers it.
import { isDeepStrictEqual } from 'node:util';
import { isAllowed, limitBefore, pass } from './allowances.ts';
import { ask, type Asked, type Call } from './approvals.ts';
import { limitText } from './box-file.ts';
import type { Connection } from './db.ts';
import { keepArguments, wentThrough, type Who } from './journal.ts';
import { calledOf, type Shown } from './slots.ts';
import { fit, type Schema } from './values.ts';

// Who calls. `credential` tells the calls of one caller from those of another, and `depth` is how many boxes have
// called each other before this call (CN-11). Whoever gives advice about a request `isAdvising`, and brings about no other (AP-12).
export type Caller = Who & { credential: string; depth: number; isAdvising?: boolean };
export type CallContext = { caller: Caller; signal: AbortSignal };

// What the caller receives when a call does not go through. `kind` is also the journal outcome;
// `detail` is what the journal keeps when that is more than the caller is told.
export class CallFailure extends Error {
  kind: 'refused' | 'rejected' | 'timed out' | 'cancelled' | 'failed';
  detail?: string;
  constructor(kind: CallFailure['kind'], message: string, detail?: string) {
    super(message);
    this.kind = kind;
    this.detail = detail;
  }
}

// What was given has to fit what the slot allows (SL-6), and nothing is taken that the server does not name. Whether the rest
// is right the server sees itself. Returns the arguments with what the slot has fixed.
export function fitting({ definition: { inputSchema }, rule: { input } }: Shown, label: string, given: Record<string, unknown>): Record<string, unknown> {
  if (!input) return given;
  const refused = (why: string) => new CallFailure('refused', `Refused: the arguments are outside what is allowed for ${label}: ${why}.`);
  const { properties, additionalProperties } = inputSchema;
  const has = (values: object) => (name: string) => Object.hasOwn(values, name);
  const strange = Object.keys(given).find((name) => !has(properties)(name));
  if (strange !== undefined && !additionalProperties) throw refused(`${strange} is not asked for`);
  const fixed: Record<string, unknown> = {};
  const open: Record<string, Schema> = {};
  for (const [name, field] of Object.entries(input)) {
    const { type } = properties[name];
    if (!('const' in field)) open[name] = { ...(typeof type === 'string' && { type }), ...field };
    else if (has(given)(name) && !isDeepStrictEqual(given[name], field.const)) throw refused(`${name} has a fixed value and cannot be set`);
    else fixed[name] = field.const;
  }
  try {
    const its = fit({ type: 'object', properties: open }, Object.fromEntries(Object.keys(open).filter(has(given)).map((name) => [name, given[name]])));
    return { ...given, ...(its as object), ...fixed };
  } catch (e: any) { throw refused(e.message); }
}

export const cancelled = () => new CallFailure('cancelled', 'Cancelled: the caller stopped waiting.');

// Fails for whoever gives advice, for which the admin waits already.
function mayAsk({ isAdvising }: Caller, label: string, why: string): void {
  if (isAdvising) throw new CallFailure('refused', `Refused: ${label} ${why}, and the admin is asked for nothing while you give advice. Do without it, and say so.`);
}

// Fails unless the admin approves the call.
export async function approved(caller: Caller, label: string, request: Call, journalId: number, asked: Asked): Promise<void> {
  keepArguments(journalId, request.arguments);
  mayAsk(caller, label, 'needs approval');
  const how = await ask(journalId, request, asked);
  if (how === 'rejected') throw new CallFailure('rejected', `Rejected: the call of ${label} was not approved.`);
  if (how === 'timed out') throw new CallFailure('timed out', `Timed out: nobody approved the call of ${label} in time.`);
  if (how === 'cancelled') throw cancelled();
}

// What those are told who give advice about a call. Of the hub itself there is no slot with which they could be chosen.
export const calledFor = ({ depth }: Caller, { slot_id: slotId }: Connection, description = ''): Asked['called'] => (slotId === null ? undefined : { slotId, description, depth });

// A call that has come this far: the tool of the connection that is called, and the entry of the journal that it has.
type Going = { ctx: CallContext; connection: Connection; tool: Shown; label: string; journalId: number };

// The last check. What needs approval waits for it, unless the admin has allowed calls like this one, which `given` is as it was
// made; `args` are shown to whoever decides. Whatever goes through without that is counted.
export async function mayGo(it: Going, given: Record<string, unknown>, args: Record<string, unknown>): Promise<void> {
  const { ctx: { caller, signal }, connection, tool, label, journalId } = it;
  if (!tool.rule.approval || isAllowed(connection.id, tool.name, given)) return staysWithin(it);
  await approved(caller, label, { who: caller.label, slot: calledOf(connection).label, tool: tool.name, arguments: args }, journalId, {
    boxId: caller.boxId, signal, beyond: () => limitBefore(connection, tool.name), called: calledFor(caller, connection, tool.definition.description),
  });
  wentThrough(journalId);
}

// Fails when a call goes beyond the limit and the admin does not let more through (AP-9).
export async function staysWithin({ ctx: { caller, signal }, connection, tool, label, journalId }: Going): Promise<void> {
  const limit = caller.isAdvising && limitBefore(connection, tool.name);
  if (limit) mayAsk(caller, label, `can be called ${limit} and has been`);
  const held = await pass({ connection, tool: tool.name, who: caller.label, journalId, signal });
  if (!held) return;
  if (held.how === 'cancelled') throw cancelled();
  const why = { refused: 'Refused: the admin has not allowed', rejected: 'Rejected: the admin has not allowed', 'timed out': 'Timed out: nobody has decided about' }[held.how];
  throw new CallFailure(held.how, `${why} more calls of ${label} than ${limitText(held.limit)}. The next one goes through in ${held.seconds} s.`);
}
