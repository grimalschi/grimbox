// Approvals: one request per call and two unguessable addresses; the approval function of the
// connection, if it names one, is told about the request and its end as well (section 10).
import crypto from 'node:crypto';
import { setTimeout as wait } from 'node:timers/promises';
import { config } from './config.ts';
import { all, get, run, getSettings, getFunction } from './db.ts';
import { requestFunction, REQUESTED, ENDED } from './functions.ts';
import { secretsOf } from './service.ts';
import { mask, cut } from './mask.ts';

export type ApprovalEnd = 'approved' | 'rejected' | 'timed out' | 'cancelled';

// What is approved (AP-1): the call as the server will receive it.
export type ApprovalRequest = {
  endpoint: string;
  key: string;
  connection: string;
  tool: string;
  arguments: Record<string, unknown>;
  // Of a step of a session (HA-28): the step, those before it, and what came of the last one.
  step?: string;
  before?: { step: string; arguments: object }[];
  said?: unknown;
};

// How long a function may go on with a request that has ended before it is told of the end. It may
// just be passing the request on to a person.
const FINISH_MS = 5000;
// How long it may take to be told of the end, its start included.
const END_MS = 300_000;

const waiting = new Map<number, (end: ApprovalEnd) => void>();
// The requests whose function has not answered yet.
const asking = new Set<number>();

function addressOf(token: string): string {
  return `${config.publicUrl}/approval/${token}`;
}

// Creates a request and waits until it ends (AP-2, AP-5, AP-7).
export function requestApproval(req: ApprovalRequest, functionId: number | null, journalId: number, signal: AbortSignal): Promise<ApprovalEnd> {
  const approveToken = crypto.randomBytes(24).toString('base64url');
  const rejectToken = crypto.randomBytes(24).toString('base64url');
  const fn = functionId === null ? undefined : getFunction(functionId);
  const created = Date.now();
  const expires = created + getSettings().approval_wait_s * 1000;
  const { id } = run(
    `INSERT INTO approvals (journal_id, approve_token, reject_token, request, status, function, created_at, expires_at) VALUES (?, ?, ?, ?, 'waiting', ?, ?, ?)`,
    journalId, approveToken, rejectToken, JSON.stringify(req), fn?.name ?? null, created, expires,
  );
  run(`UPDATE journal SET approval = 'waiting' WHERE id = ?`, journalId);
  return new Promise((resolve) => {
    const ended = new AbortController();
    let asked: Promise<void> | undefined;
    const timer = setTimeout(() => end('timed out'), expires - created);
    const onAbort = () => end('cancelled');
    function end(how: ApprovalEnd) {
      if (!waiting.has(id)) return;
      waiting.delete(id);
      clearTimeout(timer);
      signal.removeEventListener('abort', onAbort);
      run('UPDATE approvals SET status = ?, ended_at = ? WHERE id = ?', how, Date.now(), id);
      run('UPDATE journal SET approval = ? WHERE id = ?', how, journalId);
      resolve(how);
      if (fn && asked) void Promise.race([asked, wait(FINISH_MS, undefined, { ref: false })]).then(() => {
        // A function that still holds the request open is let go.
        ended.abort();
        return tellEnd(fn.id, id);
      });
    }
    waiting.set(id, end);
    if (signal.aborted) return end('cancelled');
    signal.addEventListener('abort', onAbort);
    if (fn) {
      run('UPDATE approvals SET untold = 1 WHERE id = ?', id);
      const event = { id, ...req, approve_url: addressOf(approveToken), reject_url: addressOf(rejectToken), expires_at: new Date(expires).toISOString() };
      asking.add(id);
      asked = askFunction(fn.id, event, ended.signal).catch((e) => {
        if (waiting.has(id)) failed(fn.id, id, e);
      }).finally(() => { asking.delete(id); });
    }
  });
}

// The failure of a function is shown with the request. The reason may quote what the function
// answered, so its secrets are masked like in its output.
function failed(functionId: number, id: number, e: any): void {
  run('UPDATE approvals SET function_error = ? WHERE id = ?', mask(String(e.message), secretsOf(getFunction(functionId))).slice(0, 2000), id);
}

// FN-11: tells a function something as a CloudEvent and returns what it answers.
async function tellFunction(functionId: number, type: string, eventId: string, event: object, signal: AbortSignal): Promise<string> {
  const answer = await requestFunction(functionId, {
    method: 'POST',
    path: '/',
    headers: {
      'content-type': 'application/json',
      'ce-specversion': '1.0',
      'ce-type': type,
      'ce-source': config.publicUrl,
      'ce-id': eventId,
    },
    body: JSON.stringify(event),
    signal,
  });
  if (answer.status < 200 || answer.status >= 300) throw new Error(`The approval function answered with status ${answer.status}: ${answer.body.slice(0, 500)}`);
  return answer.body;
}

