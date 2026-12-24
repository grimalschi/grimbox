// Every tool call, from an agent or from code, passes the checks of R-1 and is journaled (J-1).
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { UnauthorizedError } from '@modelcontextprotocol/sdk/client/auth.js';
import { StreamableHTTPError } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { callAgentTool } from './sessions.ts';
import { get, run, parseTool, isAvailable, type Tool } from './db.ts';
import { fixedValues } from './tools.ts';
import { runners, scrub, StartError } from './runtime.ts';
import { runCode, LIMITS } from './sandbox.ts';
import { requestApproval, type ApprovalRequest } from './approvals.ts';
import { callHubTool, shownArguments } from './hub-connection.ts';
import { validatorOf, describeErrors } from './schema.ts';
import { cut } from './mask.ts';

export type CallContext = {
  endpoint: string;
  keyLabel: string;
  // What tells the calls of one caller from those of another.
  credential: string;
  // How many agents have called each other before this call (HA-28).
  depth?: number;
  // A tool of an agent is tried, by the admin or by the agent. It need not be on for that (HA-30).
  isTrial?: boolean;
  parentId?: number;
  signal: AbortSignal;
};

// What the agent receives when a call does not go through. `kind` is also the journal outcome;
// `detail` is what the journal keeps when that is more than the agent is told.
export class CallFailure extends Error {
  kind: 'refused' | 'rejected' | 'timed out' | 'cancelled' | 'failed';
  detail?: string;
  constructor(kind: CallFailure['kind'], message: string, detail?: string) {
    super(message);
    this.kind = kind;
    this.detail = detail;
  }
}

export function periodText(seconds: number): string {
  const units: [number, string][] = [[86400, 'day'], [3600, 'hour'], [60, 'minute'], [1, 'second']];
  for (const [n, name] of units) {
    if (seconds % n === 0) {
      const k = seconds / n;
      return k === 1 ? name : `${k} ${name}s`;
    }
  }
  return `${seconds} seconds`;
}

// Checks 2 to 4 of R-1. Returns the arguments with fixed values added. Of a session these are the
// values of one step: the restriction by schema is about what `start` takes, and the one by code
// sees which step it is (HA-28).
export async function check(tool: Tool, label: string, args: Record<string, unknown>, step?: string): Promise<Record<string, unknown>> {
  if (tool.rule_schema && (step ?? 'start') === 'start') {
    const fixed = fixedValues(tool.rule_schema);
    for (const [k, v] of Object.entries(fixed)) {
      if (k in args && JSON.stringify(args[k]) !== JSON.stringify(v)) {
        throw new CallFailure('refused', `Refused: '${k}' has a fixed value and cannot be set.`);
      }
    }
    args = { ...args, ...fixed };
    const validate = validatorOf(tool.rule_schema);
    if (!validate(args)) {
      throw new CallFailure('refused', `Refused: the arguments are outside what is allowed for ${label}: ${describeErrors(validate.errors)}.`);
    }
  }
  if (tool.rule_code?.trim()) {
    const r = await runCode('restriction', tool.rule_code, LIMITS.restriction, { tool: tool.name, arguments: args, ...(step !== undefined && { step }) });
    if (!r.ok) throw new CallFailure('refused', `Refused: the restriction code of ${label} failed (${r.error}).`);
    if (r.value === null || r.value === undefined || r.value === true) { /* allowed */ }
    else if (typeof r.value === 'string') throw new CallFailure('refused', r.value);
    else throw new CallFailure('refused', `Refused: the restriction of ${label} does not allow this call.`);
  }
  if (tool.rate_count && tool.rate_period_s) {
    const now = Date.now();
    const since = now - tool.rate_period_s * 1000;
    run('DELETE FROM rate_hits WHERE tool_id = ? AND at <= ?', tool.id, since);
    const used = get<{ n: number }>('SELECT COUNT(*) AS n FROM rate_hits WHERE tool_id = ?', tool.id)!.n;
    if (used >= tool.rate_count) {
      const oldest = get<{ at: number }>('SELECT MIN(at) AS at FROM rate_hits WHERE tool_id = ?', tool.id)!.at;
      const wait = Math.max(1, Math.ceil((oldest + tool.rate_period_s * 1000 - now) / 1000));
      throw new CallFailure('refused', `Refused: ${label} is limited to ${tool.rate_count} calls per ${periodText(tool.rate_period_s)}. Try again in ${wait} s.`);
    }
    run('INSERT INTO rate_hits (tool_id, at) VALUES (?, ?)', tool.id, now);
  }
  return args;
}

// The arguments as the journal keeps them (J-1): whole, or cut when an agent sent very long ones.
function kept(args: unknown): string {
  const text = JSON.stringify(args ?? {});
  const short = cut(text);
  return short === text ? text : JSON.stringify(short);
}

export function journalStart(ctx: CallContext, connection: string | null, tool: string, args: unknown, code?: string): number {
  return run(
    `INSERT INTO journal (at, parent_id, endpoint, key_label, connection, tool, arguments, code, outcome) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'running')`,
    Date.now(), ctx.parentId ?? null, ctx.endpoint, ctx.keyLabel, connection, tool, kept(args), code === undefined ? null : cut(code),
  ).id;
}

