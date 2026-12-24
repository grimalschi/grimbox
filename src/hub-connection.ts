// The hub as a connection (AD-9, AD-10): a connection named grimbox with no server behind it,
// whose tools are the operations. Agents administer the hub through it like through any other tools.
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { all, get, run, tx, type ToolDef } from './db.ts';
import { listOperations, getOperation, callOperation, OpError } from './operations/registry.ts';
import './operations/all.ts';

const NAME = 'grimbox';

// At start: the connection exists, and its tools are the operations as they are defined now. Their
// definitions need no confirmation, because the hub trusts its own. A new hub also gets the
// endpoint `admin` with this connection attached.
export function prepareHubConnection(): void {
  tx(() => {
    let own = get<{ id: number }>('SELECT id FROM connections WHERE server_id IS NULL AND agent_id IS NULL');
    const newHub = !own;
    own ??= { id: run('INSERT INTO connections (name, server_id, created_at) VALUES (?, NULL, ?)', NAME, Date.now()).id };
    const known = new Map(all<{ id: number; name: string }>('SELECT id, name FROM tools WHERE connection_id = ?', own.id).map((t) => [t.name, t.id]));
    for (const op of listOperations()) {
      const definition: ToolDef = { name: op.name, description: op.description, inputSchema: op.schema };
      const toolId = known.get(op.name);
      known.delete(op.name);
      if (toolId === undefined) {
        // What a newer version of the hub brings is off at first, like a new tool of any server
        // (TL-4): the admin may have chosen which operations an agent can call.
        run('INSERT INTO tools (connection_id, name, definition, confirmed, enabled) VALUES (?, ?, ?, 1, ?)', own.id, op.name, JSON.stringify(definition), newHub && !op.offByDefault ? 1 : 0);
      } else {
        run('UPDATE tools SET definition = ?, pending = NULL, confirmed = 1, missing = 0 WHERE id = ?', JSON.stringify(definition), toolId);
      }
    }
    for (const toolId of known.values()) run('DELETE FROM tools WHERE id = ?', toolId);
    if (newHub) {
      const endpoint = run(`INSERT INTO endpoints (name, created_at) VALUES ('admin', ?)`, Date.now()).id;
      run(`INSERT INTO attachments (endpoint_id, connection_id, prefix, position) VALUES (?, ?, '', 1)`, endpoint, own.id);
    }
  });
}

// The arguments of a call of one of the hub's tools as the journal and an approval request may
// show them: secret values replaced by the mask (CON-2).
export function shownArguments(tool: string, args: Record<string, unknown>): Record<string, unknown> {
  const op = getOperation(tool);
  if (!op?.redact) return args;
  // In input the operation refuses, a secret cannot be told from the rest: none of it is shown.
  return op.validate(args) ? op.redact(args) as Record<string, unknown> : {};
}

// Calls the operation behind one of the hub's tools.
export async function callHubTool(tool: string, args: Record<string, unknown>): Promise<CallToolResult> {
  try {
    const out = await callOperation(tool, args);
    const result: CallToolResult = { content: [{ type: 'text', text: JSON.stringify(out) }] };
    if (out && typeof out === 'object' && !Array.isArray(out)) result.structuredContent = out as Record<string, unknown>;
    return result;
  } catch (e) {
    if (e instanceof OpError) return { content: [{ type: 'text', text: e.message }], isError: true };
    throw e;
  }
}
