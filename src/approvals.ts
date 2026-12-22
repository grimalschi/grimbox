// Approvals: one request per call and two unguessable addresses; the approval function of the
// connection, if it names one, is told about the request as well (section 10).
import crypto from 'node:crypto';
import { config } from './config.ts';
import { all, get, run, getSettings, getFunction } from './db.ts';
import { requestFunction, APPROVAL_EVENT } from './functions.ts';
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
};

const waiting = new Map<number, (end: ApprovalEnd) => void>();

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
    const timer = setTimeout(() => end('timed out'), expires - created);
    const onAbort = () => end('cancelled');
    function end(how: ApprovalEnd) {
      if (!waiting.has(id)) return;
      waiting.delete(id);
      clearTimeout(timer);
      signal.removeEventListener('abort', onAbort);
      run('UPDATE approvals SET status = ?, ended_at = ? WHERE id = ?', how, Date.now(), id);
      run('UPDATE journal SET approval = ? WHERE id = ?', how, journalId);
      // A function that still holds the request open is let go.
      ended.abort();
      resolve(how);
    }
    waiting.set(id, end);
    if (signal.aborted) return end('cancelled');
    signal.addEventListener('abort', onAbort);
    if (fn) {
      const event = { id, ...req, approve_url: addressOf(approveToken), reject_url: addressOf(rejectToken), expires_at: new Date(expires).toISOString() };
      tellFunction(fn.id, event, ended.signal).catch((e) => {
        // The reason may quote what the function answered, so its secrets are masked like in its output.
        if (waiting.has(id)) run('UPDATE approvals SET function_error = ? WHERE id = ?', mask(String(e.message), secretsOf(fn)).slice(0, 2000), id);
      });
    }
  });
}

// AP-4, FN-11: the request goes to the function as a CloudEvent. Its answer may decide; anything
// else leaves the request waiting for an address.
async function tellFunction(functionId: number, event: { id: number }, signal: AbortSignal): Promise<void> {
  const answer = await requestFunction(functionId, {
    method: 'POST',
    path: '/',
    headers: {
      'content-type': 'application/json',
      'ce-specversion': '1.0',
      'ce-type': APPROVAL_EVENT,
      'ce-source': config.publicUrl,
      'ce-id': String(event.id),
    },
    body: JSON.stringify(event),
    signal,
  });
  if (answer.status < 200 || answer.status >= 300) throw new Error(`The approval function answered with status ${answer.status}: ${answer.body.slice(0, 500)}`);
  let decision: unknown;
  try { decision = JSON.parse(answer.body).decision; } catch { return; }
  const end = waiting.get(event.id);
  if (decision === 'approve') end?.('approved');
  else if (decision === 'reject') end?.('rejected');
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

// AP-10: whatever was waiting when the hub stopped is cancelled.
export function cancelLeftovers(): void {
  run(`UPDATE journal SET approval = 'cancelled' WHERE approval = 'waiting'`);
  run(`UPDATE approvals SET status = 'cancelled', ended_at = ? WHERE status = 'waiting'`, Date.now());
}
