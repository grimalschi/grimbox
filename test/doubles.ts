// Local stand-ins for remote MCP servers: one that expects a key in a header, and one that
// requires OAuth with its own authorization server (short-lived tokens, refresh, PKCE, registration).
import http from 'node:http';
import crypto from 'node:crypto';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';

const TOOLS = [
  {
    name: 'forecast',
    description: 'Weather forecast for a city.',
    inputSchema: { type: 'object', properties: { city: { type: 'string' } }, required: ['city'] },
    outputSchema: { type: 'object', properties: { city: { type: 'string' }, temperature: { type: 'number' }, sky: { type: 'string' } }, required: ['city', 'temperature', 'sky'] },
  },
  {
    name: 'convert',
    description: 'Converts degrees Celsius to Fahrenheit.',
    inputSchema: { type: 'object', properties: { celsius: { type: 'number' } }, required: ['celsius'] },
  },
];

function mcpServer(): Server {
  const s = new Server({ name: 'weather', version: '1.0.0' }, { capabilities: { tools: {} } });
  s.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: TOOLS }));
  s.setRequestHandler(CallToolRequestSchema, async (req) => {
    const a: any = req.params.arguments ?? {};
    if (req.params.name === 'forecast') {
      const temperature = [...String(a.city)].reduce((n, c) => n + c.charCodeAt(0), 0) % 30;
      const out = { city: String(a.city), temperature, sky: temperature > 15 ? 'sunny' : 'cloudy' };
      return { content: [{ type: 'text', text: JSON.stringify(out) }], structuredContent: out };
    }
    if (req.params.name === 'convert') return { content: [{ type: 'text', text: String(Number(a.celsius) * 9 / 5 + 32) }] };
    return { content: [{ type: 'text', text: 'Unknown tool' }], isError: true };
  });
  return s;
}

async function serveMcp(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
  const chunks: Buffer[] = [];
  for await (const c of req) chunks.push(c as Buffer);
  const text = Buffer.concat(chunks).toString();
  const server = mcpServer();
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
  res.on('close', () => { transport.close(); server.close(); });
  await server.connect(transport);
  await transport.handleRequest(req, res, text ? JSON.parse(text) : undefined);
}

function listen(server: http.Server, port: number): Promise<void> {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => resolve());
  });
}

// A remote server that expects `X-Api-Key: <apiKey>`.
export async function startKeyServer(port: number, apiKey: string): Promise<{ url: string; close: () => void; seenKeys: string[] }> {
  const seenKeys: string[] = [];
  const server = http.createServer((req, res) => {
    const key = String(req.headers['x-api-key'] ?? '');
    seenKeys.push(key);
    if (key !== apiKey) {
      res.writeHead(401, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'invalid api key' }));
      return;
    }
    serveMcp(req, res).catch(() => res.end());
  });
  await listen(server, port);
  return { url: `http://127.0.0.1:${port}/mcp`, close: () => { server.closeAllConnections(); server.close(); }, seenKeys };
}

// A remote server that keeps sessions and can lose them, as a server that was restarted does.
export async function startSessionServer(port: number): Promise<{ url: string; close: () => void; forgetSessions: () => void }> {
  const sessions = new Map<string, StreamableHTTPServerTransport>();
  const server = http.createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const text = Buffer.concat(chunks).toString();
    const sid = req.headers['mcp-session-id'];
    let transport = typeof sid === 'string' ? sessions.get(sid) : undefined;
    if (typeof sid === 'string' && !transport) {
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ jsonrpc: '2.0', error: { code: -32001, message: 'Session not found' }, id: null }));
      return;
    }
    if (!transport) {
      const created: StreamableHTTPServerTransport = new StreamableHTTPServerTransport({
        sessionIdGenerator: () => crypto.randomUUID(),
        onsessioninitialized: (id) => { sessions.set(id, created); },
      });
      transport = created;
      await mcpServer().connect(created);
    }
    await transport.handleRequest(req, res, text ? JSON.parse(text) : undefined);
  });
  await listen(server, port);
  return { url: `http://127.0.0.1:${port}/mcp`, close: () => { server.closeAllConnections(); server.close(); }, forgetSessions: () => sessions.clear() };
}

