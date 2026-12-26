// What every call has to pass before anything is started for it (SL-6), whoever answers it.
import { isDeepStrictEqual } from 'node:util';
import { ask, type Request } from './approvals.ts';
import type { Limit } from './box-file.ts';
import { get } from './db.ts';
import { keepArguments, type Who } from './journal.ts';
import type { Shown } from './slots.ts';
import { fit, type Schema } from './values.ts';

// Who calls. `credential` tells the calls of one caller from those of another, and `depth` is how many boxes have
// called each other before this call (CN-11).
export type Caller = Who & { credential: string; depth: number };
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

const PERIODS: Record<number, string> = { 60: 'minute', 3600: 'hour', 86_400: 'day' };
export const limitText = ({ count, seconds }: Limit) => `${count} per ${PERIODS[seconds]}`;

// A limit counts the calls of a connection in the journal: those before this one that were not refused. Sessions count,
// and not their steps.
export function checkLimit({ name, rule: { limit } }: Shown, label: string, connectionId: number, journalId: number): void {
  if (!limit) return;
  const since = Date.now() - limit.seconds * 1000;
  const { n, first } = get<{ n: number; first: number }>(
    `SELECT COUNT(*) AS n, MIN(at) AS first FROM journal WHERE connection_id = ? AND tool = ? AND parent_id IS NULL AND at > ? AND id < ? AND outcome != 'refused'`, connectionId, name, since, journalId)!;
  if (n >= limit.count) throw new CallFailure('refused', `Refused: ${label} is limited to ${limitText(limit)}. Try again in ${Math.max(1, Math.ceil((first - since) / 1000))} s.`);
}

export const cancelled = () => new CallFailure('cancelled', 'Cancelled: the caller stopped waiting.');

// The last check: fails unless the admin approves the call.
export async function approved(label: string, request: Extract<Request, { slot: string }>, journalId: number, signal: AbortSignal, boxId?: number): Promise<void> {
  keepArguments(journalId, request.arguments);
  const how = await ask(journalId, request, { boxId, signal });
  if (how === 'rejected') throw new CallFailure('rejected', `Rejected: the call of ${label} was not approved.`);
  if (how === 'timed out') throw new CallFailure('timed out', `Timed out: nobody approved the call of ${label} in time.`);
  if (how === 'cancelled') throw cancelled();
}
