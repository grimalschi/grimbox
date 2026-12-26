// Every call of a tool passes the checks of its slot (SL-6) and is recorded in the journal (J-1).
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { UnauthorizedError } from '@modelcontextprotocol/sdk/client/auth.js';
import { StreamableHTTPError } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { CallFailure, approved, cancelled, checkLimit, fitting, type CallContext } from './checks.ts';
import { getBox, getConnection, run, type Connection } from './db.ts';
import { callHubTool, shownArguments } from './hub-slot.ts';
import { journalEnd, journalStart, type What } from './journal.ts';
import { HUB_SLOT } from './operations/registry.ts';
import { runners, scrub, scrubAll, StartError } from './runtime.ts';
import { callAnswering } from './sessions.ts';
import { shownBy, slotOf } from './slots.ts';

type Values = Record<string, unknown>;

// How many calls of a server go on at the same time. One that calls itself over others would never end.
const AT_ONCE = 100;
const goingOn = new Map<number, number>();

// Passes a call that went through the checks to the server of its connection.
async function callServer(id: number, name: string, label: string, args: Values, signal: AbortSignal): Promise<CallToolResult> {
  const server = runners.of(id);
  const others = goingOn.get(id) ?? 0;
  if (others >= AT_ONCE) throw new CallFailure('failed', `Failed: ${AT_ONCE} calls wait for the server of ${label} already. Try again later.`);
  goingOn.set(id, others + 1);
  try {
    return await server.use((client) => {
      // Starting the server reads its tools again, and it may have this one no more.
      if (!shownBy(getConnection(id)!).some((tool) => tool.name === name)) throw new CallFailure('refused', `Refused: ${label} is not available: its server does not have it any more as the slot shows it.`);
      return client.callTool({ name, arguments: args }, undefined, { signal, timeout: 3_600_000 }) as Promise<CallToolResult>;
    });
  } catch (e: any) {
    if (e instanceof CallFailure) throw e;
    if (signal.aborted) throw cancelled();
    if (e instanceof StartError) throw new CallFailure('failed', `Failed: the server of ${label} could not be started. The admin can see why with the connection.`, e.message);
    if (e instanceof UnauthorizedError) {
      // Access could not be renewed (CN-9); the connection asks for sign-in again.
      const reason = 'Access to the remote server could not be renewed. The admin has to sign in again with the connection.';
      run('UPDATE connections SET error = ? WHERE id = ?', reason, id);
      await server.stop();
      throw new CallFailure('failed', `Failed: ${reason}`);
    }
    // A remote server that no longer knows the session says so with status 404; the next call opens a new one.
    if (e instanceof StreamableHTTPError && e.code === 404) await server.stop();
    throw new CallFailure('failed', `Failed: the server of ${label} reported an error: ${scrub(String(e?.message ?? e), id)}`);
  } finally {
    goingOn.set(id, goingOn.get(id)! - 1);
  }
}

export const textOf = (r: CallToolResult) => (r.content ?? []).filter((c: any) => c.type === 'text').map((c: any) => c.text).join('\n');

// Calls a tool of a connection, which its caller knows as `label`. Throws CallFailure; a tool error is a result with
// isError.
export async function callTool(ctx: CallContext, connection: Connection, name: string, label: string, given: Values): Promise<CallToolResult> {
  const started = Date.now();
  const { id: connectionId } = connection;
  const slot = slotOf(connection);
  // A slot is called after itself and who has it: the name of a connection says nothing to anybody but whoever uses it.
  const what: What = slot ? { label: `${getBox(slot.box_id)!.name}: ${slot.name}`, boxId: slot.box_id, connectionId } : { label: HUB_SLOT, connectionId };
  if (slot && !slot.says?.server) return callAnswering(ctx, { connection, slot, what }, label, given);
  // A tool of the hub itself is an operation (AD-9), whose secret values nobody is shown.
  const shown = (args: Values) => (slot ? args : shownArguments(name, args));
  const jid = journalStart(ctx.caller, what, name, shown(given));
  let args = given;
  try {
    const tool = shownBy(connection).find((it) => it.name === name);
    if (!tool) throw new CallFailure('refused', `Refused: there is no tool named ${label} here.`);
    args = fitting(tool, label, given);
    checkLimit(tool, label, connectionId, jid);
    if (tool.rule.approval) await approved(label, { who: ctx.caller.label, slot: what.label, tool: name, arguments: shown(args) }, jid, ctx.signal, ctx.caller.boxId);
    if (ctx.signal.aborted) throw cancelled();
    const result = slot ? scrubAll(await callServer(connectionId, name, label, args, ctx.signal), connectionId) : await callHubTool(name, args, ctx.caller.boxId);
    journalEnd(jid, started, result.isError ? 'tool error' : 'ok', result.isError ? textOf(result).slice(0, 2000) : undefined, shown(args));
    return result;
  } catch (e: any) {
    const failure = e instanceof CallFailure ? e : new CallFailure('failed', `Failed: ${e?.message ?? e}`);
    journalEnd(jid, started, failure.kind, failure.detail ?? failure.message, shown(args));
    throw failure;
  }
}