// AP-4: the answer to a request may decide it, and say something about it to whoever decides.
// Without a decision it goes on waiting for an address.
async function askFunction(functionId: number, event: { id: number }, signal: AbortSignal): Promise<void> {
  const answer = await tellFunction(functionId, REQUESTED, String(event.id), event, signal);
  let told: any;
  try { told = JSON.parse(answer); } catch { return; }
  const { decision, message } = told ?? {};
  if (typeof message === 'string' && message.trim()) run('UPDATE approvals SET message = ? WHERE id = ?', mask(message.trim(), secretsOf(getFunction(functionId))).slice(0, 4000), event.id);
  if (![undefined, null, 'approve', 'reject'].includes(decision)) throw new Error(`The approval function decided ${JSON.stringify(decision).slice(0, 100)}, which is neither "approve" nor "reject".`);
  if (![undefined, null].includes(message) && typeof message !== 'string') throw new Error('The approval function sent a message that is not a text.');
  const end = waiting.get(event.id);
  if (decision === 'approve') end?.('approved');
  else if (decision === 'reject') end?.('rejected');
}

// A hub that stops takes the functions with it. What it could not tell them it tells after its next start.
let stopping = false;
export function stopTelling(): void {
  stopping = true;
}

// AP-12: tells a function how a request it was asked about has ended.
async function tellEnd(functionId: number, id: number): Promise<void> {
  const row = get('SELECT * FROM approvals WHERE id = ?', id);
  if (!row || stopping) return;
  const event = { id, ...JSON.parse(row.request), status: row.status, ended_at: new Date(row.ended_at).toISOString() };
  try {
    await tellFunction(functionId, ENDED, `${id}-ended`, event, AbortSignal.timeout(END_MS));
  } catch (e) {
    if (stopping) return;
    failed(functionId, id, e);
  }
  run('UPDATE approvals SET untold = 0 WHERE id = ?', id);
}

// Decides through an address (AP-3). Returns the state of the request after the attempt.
export function decide(token: string): { status: string } | undefined {
  const row = get<{ id: number; approve_token: string }>('SELECT id, approve_token FROM approvals WHERE approve_token = ? OR reject_token = ?', token, token);
  if (!row) return undefined;
  waiting.get(row.id)?.(row.approve_token === token ? 'approved' : 'rejected');
  return { status: get<{ status: string }>('SELECT status FROM approvals WHERE id = ?', row.id)!.status };
}

// Decides a request by its identifier (AP-8): the same as a POST to its address.
export function decideById(id: number, decision: 'approve' | 'reject'): { status: string } | undefined {
  const row = get<{ approve_token: string; reject_token: string }>('SELECT approve_token, reject_token FROM approvals WHERE id = ?', id);
  return row && decide(decision === 'approve' ? row.approve_token : row.reject_token);
}

export function approvalForToken(token: string): any {
  const row = get('SELECT * FROM approvals WHERE approve_token = ? OR reject_token = ?', token, token);
  if (!row) return undefined;
  return { ...row, request: JSON.parse(row.request), approves: row.approve_token === token };
}

// One of the two addresses of a waiting request. An address decides, so it is shown like a secret (AD-11).
export function approvalAddress(id: number, decision: 'approve' | 'reject'): string | undefined {
  const row = get<{ approve_token: string; reject_token: string }>(`SELECT approve_token, reject_token FROM approvals WHERE id = ? AND status = 'waiting'`, id);
  return row && addressOf(decision === 'approve' ? row.approve_token : row.reject_token);
}

// AP-8: every request: the waiting ones, and the latest of the ended ones with how they ended.
export function listApprovals(withEnded: boolean): { waiting: unknown[]; ended: unknown[] } {
  const view = (r: any) => ({
    id: r.id,
    status: r.status,
    request: JSON.parse(r.request),
    function: r.function,
    function_error: r.function_error,
    // What the function says about the request, and whether it is still thinking about it.
    message: r.message,
    asking: asking.has(r.id),
    created_at: r.created_at,
    expires_at: r.expires_at,
    ended_at: r.ended_at,
  });
  // What is left to decide is shown whole; of what ended, long arguments are cut as in the journal.
  const ended = (r: any) => {
    const v = view(r);
    const text = JSON.stringify(v.request.arguments);
    if (cut(text) !== text) v.request.arguments = cut(text);
    return v;
  };
  return {
    waiting: all(`SELECT * FROM approvals WHERE status = 'waiting' ORDER BY id DESC`).map(view),
    ended: withEnded ? all(`SELECT * FROM approvals WHERE status != 'waiting' ORDER BY ended_at DESC, id DESC LIMIT 100`).map(ended) : [],
  };
}

// AP-10: whatever was waiting when the hub stopped is cancelled. Functions that have not been told
// how a request ended are told now.
export function cancelLeftovers(): void {
  run(`UPDATE journal SET approval = 'cancelled' WHERE approval = 'waiting'`);
  run(`UPDATE approvals SET status = 'cancelled', ended_at = ? WHERE status = 'waiting'`, Date.now());
  for (const { id, fn } of all<{ id: number; fn: number }>('SELECT a.id, f.id AS fn FROM approvals a JOIN functions f ON f.name = a.function WHERE a.untold = 1')) void tellEnd(fn, id);
}
