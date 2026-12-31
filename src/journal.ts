// The journal (section 21): everything that is done for somebody, with who came, what was asked and how it went.
import { run, tx } from './db.ts';
import { cut, cutBefore } from './mask.ts';

// Who comes, as the journal calls it, with its number if it is a box.
export type Who = { label: string; boxId?: number };
// What is asked: a box or its slot, or the hub itself, and over which connection.
export type What = { label: string; boxId?: number; connectionId?: number };

// The arguments as the journal keeps them: whole, or cut when somebody sent very long ones.
function kept(args: unknown): string {
  const text = JSON.stringify(args ?? {});
  const short = cut(text);
  return short === text ? text : JSON.stringify(short);
}

export function journalStart(who: Who, what: What, tool: string, args: unknown, parentId?: number): number {
  return run(
    `INSERT INTO journal (at, parent_id, caller, caller_id, called, called_id, connection_id, tool, arguments, outcome) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'running')`,
    Date.now(), parentId ?? null, who.label, who.boxId ?? null, what.label, what.boxId ?? null, what.connectionId ?? null, tool, kept(args),
  ).id;
}

export function journalEnd(id: number, started: number, outcome: string, reason?: string, args?: unknown): void {
  run('UPDATE journal SET outcome = ?, reason = ?, duration_ms = ?, arguments = COALESCE(?, arguments) WHERE id = ?',
    outcome, reason === undefined ? null : cut(reason), Date.now() - started, args === undefined ? null : kept(args), id);
}

// It went through what every call has to pass, and counts for a limit from now on.
export const wentThrough = (id: number) => run('UPDATE journal SET went = ? WHERE id = ?', Date.now(), id);
export const keepArguments = (id: number, args: unknown) => run('UPDATE journal SET arguments = ? WHERE id = ?', kept(args), id);
// What a box did and printed on the way.
export const keepWork = (id: number, text: string) => { if (text) run('UPDATE journal SET work = ? WHERE id = ?', cutBefore(text), id); };

// What an adviser has said of the call below whose entry this one is (J-3). An entry of a step has none.
export const keepAdvice = (id: number, said: object) => run('UPDATE journal SET advice = ? WHERE id = ?', JSON.stringify(said), id);

// What was going on when the hub stopped does not go on.
export function endUnfinished(): void {
  tx(() => {
    run(`UPDATE journal SET approval = 'cancelled' WHERE approval = 'waiting'`);
    run(`UPDATE journal SET outcome = 'cancelled', reason = 'The hub stopped meanwhile.' WHERE outcome = 'running'`);
  });
}

export const removeEntriesBefore = (time: number) => run(`DELETE FROM journal WHERE at < ? AND outcome != 'running'`, time);
