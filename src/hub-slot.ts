// The hub's own slot (AD-9): its tools are the operations. There is no box that could say what of it is shown, so
// the admin chooses that for each connection to it.
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { isAskedBy } from './approvals.ts';
import { getOperation, callOperation, OpError } from './operations/registry.ts';
import './operations/all.ts';

type Values = Record<string, unknown>;

// The arguments of a call as the journal and an approval request may show them: secret values replaced by the mask.
export function shownArguments(name: string, args: Values): Values {
  const op = getOperation(name);
  if (!op?.redact) return args;
  // In input the operation refuses, a secret cannot be told from the rest: none of it is shown.
  return op.check(args) ? {} : op.redact(args) as Values;
}

// Calls the operation behind one of its tools for a box.
export async function callHubTool(name: string, args: Values, boxId?: number): Promise<CallToolResult> {
  const failed = (message: string): CallToolResult => ({ content: [{ type: 'text', text: message }], isError: true });
  if (name === 'approval_decide' && boxId !== undefined && isAskedBy(Number(args.id), boxId)) return failed('A box cannot decide about its own request.');
  try {
    const out = await callOperation(name, args);
    const result: CallToolResult = { content: [{ type: 'text', text: JSON.stringify(out) }] };
    if (out && typeof out === 'object' && !Array.isArray(out)) result.structuredContent = out as Values;
    return result;
  } catch (e) {
    if (e instanceof OpError) return failed(e.message);
    throw e;
  }
}
