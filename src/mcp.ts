// What a box is connected to, as it finds it: an MCP server for each slot (CN-2), and the same tools for its programs
// with `hub call` (HB-3).
import crypto from 'node:crypto';
import type http from 'node:http';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { CallToolRequestSchema, ListToolsRequestSchema, isInitializeRequest, type CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { callTool, textOf } from './calls.ts';
import { CallFailure, type CallContext, type Caller } from './checks.ts';
import { readJson, LARGE_BODY, sendJson } from './http.ts';
import { sessionTool } from './sessions.ts';
import { shownBy, slotOf, takenBy, type Connected } from './slots.ts';

// The tools of a connection as MCP has them. What a session returns at its end is not what each of its answers is.
function definitionsOf({ connection }: Connected): any[] {
  const isSession = slotOf(connection)?.says?.asks?.session;
  return shownBy(connection).map((tool) => {
    const { outputSchema, description, ...its } = tool.definition;
    if (isSession) return { ...its, ...sessionTool(description ?? '', takenBy(tool)) };
    // MCP takes only objects as a result. What else a slot answers is text to callers.
    return { ...its, ...(description !== undefined && { description }), inputSchema: takenBy(tool), ...(outputSchema?.type === 'object' && { outputSchema }) };
  });
}

// ---------- calls in progress (AP-4) ----------

// A cancellation arrives in another HTTP request than the call it cancels. The two are matched by the connection, the
// client and the number of the request. Claude in several chats of a box numbers its requests alike in each, so every
// client is given an identifier at its beginning. The hub keeps none of them, and they survive its restart.
const inProgress = new Map<string, AbortController>();
type Client = { caller: Caller; id: string };
const keyOf = ({ connection }: Connected, { caller, id }: Client, requestId: unknown) => `${caller.credential} ${id} ${connection.id} ${JSON.stringify(requestId)}`;
const isCancellation = (m: any) => m && typeof m === 'object' && m.method === 'notifications/cancelled';

// How often a waiting call tells a caller that asked for progress that it is still in progress.
const PROGRESS_MS = 15_000;

function serverFor(it: Connected, client: Client, gone: AbortSignal): Server {
  const { connection } = it;
  const { caller } = client;
  const server = new Server({ name: connection.name, version: '1.0.0' }, { capabilities: { tools: {} }, instructions: `${it.title}. ${it.description}`.trim() });
  server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: definitionsOf(it) }));
  server.setRequestHandler(CallToolRequestSchema, async ({ params }, extra) => {
    // A caller stops waiting by cancelling the request or by closing its HTTP request.
    const cancel = new AbortController();
    const key = keyOf(it, client, extra.requestId);
    inProgress.set(key, cancel);
    const progressToken = params._meta?.progressToken;
    let ticks = 0;
    const progress = progressToken === undefined ? undefined : setInterval(() => {
      extra.sendNotification({ method: 'notifications/progress', params: { progressToken, progress: ++ticks, message: 'The call is in progress.' } }).catch(() => {});
    }, PROGRESS_MS);
    try {
      return await callTool({ caller, signal: AbortSignal.any([extra.signal, gone, cancel.signal]) }, connection, params.name, params.name, (params.arguments ?? {}) as Record<string, unknown>);
    } catch (e) {
      if (e instanceof CallFailure) return { content: [{ type: 'text', text: e.message }], isError: true };
      throw e;
    } finally {
      clearInterval(progress);
      if (inProgress.get(key) === cancel) inProgress.delete(key);
    }
  });
  return server;
}

const refuse = (res: http.ServerResponse, status: number, message: string) => sendJson(res, status, { jsonrpc: '2.0', error: { code: -32000, message }, id: null });

// A request of a box to one of its connections. The hub knows the box without a key.
export async function handleConnection(req: http.IncomingMessage, res: http.ServerResponse, it: Connected | undefined, caller: Caller | undefined): Promise<void> {
  if (!it || !caller) return refuse(res, 403, 'This box has no such connection, or the slot is not offered any more.');
  // The hub pushes nothing by itself and keeps no session to end.
  if (req.method !== 'POST') return refuse(res, 405, 'POST requests only.');
  const body = await readJson(req, LARGE_BODY);
  const messages = [body ?? []].flat();
  if (!messages.length) return refuse(res, 400, 'The request is empty.');
  const isNew = isInitializeRequest(body);
  const client = { caller, id: isNew ? crypto.randomUUID() : String(req.headers['mcp-session-id'] ?? '') };
  if (isNew) res.setHeader('Mcp-Session-Id', client.id);
  if (messages.every(isCancellation)) {
    for (const m of messages) inProgress.get(keyOf(it, client, m.params?.requestId))?.abort();
    return void res.writeHead(202).end();
  }
  const gone = new AbortController();
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
  const server = serverFor(it, client, gone.signal);
  res.on('close', () => {
    if (!res.writableFinished) gone.abort();
    transport.close().catch(() => {});
    server.close().catch(() => {});
  });
  await server.connect(transport);
  await transport.handleRequest(req, res, body);
}

// A call by the command `hub`: a tool, named <connection>.<tool>, and its arguments as JSON. The answer is text.
export async function callFromBox(res: http.ServerResponse, has: Connected[], caller: Caller, name: string, text: string): Promise<{ ok: boolean; answer: string }> {
  const no = (answer: string) => ({ ok: false, answer });
  const [, of, its] = /^([\w-]+)\.(.+)$/.exec(name) ?? [];
  const it = has.find(({ connection }) => connection.name === of);
  if (!it) return no(`Refused: there is no tool named ${name || '(none)'}. Say hub to see what you are connected to; a tool is named like payments.query.`);
  if (!shownBy(it.connection).some((tool) => tool.name === its)) return no(`Refused: ${of} has no tool ${its}. It has ${shownBy(it.connection).map((tool) => `${of}.${tool.name}`).join(', ') || 'none at the moment'}.`);
  let args: unknown;
  try { args = JSON.parse(text); } catch { /* told below */ }
  if (!args || typeof args !== 'object' || Array.isArray(args)) return no('Refused: the arguments have to be a JSON object.');
  const gone = new AbortController();
  res.on('close', () => { if (!res.writableFinished) gone.abort(); });
  const ctx: CallContext = { caller, signal: gone.signal };
  try {
    const r: CallToolResult = await callTool(ctx, it.connection, its, name, args as Record<string, unknown>);
    return { ok: !r.isError, answer: r.structuredContent ? JSON.stringify(r.structuredContent) : textOf(r) };
  } catch (e) {
    if (e instanceof CallFailure) return no(e.message);
    throw e;
  }
}