export function journalEnd(id: number, started: number, outcome: string, reason?: string, args?: unknown): void {
  run(
    `UPDATE journal SET outcome = ?, reason = ?, duration_ms = ?, arguments = COALESCE(?, arguments) WHERE id = ?`,
    outcome, reason === undefined ? null : cut(reason), Date.now() - started, args === undefined ? null : kept(args), id,
  );
}

export const cancelled = () => new CallFailure('cancelled', 'Cancelled: the caller stopped waiting.');

// Check 5 of R-1: fails unless the call is approved.
export async function approved(label: string, request: ApprovalRequest, functionId: number | null, journalId: number, signal: AbortSignal): Promise<void> {
  run('UPDATE journal SET arguments = ? WHERE id = ?', kept(request.arguments), journalId);
  const how = await requestApproval(request, functionId, journalId, signal).ended;
  if (how === 'rejected') throw new CallFailure('rejected', `Rejected: the call of ${label} was not approved.`);
  if (how === 'timed out') throw new CallFailure('timed out', `Timed out: nobody approved the call of ${label} in time.`);
  if (how === 'cancelled') throw cancelled();
}

// Passes a call that went through the checks to the server of its connection.
async function callServer(tool: Tool, label: string, args: Record<string, unknown>, signal: AbortSignal): Promise<CallToolResult> {
  const server = runners.of(tool.connection_id);
  try {
    return await server.use((client) => {
      // Starting the server reads its tools again (TL-1): a definition that changed just now is not called (TL-5, TL-6).
      const current = get('SELECT * FROM tools WHERE id = ?', tool.id);
      if (!current || !isAvailable(parseTool(current))) {
        throw new CallFailure('refused', `Refused: ${label} is not available: its server now reports a definition the admin has not confirmed.`);
      }
      return client.callTool({ name: tool.name, arguments: args }, undefined, { signal, timeout: 3_600_000 }) as Promise<CallToolResult>;
    });
  } catch (e: any) {
    if (e instanceof CallFailure) throw e;
    if (signal.aborted) throw cancelled();
    if (e instanceof StartError) {
      throw new CallFailure('failed', `Failed: the server of ${label} could not be started. The admin can see why on the connection's page.`, e.message);
    }
    if (e instanceof UnauthorizedError) {
      // OA-4: access could not be renewed; the connection asks for sign-in again.
      const reason = 'Access to the remote server could not be renewed. The admin has to sign in again on the connection page.';
      run('UPDATE connections SET error = ? WHERE id = ?', reason, tool.connection_id);
      await server.stop();
      throw new CallFailure('failed', `Failed: ${reason}`);
    }
    // TL-1: a remote server that no longer knows the session says so with status 404; the next call opens a new one.
    if (e instanceof StreamableHTTPError && e.code === 404) await server.stop();
    throw new CallFailure('failed', `Failed: the server of ${label} reported an error: ${scrub(String(e?.message ?? e), tool.connection_id)}`);
  }
}

// Calls `toolId` as `label` (its name on the endpoint). Throws CallFailure; a tool error is a result with isError.
export async function callTool(ctx: CallContext, toolId: number, label: string, given: Record<string, unknown>): Promise<CallToolResult> {
  const started = Date.now();
  const row = get(
    `SELECT t.*, c.name AS connection_name, c.server_id, c.agent_id, c.approval_function_id
     FROM tools t JOIN connections c ON c.id = t.connection_id WHERE t.id = ?`, toolId);
  if (row.agent_id !== null) return callAgentTool(ctx, { toolId, agentId: row.agent_id, connection: row.connection_name, approver: row.approval_function_id }, label, given);
  const tool = parseTool(row);
  // A tool of the hub itself is an operation (AD-9). The journal and an approval request show its
  // arguments with secret values masked (CON-2).
  const own = row.server_id === null;
  const shown = (a: Record<string, unknown>) => (own ? shownArguments(tool.name, a) : a);
  const jid = journalStart(ctx, row.connection_name, tool.name, shown(given));
  let args = given;
  try {
    if (!isAvailable(tool)) throw new CallFailure('refused', `Refused: ${label} is not available.`);
    args = await check(tool, label, given);
    if (tool.approval) await approved(label, { endpoint: ctx.endpoint, key: ctx.keyLabel, connection: row.connection_name, tool: tool.name, arguments: shown(args) }, row.approval_function_id, jid, ctx.signal);
    if (ctx.signal.aborted) throw cancelled();
    const result = own ? await callHubTool(tool.name, args) : await callServer(tool, label, args, ctx.signal);
    const text = result.isError ? (result.content ?? []).map((c: any) => (c.type === 'text' ? c.text : '')).join('\n').slice(0, 2000) : undefined;
    journalEnd(jid, started, result.isError ? 'tool error' : 'ok', text, shown(args));
    return result;
  } catch (e: any) {
    const failure = e instanceof CallFailure ? e : new CallFailure('failed', `Failed: ${e?.message ?? e}`);
    journalEnd(jid, started, failure.kind, failure.detail ?? failure.message, shown(args));
    throw failure;
  }
}
