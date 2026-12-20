// Every tool call, from an agent or from code, passes the checks of R-1 and is journaled (J-1).
import { Ajv } from 'ajv';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { get, run, parseTool, isAvailable, getConnection, type Tool } from './db.ts';
import { fixedValues } from './tools.ts';
import { runner, StartError } from './runtime.ts';
import { runCode, LIMITS } from './sandbox.ts';
import { requestApproval } from './approvals.ts';

export type CallContext = {
  endpoint: string;
  keyLabel: string;
  parentId?: number;
  signal: AbortSignal;
};

// What the agent receives when a call does not go through. `kind` is also the journal outcome.
export class CallFailure extends Error {
  kind: 'refused' | 'rejected' | 'timed out' | 'cancelled' | 'failed';
  constructor(kind: CallFailure['kind'], message: string) {
    super(message);
    this.kind = kind;
  }
}

const ajv = new Ajv({ allErrors: true, strict: false });

function describeSchemaErrors(errors: any[]): string {
  return errors.map((e) => {
    const where = e.instancePath ? `'${e.instancePath.slice(1).replace(/\//g, '.')}'` : 'the arguments';
    let msg = `${where} ${e.message}`;
    if (e.keyword === 'additionalProperties') msg = `'${e.params.additionalProperty}' is not allowed`;
    if (e.keyword === 'enum') msg += `: ${e.params.allowedValues.map((v: unknown) => JSON.stringify(v)).join(', ')}`;
    if (e.keyword === 'const') msg += ` ${JSON.stringify(e.params.allowedValue)}`;
    return msg;
  }).join('; ');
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

// Checks 2 to 4 of R-1. Returns the arguments with fixed values added.
async function check(tool: Tool, label: string, args: Record<string, unknown>): Promise<Record<string, unknown>> {
  if (tool.rule_schema) {
    const fixed = fixedValues(tool.rule_schema);
    for (const [k, v] of Object.entries(fixed)) {
      if (k in args && JSON.stringify(args[k]) !== JSON.stringify(v)) {
        throw new CallFailure('refused', `Refused: '${k}' is fixed to ${JSON.stringify(v)} and cannot be changed.`);
      }
    }
    args = { ...args, ...fixed };
    let validate;
    try { validate = ajv.compile(tool.rule_schema); } catch (e: any) {
      throw new CallFailure('refused', `Refused: the restriction of ${label} is not a valid schema.`);
    }
    if (!validate(args)) {
      throw new CallFailure('refused', `Refused: the arguments are outside what is allowed for ${label}: ${describeSchemaErrors(validate.errors ?? [])}.`);
    }
  }
  if (tool.rule_code?.trim()) {
    const r = await runCode(tool.rule_code, LIMITS.restriction, { tool: tool.name, arguments: args });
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

export function journalStart(ctx: CallContext, connection: string | null, tool: string, args: unknown, code?: string): number {
  return run(
    `INSERT INTO journal (at, parent_id, endpoint, key_label, connection, tool, arguments, code, outcome) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'running')`,
    Date.now(), ctx.parentId ?? null, ctx.endpoint, ctx.keyLabel, connection, tool, JSON.stringify(args ?? {}), code ?? null,
  ).id;
}

export function journalEnd(id: number, started: number, outcome: string, reason?: string, args?: unknown): void {
  run(
    `UPDATE journal SET outcome = ?, reason = ?, duration_ms = ?, arguments = COALESCE(?, arguments) WHERE id = ?`,
    outcome, reason ?? null, Date.now() - started, args === undefined ? null : JSON.stringify(args), id,
  );
}

// Calls `toolId` as `label` (its name on the endpoint). Throws CallFailure; a tool error is a result with isError.
export async function callTool(ctx: CallContext, toolId: number, label: string, args: Record<string, unknown>): Promise<CallToolResult> {
  const started = Date.now();
  const row = get('SELECT t.*, c.name AS connection_name FROM tools t JOIN connections c ON c.id = t.connection_id WHERE t.id = ?', toolId);
  const tool = parseTool(row);
  const connectionName: string = row.connection_name;
  const jid = journalStart(ctx, connectionName, tool.name, args);
  try {
    if (!isAvailable(tool)) throw new CallFailure('refused', `Refused: ${label} is not available.`);
    args = await check(tool, label, args);
    if (tool.approval) {
      run('UPDATE journal SET arguments = ? WHERE id = ?', JSON.stringify(args), jid);
      const how = await requestApproval({ endpoint: ctx.endpoint, key: ctx.keyLabel, connection: connectionName, tool: tool.name, arguments: args }, jid, ctx.signal);
      if (how === 'rejected') throw new CallFailure('rejected', `Rejected: the call of ${label} was not approved.`);
      if (how === 'timed out') throw new CallFailure('timed out', `Timed out: nobody approved the call of ${label} in time.`);
      if (how === 'cancelled') throw new CallFailure('cancelled', 'Cancelled: the caller stopped waiting.');
    }
    if (ctx.signal.aborted) throw new CallFailure('cancelled', 'Cancelled: the caller stopped waiting.');
    let result: CallToolResult;
    try {
      result = await runner(tool.connection_id).use((client) =>
        client.callTool({ name: tool.name, arguments: args }, undefined, { signal: ctx.signal, timeout: 3_600_000, resetTimeoutOnProgress: true }) as Promise<CallToolResult>);
    } catch (e: any) {
      if (ctx.signal.aborted) throw new CallFailure('cancelled', 'Cancelled: the caller stopped waiting.');
      if (e instanceof StartError) {
        journalEnd(jid, started, 'failed', e.message, args);
        throw new CallFailure('failed', `Failed: the server of ${label} could not be started. The admin can see why on the connection's page.`);
      }
      if (getConnection(tool.connection_id)?.oauth.authorization_url) {
        // OA-4: access could not be renewed; the connection now asks for sign-in again.
        const reason = 'Access to the remote server could not be renewed. The admin has to sign in again on the connection page.';
        run('UPDATE connections SET error = ? WHERE id = ?', reason, tool.connection_id);
        await runner(tool.connection_id).stop();
        journalEnd(jid, started, 'failed', reason, args);
        throw new CallFailure('failed', `Failed: ${reason}`);
      }
      journalEnd(jid, started, 'failed', String(e?.message ?? e), args);
      throw new CallFailure('failed', `Failed: the server of ${label} reported an error: ${e?.message ?? e}`);
    }
    const text = result.isError ? (result.content ?? []).map((c: any) => (c.type === 'text' ? c.text : '')).join('\n').slice(0, 2000) : undefined;
    journalEnd(jid, started, result.isError ? 'tool error' : 'ok', text, args);
    return result;
  } catch (e: any) {
    const f = e instanceof CallFailure ? e : new CallFailure('failed', `Failed: ${e?.message ?? e}`);
    const current = get<{ outcome: string }>('SELECT outcome FROM journal WHERE id = ?', jid);
    if (current?.outcome === 'running') journalEnd(jid, started, f.kind, f.message, args);
    throw f;
  }
}
