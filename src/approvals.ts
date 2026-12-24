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
// What can be decided. For sites there is one more choice: they are approved and come on the list for
// good (AP-13).
export type Decision = 'approve' | 'always' | 'reject';

// What is approved (AP-1): the call as the server will receive it. A request for sites (AP-13) has the
// same form, so that whatever deals with the one can deal with the other: it is on no endpoint and of
// no connection.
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
export const REACH_SITES = 'reach_sites';
// The sites that a request is for, unless it is for a call.
export const sitesOf = (req: ApprovalRequest) => (req.connection ? undefined : req.arguments.sites as string[]);

// How long a function may go on with a request that has ended before it is told of the end. It may
// just be passing the request on to a person.
const FINISH_MS = 5000;
// How long it may take to be told of the end, its start included.
const END_MS = 300_000;

// Those that wait: what ends them, and for sites what puts them on the list.
const waiting = new Map<number, { req: ApprovalRequest; end: (how: ApprovalEnd) => void; putOnList?: (sites: string[]) => void }>();
// The requests whose function has not answered yet.
const asking = new Set<number>();

function addressOf(token: string): string {
  return `${config.publicUrl}/approval/${token}`;
}
// What follows the address that approves sites, to approve them for good.
const ALWAYS = '/always';

// Creates a request; `ended` is how it ends (AP-2, AP-5, AP-7). When only some of its sites were
// approved, `req` says so by then.
export function requestApproval(req: ApprovalRequest, functionId: number | null, journalId: number | null, signal?: AbortSignal, putOnList?: (sites: string[]) => void): { id: number; ended: Promise<ApprovalEnd> } {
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
  const ended = new Promise<ApprovalEnd>((resolve) => {
    const letGo = new AbortController();
    let asked: Promise<void> | undefined;
    const timer = setTimeout(() => end('timed out'), expires - created);
    const onAbort = () => end('cancelled');
    function end(how: ApprovalEnd) {
      if (!waiting.has(id)) return;
      waiting.delete(id);
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      run('UPDATE approvals SET status = ?, ended_at = ? WHERE id = ?', how, Date.now(), id);
      run('UPDATE journal SET approval = ? WHERE id = ?', how, journalId);
      resolve(how);
      if (fn && asked) void Promise.race([asked, wait(FINISH_MS, undefined, { ref: false })]).then(() => {
        // A function that still holds the request open is let go.
        letGo.abort();
        return tellEnd(fn.id, id);
      });
    }
    waiting.set(id, { req, end, putOnList });
    if (signal?.aborted) return end('cancelled');
    signal?.addEventListener('abort', onAbort);
    if (fn) {
      run('UPDATE approvals SET untold = 1 WHERE id = ?', id);
      const event = {
        id, ...req, approve_url: addressOf(approveToken), ...(putOnList && { always_url: `${addressOf(approveToken)}${ALWAYS}` }), reject_url: addressOf(rejectToken),
        expires_at: new Date(expires).toISOString(),
      };
      asking.add(id);
      asked = askFunction(fn.id, event, letGo.signal).catch((e) => {
        if (waiting.has(id)) failed(fn.id, id, e);
      }).finally(() => { asking.delete(id); });
    }
  });
  return { id, ended };
}

// Ends a waiting request with a decision. One that has ended stays as it is. With `chosen` only these of
// its sites are approved, and the others are rejected.
function settle(id: number, decision: Decision, chosen?: string[]): void {
  const request = waiting.get(id);
  if (!request) return;
  const { req, end, putOnList } = request;
  const sites = sitesOf(req) ?? [];
  const approved = chosen ? sites.filter((site) => chosen.includes(site)) : sites;
  if (decision === 'reject' || (chosen && !approved.length)) return end('rejected');
  if (approved.length < sites.length) {
    req.arguments = { ...req.arguments, sites: approved, rejected: sites.filter((site) => !approved.includes(site)) };
    run('UPDATE approvals SET request = ? WHERE id = ?', JSON.stringify(req), id);
  }
  if (decision === 'always') putOnList?.(approved);
  end('approved');
}

// Ends a request for which nobody waits any more.
export function cancelRequest(id: number): void {
  waiting.get(id)?.end('cancelled');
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
async function askFunction(functionId: number, event: { id: number; always_url?: string }, signal: AbortSignal): Promise<void> {
  const answer = await tellFunction(functionId, REQUESTED, String(event.id), event, signal);
  let told: any;
  try { told = JSON.parse(answer); } catch { return; }
  const { decision, message } = told ?? {};
  if (typeof message === 'string' && message.trim()) run('UPDATE approvals SET message = ? WHERE id = ?', mask(message.trim(), secretsOf(getFunction(functionId))).slice(0, 4000), event.id);
  const isDecision = ['approve', 'reject', ...(event.always_url ? ['always'] : [])].includes(decision);
  if (!isDecision && ![undefined, null].includes(decision)) throw new Error(`The approval function decided ${JSON.stringify(decision).slice(0, 100)}, which is neither "approve" nor "reject"${event.always_url ? ' nor "always"' : ''}.`);
  if (![undefined, null].includes(message) && typeof message !== 'string') throw new Error('The approval function sent a message that is not a text.');
  if (isDecision) settle(event.id, decision);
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

// Decides a request (AP-8), of which some sites can be chosen (AP-13). Returns its state after the
// attempt, and nothing when there is no request that can be decided so.
export function decideById(id: number, decision: Decision, chosen?: string[]): { status: string } | undefined {
  const row = get<{ request: string }>('SELECT request FROM approvals WHERE id = ?', id);
  if (!row || ((decision === 'always' || chosen) && !sitesOf(JSON.parse(row.request)))) return undefined;
  settle(id, decision, chosen);
  return get<{ status: string }>('SELECT status FROM approvals WHERE id = ?', id);
}

// Decides through an address (AP-3), sites for good if asked to.
export function decide(token: string, forGood = false): { status: string } | undefined {
  const row = approvalForToken(token);
  if (!row || (forGood && !row.approves)) return undefined;
  return decideById(row.id, forGood ? 'always' : row.approves ? 'approve' : 'reject');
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
