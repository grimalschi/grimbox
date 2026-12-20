// Endpoints: MCP servers at /mcp/<name> (section 9) and the eval_code tool (section 11).
import type http from 'node:http';
import crypto from 'node:crypto';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { CallToolRequestSchema, ListToolsRequestSchema, isInitializeRequest, type CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { config } from './config.ts';
import { all, get, run, parseTool, isAvailable, type Tool } from './db.ts';
import { agentSchema } from './tools.ts';
import { callTool, CallFailure, journalStart, journalEnd, type CallContext } from './calls.ts';
import { runCode, LIMITS, toJson, pythonError, kwargsOf } from './sandbox.ts';

export type Exposed = { name: string; tool: Tool; connection: string };

// Every tool of the attached connections under its endpoint name, available or not.
export function allEndpointTools(endpointId: number): Exposed[] {
  const rows = all(
    `SELECT t.*, a.prefix, c.name AS connection_name FROM attachments a
     JOIN connections c ON c.id = a.connection_id
     JOIN tools t ON t.connection_id = a.connection_id
     WHERE a.endpoint_id = ? ORDER BY a.position, t.name`, endpointId);
  return rows.map((r) => ({ name: r.prefix + r.name, tool: parseTool(r), connection: r.connection_name }));
}

// What agents get (EP-2): tools that pass check 1. A name taken twice keeps its first owner (EP-3).
export function endpointTools(endpointId: number): Exposed[] {
  const seen = new Set<string>();
  const out: Exposed[] = [];
  for (const e of allEndpointTools(endpointId)) {
    if (!isAvailable(e.tool) || seen.has(e.name)) continue;
    seen.add(e.name);
    out.push(e);
  }
  return out;
}

export function pythonName(name: string): string {
  const n = name.replace(/[^A-Za-z0-9_]/g, '_');
  return /^[0-9]/.test(n) ? `_${n}` : n;
}

function evalCodeDefinition(tools: Exposed[]): any {
  const list = tools.map((t) => `${pythonName(t.name)}(${Object.keys(agentSchema(t.tool)?.properties ?? {}).map((p) => `${p}=...`).join(', ')})`);
  return {
    name: 'eval_code',
    description:
      'Runs Python code in a sandbox. Every tool of this endpoint is an async function called with keyword arguments ' +
      'and awaited, for example `r = await some_tool(arg="value")`. A tool returns its structured result, else its text ' +
      '(parsed as JSON when possible). A refused or rejected call raises PermissionError, an approval nobody decided ' +
      'raises TimeoutError, a tool error raises RuntimeError. The value of the last expression is returned together ' +
      'with what the code printed. No network access; at most 50 tool calls; 30 seconds of running time.' +
      (list.length ? `\n\nFunctions: ${list.join(', ')}` : ''),
    inputSchema: {
      type: 'object',
      properties: { code: { type: 'string', description: 'Python source code' } },
      required: ['code'],
    },
  };
}

// CODE-4: what a tool returns to code.
function valueForCode(r: CallToolResult): unknown {
  if (r.structuredContent !== undefined) return r.structuredContent;
  const text = (r.content ?? []).filter((c: any) => c.type === 'text').map((c: any) => c.text).join('\n');
  try { return JSON.parse(text); } catch { return text; }
}

function errorText(r: CallToolResult): string {
  return (r.content ?? []).filter((c: any) => c.type === 'text').map((c: any) => c.text).join('\n') || 'The tool reported an error.';
}

async function evalCode(ctx: CallContext, endpointId: number, code: string): Promise<CallToolResult> {
  const started = Date.now();
  const jid = journalStart(ctx, null, 'eval_code', {}, code);
  const tools = endpointTools(endpointId);
  let calls = 0;
  const functions: Record<string, (...a: unknown[]) => Promise<unknown>> = {};
  for (const t of tools) {
    functions[pythonName(t.name)] = async (...raw: unknown[]) => {
      const [pos, kw] = kwargsOf(raw);
      if (pos.length) throw pythonError('TypeError', `${pythonName(t.name)}() takes keyword arguments only`);
      if (++calls > 50) throw pythonError('RuntimeError', 'eval_code may make at most 50 tool calls');
      try {
        const r = await callTool({ ...ctx, parentId: jid }, t.tool.id, t.name, toJson(kw) as Record<string, unknown>);
        if (r.isError) throw pythonError('RuntimeError', errorText(r));
        return valueForCode(r);
      } catch (e) {
        if (!(e instanceof CallFailure)) throw e;
        if (e.kind === 'refused' || e.kind === 'rejected') throw pythonError('PermissionError', e.message);
        if (e.kind === 'timed out') throw pythonError('TimeoutError', e.message);
        throw pythonError('RuntimeError', e.message);
      }
    };
  }
  const r = await runCode(code, LIMITS.eval, {}, functions);
  if (r.ok) {
    const out = { result: toJson(r.value), printed: r.output };
    journalEnd(jid, started, 'ok');
    return { content: [{ type: 'text', text: JSON.stringify(out) }], structuredContent: out };
  }
  journalEnd(jid, started, 'code error', r.error);
  return { content: [{ type: 'text', text: r.output ? `${r.error}\n\nPrinted:\n${r.output}` : r.error }], isError: true };
}

// ---------- authentication (EP-4, EP-5) ----------

function authenticate(req: http.IncomingMessage, endpointId: number): { label: string; token: string } | undefined {
  const m = /^Bearer\s+(\S+)$/i.exec(req.headers.authorization ?? '');
  if (!m) return undefined;
  const token = m[1];
  const key = get<{ id: number; label: string }>('SELECT id, label FROM keys WHERE key = ? AND endpoint_id = ?', token, endpointId);
  if (key) {
    run('UPDATE keys SET last_used_at = ? WHERE id = ?', Date.now(), key.id);
    return { label: key.label, token };
  }
  const grant = get<{ name: string }>(
    `SELECT c.name FROM oauth_tokens t JOIN oauth_clients c ON c.client_id = t.client_id
     WHERE t.token = ? AND t.kind = 'access' AND t.endpoint_id = ? AND t.expires_at > ?`, token, endpointId, Date.now());
  // An agent's refreshed token keeps its session: sessions are bound to the OAuth client, not the token.
  return grant ? { label: `OAuth: ${grant.name}`, token: `oauth:${grant.name}` } : undefined;
}

function jsonError(res: http.ServerResponse, status: number, message: string, headers: Record<string, string> = {}): void {
  res.writeHead(status, { 'Content-Type': 'application/json', ...headers });
  res.end(JSON.stringify({ jsonrpc: '2.0', error: { code: -32000, message }, id: null }));
}

// What each HTTP request tells the shared session handler: who calls, and when they stop waiting.
type RequestAuth = { token: string; clientId: string; scopes: string[]; extra: { label: string; gone: AbortSignal } };

function mcpServer(endpointId: number, endpointName: string): Server {
  const server = new Server({ name: `grimbox ${endpointName}`, version: '1.0.0' }, { capabilities: { tools: {} } });
  const evalOn = () => !!get<{ eval_code: number }>('SELECT eval_code FROM endpoints WHERE id = ?', endpointId)?.eval_code;
  server.setRequestHandler(ListToolsRequestSchema, async () => {
    const offered = endpointTools(endpointId);
    const tools: any[] = offered.map((e) => {
      const d = e.tool.definition;
      const t: any = { name: e.name, inputSchema: agentSchema(e.tool) };
      if (d.title !== undefined) t.title = d.title;
      if (d.description !== undefined) t.description = d.description;
      if (d.outputSchema !== undefined) t.outputSchema = d.outputSchema;
      if (d.annotations !== undefined) t.annotations = d.annotations;
      return t;
    });
    if (evalOn()) tools.push(evalCodeDefinition(offered));
    return { tools };
  });
  server.setRequestHandler(CallToolRequestSchema, async (request, extra) => {
    const auth = extra.authInfo as unknown as RequestAuth;
    // AP-7: the agent stops waiting by cancelling the request or by closing its HTTP request.
    const signal = AbortSignal.any([extra.signal, auth.extra.gone]);
    const ctx: CallContext = { endpoint: endpointName, keyLabel: auth.extra.label, signal };
    const args = (request.params.arguments ?? {}) as Record<string, unknown>;
    if (request.params.name === 'eval_code' && evalOn()) {
      if (typeof args.code !== 'string') return { content: [{ type: 'text', text: "Refused: 'code' must be a string." }], isError: true };
      return evalCode(ctx, endpointId, args.code);
    }
    const named = (e: Exposed) => e.name === request.params.name;
    const target = endpointTools(endpointId).find(named) ?? allEndpointTools(endpointId).find(named);
    if (!target) {
      const jid = journalStart(ctx, null, request.params.name, args);
      const msg = `Refused: there is no tool named ${request.params.name} on this endpoint.`;
      journalEnd(jid, Date.now(), 'refused', msg);
      return { content: [{ type: 'text', text: msg }], isError: true };
    }
    try {
      return await callTool(ctx, target.tool.id, target.name, args);
    } catch (e) {
      if (e instanceof CallFailure) return { content: [{ type: 'text', text: e.message }], isError: true };
      throw e;
    }
  });
  return server;
}

type Session = { transport: StreamableHTTPServerTransport; endpointId: number; credential: string; seen: number; active: number };
const sessions = new Map<string, Session>();

// Sessions nobody used for an hour are closed.
setInterval(() => {
  for (const [id, s] of sessions) {
    if (s.active === 0 && Date.now() - s.seen > 3600_000) { sessions.delete(id); s.transport.close().catch(() => {}); }
  }
}, 60_000).unref();

export async function handleEndpoint(req: http.IncomingMessage, res: http.ServerResponse, name: string, body: unknown): Promise<void> {
  const ep = get<{ id: number; name: string; enabled: number }>('SELECT * FROM endpoints WHERE name = ?', name);
  if (!ep) return jsonError(res, 404, 'There is no such endpoint.');
  const who = authenticate(req, ep.id);
  if (!who) {
    return jsonError(res, 401, 'A key or an OAuth access token for this endpoint is required.', {
      'WWW-Authenticate': `Bearer resource_metadata="${config.publicUrl}/.well-known/oauth-protected-resource/mcp/${ep.name}"`,
    });
  }
  if (!ep.enabled) return jsonError(res, 403, 'This endpoint is turned off.');

  const gone = new AbortController();
  res.on('close', () => { if (!res.writableFinished) gone.abort(); });
  const auth: RequestAuth = { token: who.token, clientId: who.label, scopes: [], extra: { label: who.label, gone: gone.signal } };
  (req as any).auth = auth;

  const sid = req.headers['mcp-session-id'];
  let session: Session | undefined;
  if (typeof sid === 'string') {
    session = sessions.get(sid);
    if (!session || session.endpointId !== ep.id || session.credential !== who.token) return jsonError(res, 404, 'Session not found.');
  } else if (req.method === 'POST' && isInitializeRequest(body)) {
    const transport: StreamableHTTPServerTransport = new StreamableHTTPServerTransport({
      sessionIdGenerator: () => crypto.randomUUID(),
      onsessioninitialized: (id) => { sessions.set(id, s); },
      onsessionclosed: (id) => { sessions.delete(id); },
    });
    const s: Session = { transport, endpointId: ep.id, credential: who.token, seen: Date.now(), active: 0 };
    session = s;
    await mcpServer(ep.id, ep.name).connect(transport);
  } else {
    return jsonError(res, 400, 'Start with an initialize request, or send the Mcp-Session-Id header.');
  }
  session.seen = Date.now();
  session.active++;
  try {
    await session.transport.handleRequest(req, res, body);
  } finally {
    session.active--;
    session.seen = Date.now();
  }
}
