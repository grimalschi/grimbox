// Approvals: one request per call, two unguessable addresses, one piece of approval code (section 10).
import crypto from 'node:crypto';
import { config } from './config.ts';
import { all, get, run, getSettings } from './db.ts';
import { runCode, LIMITS, toJson, pythonError, kwargsOf } from './sandbox.ts';

export type ApprovalEnd = 'approved' | 'rejected' | 'timed out' | 'cancelled';

export type ApprovalRequest = {
  endpoint: string;
  key: string;
  connection: string;
  tool: string;
  arguments: Record<string, unknown>;
};

const waiting = new Map<number, (end: ApprovalEnd) => void>();

export function addressOf(token: string): string {
  return `${config.publicUrl}/approval/${token}`;
}

// Creates a request and waits until it ends (AP-2, AP-5, AP-7).
export function requestApproval(req: ApprovalRequest, journalId: number, signal: AbortSignal): Promise<ApprovalEnd> {
  const approveToken = crypto.randomBytes(24).toString('base64url');
  const rejectToken = crypto.randomBytes(24).toString('base64url');
  const { id } = run(
    `INSERT INTO approvals (journal_id, approve_token, reject_token, request, status, created_at) VALUES (?, ?, ?, ?, 'waiting', ?)`,
    journalId, approveToken, rejectToken, JSON.stringify(req), Date.now(),
  );
  run(`UPDATE journal SET approval = 'waiting' WHERE id = ?`, journalId);
  return new Promise((resolve) => {
    const timer = setTimeout(() => end('timed out'), getSettings().approval_wait_s * 1000);
    const onAbort = () => end('cancelled');
    function end(how: ApprovalEnd) {
      if (!waiting.has(id)) return;
      waiting.delete(id);
      clearTimeout(timer);
      signal.removeEventListener('abort', onAbort);
      run('UPDATE approvals SET status = ?, ended_at = ? WHERE id = ?', how, Date.now(), id);
      run('UPDATE journal SET approval = ? WHERE id = ?', how, journalId);
      resolve(how);
    }
    waiting.set(id, end);
    if (signal.aborted) return end('cancelled');
    signal.addEventListener('abort', onAbort);
    runApprovalCode(id, req, addressOf(approveToken), addressOf(rejectToken));
  });
}

// Decides through an address (AP-3). Returns the state of the request after the attempt.
export function decide(token: string): { status: string } | undefined {
  const row = get<{ id: number; approve_token: string; status: string }>(
    'SELECT id, approve_token, status FROM approvals WHERE approve_token = ? OR reject_token = ?', token, token);
  if (!row) return undefined;
  const end = waiting.get(row.id);
  if (end) end(row.approve_token === token ? 'approved' : 'rejected');
  return { status: get<{ status: string }>('SELECT status FROM approvals WHERE id = ?', row.id)!.status };
}

export function approvalForToken(token: string): any {
  const row = get('SELECT * FROM approvals WHERE approve_token = ? OR reject_token = ?', token, token);
  if (!row) return undefined;
  return { ...row, request: JSON.parse(row.request), approves: row.approve_token === token };
}

export function waitingRequests(): any[] {
  return all(`SELECT * FROM approvals WHERE status = 'waiting' ORDER BY id DESC`).map((r) => ({
    id: r.id,
    created_at: r.created_at,
    request: JSON.parse(r.request),
    approve_url: addressOf(r.approve_token),
    reject_url: addressOf(r.reject_token),
    code_error: r.code_error,
  }));
}

// AP-10: whatever was waiting when the hub stopped is cancelled.
export function cancelLeftovers(): void {
  run(`UPDATE journal SET approval = 'cancelled' WHERE approval = 'waiting'`);
  run(`UPDATE approvals SET status = 'cancelled', ended_at = ? WHERE status = 'waiting'`, Date.now());
}

// ---------- the approval code (AP-4) ----------

// `await http_request(url, method="GET", headers=None, body=None)` → {"status": int, "body": str}
async function httpRequest(...raw: unknown[]): Promise<unknown> {
  const [pos, kw] = kwargsOf(raw);
  const url = String(pos[0] ?? kw.url ?? '');
  const method = String(pos[1] ?? kw.method ?? 'GET').toUpperCase();
  const headers: Record<string, string> = {};
  const h = toJson(pos[2] ?? kw.headers) as Record<string, unknown> | null;
  if (h) for (const [k, v] of Object.entries(h)) headers[k] = String(v);
  let body = pos[3] ?? kw.body;
  if (body !== undefined && body !== null && typeof body !== 'string') {
    body = JSON.stringify(toJson(body));
    headers['Content-Type'] ??= 'application/json';
  }
  try {
    const res = await fetch(url, { method, headers, body: (body ?? undefined) as string | undefined });
    return { status: res.status, body: await res.text() };
  } catch (e: any) {
    throw pythonError('RuntimeError', `Request to ${url} failed: ${e?.cause?.message ?? e.message}`);
  }
}

async function runApprovalCode(id: number, req: ApprovalRequest, approveUrl: string, rejectUrl: string): Promise<void> {
  const code = getSettings().approval_code;
  if (!code.trim()) return;
  const request = { id, ...req, approve_url: approveUrl, reject_url: rejectUrl };
  const r = await runCode(code, LIMITS.approval, { request, approve_url: approveUrl, reject_url: rejectUrl }, { http_request: httpRequest });
  if (!r.ok) {
    run('UPDATE approvals SET code_error = ? WHERE id = ?', r.error, id);
    return;
  }
  const end = waiting.get(id);
  if (!end) return;
  if (r.value === 'approve') end('approved');
  else if (r.value === 'reject') end('rejected');
}