// A remote server protected by OAuth. `autoApprove` skips the consent page (for tests).
export async function startOAuthServer(port: number, opts: { accessTtlS: number; autoApprove?: boolean }) {
  const base = `http://127.0.0.1:${port}`;
  const clients = new Map<string, { redirect_uris: string[] }>();
  const codes = new Map<string, { challenge: string; redirect: string; client: string }>();
  const access = new Map<string, number>(); // token → expiry
  const refresh = new Set<string>();
  const stats = { refreshes: 0, issued: 0, rejected: 0 };
  const rnd = () => crypto.randomBytes(16).toString('hex');

  const json = (res: http.ServerResponse, status: number, body: unknown) => {
    res.writeHead(status, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(body));
  };
  const body = async (req: http.IncomingMessage) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const t = Buffer.concat(chunks).toString();
    try { return JSON.parse(t); } catch { return Object.fromEntries(new URLSearchParams(t)); }
  };
  const issue = (res: http.ServerResponse) => {
    const a = rnd();
    const r = rnd();
    access.set(a, Date.now() + opts.accessTtlS * 1000);
    refresh.add(r);
    stats.issued++;
    json(res, 200, { access_token: a, token_type: 'Bearer', expires_in: opts.accessTtlS, refresh_token: r });
  };
  const grant = (q: URLSearchParams | Record<string, string>) => {
    const get = (k: string) => (q instanceof URLSearchParams ? q.get(k) : q[k]) ?? '';
    const code = rnd();
    codes.set(code, { challenge: get('code_challenge'), redirect: get('redirect_uri'), client: get('client_id') });
    const u = new URL(get('redirect_uri'));
    u.searchParams.set('code', code);
    u.searchParams.set('state', get('state'));
    return u.toString();
  };

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', base);
    const p = url.pathname;
    try {
      if (p === '/.well-known/oauth-protected-resource/mcp' || p === '/.well-known/oauth-protected-resource') {
        return json(res, 200, { resource: `${base}/mcp`, authorization_servers: [base] });
      }
      if (p === '/.well-known/oauth-authorization-server') {
        return json(res, 200, {
          issuer: base, authorization_endpoint: `${base}/authorize`, token_endpoint: `${base}/token`, registration_endpoint: `${base}/register`,
          response_types_supported: ['code'], grant_types_supported: ['authorization_code', 'refresh_token'],
          code_challenge_methods_supported: ['S256'], token_endpoint_auth_methods_supported: ['none'],
        });
      }
      if (p === '/register' && req.method === 'POST') {
        const b = await body(req);
        const id = rnd();
        clients.set(id, { redirect_uris: b.redirect_uris });
        return json(res, 201, { client_id: id, redirect_uris: b.redirect_uris, token_endpoint_auth_method: 'none' });
      }
      if (p === '/authorize' && req.method === 'GET') {
        const c = clients.get(url.searchParams.get('client_id') ?? '');
        if (!c || !c.redirect_uris.includes(url.searchParams.get('redirect_uri') ?? '')) return json(res, 400, { error: 'unknown client' });
        if (opts.autoApprove) { res.writeHead(302, { Location: grant(url.searchParams) }); return res.end(); }
        const hidden = [...url.searchParams].map(([k, v]) => `<input type="hidden" name="${k}" value="${v.replace(/"/g, '&quot;')}">`).join('');
        res.writeHead(200, { 'Content-Type': 'text/html' });
        return res.end(`<!doctype html><html><body style="font-family:sans-serif;max-width:420px;margin:80px auto">
<h2>Weather service</h2><p>grimbox asks for access to your weather account.</p>
<form method="post" action="/authorize">${hidden}<button type="submit" style="padding:8px 16px">Allow</button></form></body></html>`);
      }
      if (p === '/authorize' && req.method === 'POST') {
        res.writeHead(302, { Location: grant(await body(req)) });
        return res.end();
      }
      if (p === '/token' && req.method === 'POST') {
        const b = await body(req);
        if (b.grant_type === 'authorization_code') {
          const c = codes.get(b.code);
          codes.delete(b.code);
          const ok = c && c.client === b.client_id && crypto.createHash('sha256').update(b.code_verifier ?? '').digest('base64url') === c.challenge;
          if (!ok) return json(res, 400, { error: 'invalid_grant' });
          return issue(res);
        }
        if (b.grant_type === 'refresh_token' && refresh.has(b.refresh_token)) {
          refresh.delete(b.refresh_token);
          stats.refreshes++;
          return issue(res);
        }
        return json(res, 400, { error: 'invalid_grant' });
      }
      if (p === '/mcp') {
        const token = /^Bearer (.+)$/.exec(req.headers.authorization ?? '')?.[1] ?? '';
        const exp = access.get(token);
        if (!exp || exp < Date.now()) {
          stats.rejected++;
          res.writeHead(401, { 'WWW-Authenticate': `Bearer resource_metadata="${base}/.well-known/oauth-protected-resource/mcp"`, 'Content-Type': 'application/json' });
          return res.end(JSON.stringify({ error: 'invalid_token' }));
        }
        return serveMcp(req, res);
      }
      json(res, 404, { error: 'not found' });
    } catch (e: any) {
      json(res, 500, { error: e.message });
    }
  });
  await listen(server, port);
  return {
    url: `${base}/mcp`,
    stats,
    revokeAll: () => { access.clear(); refresh.clear(); },
    close: () => { server.closeAllConnections(); server.close(); },
  };
}
