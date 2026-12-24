// Endpoints: MCP servers at /mcp/<name> (section 9) and the eval_code tool (section 11).
import type http from 'node:http';
import crypto from 'node:crypto';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { CallToolRequestSchema, ListToolsRequestSchema, isInitializeRequest, type CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { config } from './config.ts';
import { all, get, run, parseTool, isAvailable, type Tool } from './db.ts';
import { sessionTool } from './sessions.ts';
import { agentSchema } from './tools.ts';
import { callTool, CallFailure, journalStart, journalEnd, type CallContext } from './calls.ts';
import { runCode, LIMITS, toJson, pythonError, kwargsOf } from './sandbox.ts';
import { readJson, LARGE_BODY } from './http.ts';

export type Exposed = { name: string; tool: Tool; connection: string };

// Every tool of the attached connections under its endpoint name, available or not, in the order
// in which the hub learnt of them.
export function allEndpointTools(endpointId: number): Exposed[] {
  const rows = all(
    `SELECT t.*, a.prefix, c.name AS connection_name FROM attachments a
     JOIN connections c ON c.id = a.connection_id
     JOIN tools t ON t.connection_id = a.connection_id
     WHERE a.endpoint_id = ? ORDER BY t.id`, endpointId);
  return rows.map((r) => ({ name: r.prefix + r.name, tool: parseTool(r), connection: r.connection_name }));
}

// EP-3: a name that several tools of an endpoint share belongs to the one the hub learnt of first.
export function nameOwners(tools: Exposed[]): Map<string, Exposed> {
  const owners = new Map<string, Exposed>();
  for (const e of tools) if (!e.tool.missing && !owners.has(e.name)) owners.set(e.name, e);
  return owners;
}

// What agents get (EP-2): the tools that pass check 1 and own their name.
export function endpointTools(endpointId: number): Exposed[] {
  const tools = allEndpointTools(endpointId);
  const owners = nameOwners(tools);
  return tools.filter((e) => isAvailable(e.tool) && owners.get(e.name) === e);
}

// CODE-3: a character Python does not allow in a name becomes `_`.
function pythonName(name: string): string {
  const n = name.replace(/[^A-Za-z0-9_]/g, '_');
  return /^[0-9]/.test(n) ? `_${n}` : n;
}

const EVAL_CALLS = 50;

function evalCodeDefinition(tools: Exposed[]): any {
  const takes = ({ tool }: Exposed) => (tool.definition.agent?.session ? sessionTool('', {}).inputSchema : agentSchema(tool));
  const list = tools.map((t) => `${pythonName(t.name)}(${Object.keys(takes(t)?.properties ?? {}).map((p) => `${p}=...`).join(', ')})`);
  return {
    name: 'eval_code',
    description:
      'Runs Python code in a sandbox. Every tool of this endpoint is an async function called with keyword arguments ' +
      'and awaited, for example `r = await some_tool(arg="value")`. A tool returns its structured result, else its text ' +
      '(parsed as JSON when possible). A refused or rejected call raises PermissionError, an approval nobody decided ' +
      'raises TimeoutError, a tool error raises RuntimeError. What the code returns with `return`, or else the value of ' +
      'its last expression, comes back as `result`, and what it printed as `printed`. No network access; at most ' +
      `${EVAL_CALLS} tool calls; ${LIMITS.eval.seconds} seconds of running time.` +
      (list.length ? `\n\nFunctions: ${list.join(', ')}` : ''),
    inputSchema: {
      type: 'object',
      properties: { code: { type: 'string', description: 'Python source code' } },
      required: ['code'],
    },
  };
}

const textOf = (r: CallToolResult) => (r.content ?? []).filter((c: any) => c.type === 'text').map((c: any) => c.text).join('\n');

// CODE-4: what a tool returns to code.
function valueForCode(r: CallToolResult): unknown {
  if (r.structuredContent !== undefined) return r.structuredContent;
  const text = textOf(r);
  try { return JSON.parse(text); } catch { return text; }
}

async function evalCode(ctx: CallContext, endpointId: number, code: string): Promise<CallToolResult> {
  const started = Date.now();
  const jid = journalStart(ctx, null, 'eval_code', {}, code);
  try {
    return await runEval(ctx, endpointId, code, jid, started);
  } catch (e: any) {
    journalEnd(jid, started, 'failed', String(e?.message ?? e));
    throw e;
  }
}

async function runEval(ctx: CallContext, endpointId: number, code: string, jid: number, started: number): Promise<CallToolResult> {
  let calls = 0;
  const functions: Record<string, (...a: unknown[]) => Promise<unknown>> = {};
  for (const t of endpointTools(endpointId)) {
    functions[pythonName(t.name)] = async (...raw: unknown[]) => {
      const [positional, keywords] = kwargsOf(raw);
      if (positional.length) throw pythonError('TypeError', `${pythonName(t.name)}() takes keyword arguments only`);
      if (++calls > EVAL_CALLS) throw pythonError('PermissionError', `eval_code may make at most ${EVAL_CALLS} tool calls`);
      try {
        const r = await callTool({ ...ctx, parentId: jid }, t.tool.id, t.name, toJson(keywords) as Record<string, unknown>);
        if (r.isError) throw pythonError('RuntimeError', textOf(r) || 'The tool reported an error.');
        return valueForCode(r);
      } catch (e) {
        if (!(e instanceof CallFailure)) throw e;
        if (e.kind === 'refused' || e.kind === 'rejected') throw pythonError('PermissionError', e.message);
        if (e.kind === 'timed out') throw pythonError('TimeoutError', e.message);
        throw pythonError('RuntimeError', e.message);
      }
    };
  }
  const r = await runCode('eval', code, LIMITS.eval, {}, functions);
  if (r.ok) {
    const out = { result: toJson(r.value), printed: r.output };
    journalEnd(jid, started, 'ok');
    return { content: [{ type: 'text', text: JSON.stringify(out) }], structuredContent: out };
  }
  journalEnd(jid, started, 'code error', r.error);
  return { content: [{ type: 'text', text: r.output ? `${r.error}\n\nPrinted:\n${r.output}` : r.error }], isError: true };
}

// ---------- authentication (EP-4, EP-5) ----------

// Who calls: the label the journal shows, what tells this caller's requests from another's, and how
// many agents have called each other before it (HA-28).
export type Caller = { label: string; credential: string; depth?: number };

// What the caller proves itself with.
export const bearer = (req: http.IncomingMessage) => /^Bearer\s+(\S+)$/i.exec(req.headers.authorization ?? '')?.[1];

function authenticate(req: http.IncomingMessage, endpointId: number): Caller | undefined {
  const token = bearer(req);
  if (!token) return undefined;
  const key = get<{ id: number; label: string }>('SELECT id, label FROM keys WHERE key = ? AND endpoint_id = ?', token, endpointId);
  if (key) {
    run('UPDATE keys SET last_used_at = ? WHERE id = ?', Date.now(), key.id);
    return { label: key.label, credential: `key:${key.id}` };
  }
  const grant = get<{ id: number; name: string }>(
    `SELECT g.id, c.name FROM oauth_tokens t JOIN oauth_grants g ON g.id = t.grant_id JOIN oauth_clients c ON c.client_id = g.client_id
     WHERE t.token = ? AND t.kind = 'access' AND g.endpoint_id = ? AND t.expires_at > ?`, token, endpointId, Date.now());
  if (!grant) return undefined;
  run('UPDATE oauth_grants SET last_used_at = ? WHERE id = ?', Date.now(), grant.id);
  return { label: `OAuth: ${grant.name}`, credential: `grant:${grant.id}` };
}

function jsonError(res: http.ServerResponse, status: number, message: string, headers: Record<string, string> = {}): void {
  res.writeHead(status, { 'Content-Type': 'application/json', ...headers });
  res.end(JSON.stringify({ jsonrpc: '2.0', error: { code: -32000, message }, id: null }));
}

// ---------- calls in progress (AP-7, EP-8) ----------

// An endpoint keeps no session, so a cancellation arrives in another HTTP request than the call it
// cancels. The two are matched by the caller and the identifier of the request. What tells callers
// apart is the Mcp-Session-Id the hub hands out at initialization and never checks, so that it
// survives a restart; two agents with the same key each get their own.
const inProgress = new Map<string, AbortController>();

const callKey = (endpointId: number, caller: string, requestId: unknown) => `${endpointId} ${caller} ${JSON.stringify(requestId)}`;

const isCancellation = (m: any) => m && typeof m === 'object' && m.method === 'notifications/cancelled';

// How often a waiting call tells an agent that asked for progress that it is still in progress (AP-5).
const PROGRESS_MS = 15_000;

function mcpServer(endpoint: Endpoint, who: Caller, caller: string, gone: AbortSignal): Server {
  const server = new Server({ name: `grimbox ${endpoint.name}`, version: '1.0.0' }, { capabilities: { tools: {} } });
  const evalOn = () => !!get<{ eval_code: number }>('SELECT eval_code FROM endpoints WHERE id = ?', endpoint.id)?.eval_code;
  server.setRequestHandler(ListToolsRequestSchema, async () => {
    const offered = endpointTools(endpoint.id);
    const tools: any[] = offered.map((e) => {
      const d = e.tool.definition;
      const t: any = { name: e.name, inputSchema: agentSchema(e.tool) };
      if (d.title !== undefined) t.title = d.title;
      if (d.description !== undefined) t.description = d.description;
      // MCP takes only objects here. What else a tool of an agent gives is text to callers.
      if (d.outputSchema?.type === 'object') t.outputSchema = d.outputSchema;
      if (d.annotations !== undefined) t.annotations = d.annotations;
      if (!d.agent?.session) return t;
      // What a session returns at its end is not what each of its answers is.
      delete t.outputSchema;
      return { ...t, ...sessionTool(d.description ?? '', t.inputSchema) };
    });
    if (evalOn()) tools.push(evalCodeDefinition(offered));
    return { tools };
  });
  server.setRequestHandler(CallToolRequestSchema, async (request, extra) => {
    // AP-7: the agent stops waiting by cancelling the request or by closing its HTTP request.
    const cancel = new AbortController();
    const key = callKey(endpoint.id, caller, extra.requestId);
    inProgress.set(key, cancel);
    const progressToken = request.params._meta?.progressToken;
    let ticks = 0;
    const progress = progressToken === undefined ? undefined : setInterval(() => {
      extra.sendNotification({ method: 'notifications/progress', params: { progressToken, progress: ++ticks, message: 'The call is in progress.' } }).catch(() => {});
    }, PROGRESS_MS);
    try {
      const ctx: CallContext = { endpoint: endpoint.name, keyLabel: who.label, credential: who.credential, depth: who.depth, signal: AbortSignal.any([extra.signal, gone, cancel.signal]) };
      const args = (request.params.arguments ?? {}) as Record<string, unknown>;
      // J-1: a call the hub refuses before it reaches a tool is recorded too.
      const refuse = (message: string): CallToolResult => {
        journalEnd(journalStart(ctx, null, request.params.name, args), Date.now(), 'refused', message);
        return { content: [{ type: 'text', text: message }], isError: true };
      };
      if (request.params.name === 'eval_code' && evalOn()) {
        if (typeof args.code !== 'string') return refuse("Refused: 'code' must be a text.");
        return await evalCode(ctx, endpoint.id, args.code);
      }
      const named = (e: Exposed) => e.name === request.params.name;
      const target = endpointTools(endpoint.id).find(named) ?? allEndpointTools(endpoint.id).find(named);
      if (!target) return refuse(`Refused: there is no tool named ${request.params.name} on this endpoint.`);
      try {
        return await callTool(ctx, target.tool.id, target.name, args);
      } catch (e) {
        if (e instanceof CallFailure) return { content: [{ type: 'text', text: e.message }], isError: true };
        throw e;
      }
    } finally {
      clearInterval(progress);
      if (inProgress.get(key) === cancel) inProgress.delete(key);
    }
  });
  return server;
}

type Endpoint = { id: number; name: string; enabled: number };

// A request to the address of an endpoint (EP-1).
export async function handleEndpoint(req: http.IncomingMessage, res: http.ServerResponse, name: string): Promise<void> {
  const endpoint = get<Endpoint>('SELECT * FROM endpoints WHERE name = ?', name);
  if (!endpoint) return jsonError(res, 404, 'There is no such endpoint.');
  const who = authenticate(req, endpoint.id);
  if (!who) {
    return jsonError(res, 401, 'A key or an OAuth access token for this endpoint is required.', {
      'WWW-Authenticate': `Bearer resource_metadata="${config.publicUrl}/.well-known/oauth-protected-resource/mcp/${endpoint.name}"`,
    });
  }
  return serveEndpoint(req, res, endpoint, who);
}

// A request of a hosted agent, which the hub knows without a key (HA-15).
export async function handleOwnEndpoint(req: http.IncomingMessage, res: http.ServerResponse, endpointId: number, who: Caller | undefined): Promise<void> {
  const endpoint = get<Endpoint>('SELECT * FROM endpoints WHERE id = ?', endpointId);
  if (!endpoint || !who) return jsonError(res, 403, 'This agent has no such endpoint.');
  return serveEndpoint(req, res, endpoint, who);
}

// A call of a program in a container of an agent, by the command `hub` (HA-29): the name of a tool of
// one of these endpoints, or of one of its `own`, and its arguments as JSON. The answer is text for
// the program.
export async function callFromAgent(res: http.ServerResponse, endpointIds: number[], own: Tool[] | undefined, who: Caller, name: string, text: string): Promise<{ ok: boolean; answer: string }> {
  const offered = endpointIds.map((id) => ({ endpoint: get<Endpoint>('SELECT * FROM endpoints WHERE id = ?', id)!, tool: endpointTools(id).find((e) => e.name === name)?.tool }))
    .find(({ endpoint, tool }) => endpoint.enabled && tool);
  const tool = offered?.tool ?? own?.find((t) => t.name === name);
  if (!tool) return { ok: false, answer: `Refused: there is no tool named ${name || '(none)'} on the endpoints of this agent${own ? ' or in its folder tools' : ''}.` };
  let args: unknown;
  try { args = JSON.parse(text); } catch { /* told below */ }
  if (!args || typeof args !== 'object' || Array.isArray(args)) return { ok: false, answer: 'Refused: the arguments have to be a JSON object.' };
  const gone = new AbortController();
  res.on('close', () => { if (!res.writableFinished) gone.abort(); });
  try {
    const ctx: CallContext = { endpoint: offered?.endpoint.name ?? '', keyLabel: who.label, credential: who.credential, depth: who.depth, isTrial: !offered, signal: gone.signal };
    const r = await callTool(ctx, tool.id, name, args as Record<string, unknown>);
    return { ok: !r.isError, answer: r.structuredContent ? JSON.stringify(r.structuredContent) : textOf(r) };
  } catch (e) {
    if (e instanceof CallFailure) return { ok: false, answer: e.message };
    throw e;
  }
}

async function serveEndpoint(req: http.IncomingMessage, res: http.ServerResponse, endpoint: Endpoint, who: Caller): Promise<void> {
  if (!endpoint.enabled) return jsonError(res, 403, 'This endpoint is turned off.');
  // The hub pushes nothing by itself and keeps no session to end.
  if (req.method !== 'POST') return jsonError(res, 405, 'This endpoint answers POST requests only.', { Allow: 'POST' });
  // The request is read only now that the hub knows who sent it.
  const body = await readJson(req, LARGE_BODY);
  if (body === undefined) return jsonError(res, 400, 'The request is empty.');

  let caller = typeof req.headers['mcp-session-id'] === 'string' ? req.headers['mcp-session-id'] : who.credential;
  if (isInitializeRequest(body)) {
    caller = crypto.randomUUID();
    res.setHeader('Mcp-Session-Id', caller);
  }
  const messages = Array.isArray(body) ? body : [body];
  if (messages.length && messages.every(isCancellation)) {
    for (const m of messages) inProgress.get(callKey(endpoint.id, caller, m.params?.requestId))?.abort();
    res.writeHead(202);
    res.end();
    return;
  }

  const gone = new AbortController();
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
  const server = mcpServer(endpoint, who, caller, gone.signal);
  res.on('close', () => {
    if (!res.writableFinished) gone.abort();
    transport.close().catch(() => {});
    server.close().catch(() => {});
  });
  await server.connect(transport);
  await transport.handleRequest(req, res, body);
}
