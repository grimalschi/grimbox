// The hub: one HTTP server for the web interface, the API, endpoints, OAuth and approval addresses.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { auth as oauthFlow } from '@modelcontextprotocol/sdk/client/auth.js';
import { config } from './config.ts';
import { run, getConnection, getServer } from './db.ts';
import { handleApi, pruneJournal } from './api.ts';
import { handleEndpoint } from './endpoint.ts';
import * as oauthServer from './oauth-server.ts';
import { oauthProvider, connectionForState, CALLBACK_PATH } from './oauth-client.ts';
import { approvalForToken, cancelLeftovers, decide } from './approvals.ts';
import { removeLeftovers, runner, stopAll, fieldValues, substitute } from './runtime.ts';
import { closeSandbox } from './sandbox.ts';
import { handleTerminalUpgrade } from './terminal.ts';
import { esc, page } from './html.ts';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const webDir = path.join(root, 'web');
const modules = path.join(root, 'node_modules');

// Files of packages the web interface loads; nothing else under node_modules is served.
const VENDOR: Record<string, string> = {
  'preact.mjs': 'preact/dist/preact.mjs',
  'hooks.mjs': 'preact/hooks/dist/hooks.mjs',
  'htm.mjs': 'htm/dist/htm.mjs',
  'xterm.mjs': '@xterm/xterm/lib/xterm.mjs',
  'xterm.css': '@xterm/xterm/css/xterm.css',
  'addon-fit.mjs': '@xterm/addon-fit/lib/addon-fit.mjs',
  'inter-400.woff2': '@fontsource/inter/files/inter-latin-400-normal.woff2',
  'inter-500.woff2': '@fontsource/inter/files/inter-latin-500-normal.woff2',
  'inter-600.woff2': '@fontsource/inter/files/inter-latin-600-normal.woff2',
  'inter-700.woff2': '@fontsource/inter/files/inter-latin-700-normal.woff2',
  'mono-400.woff2': '@fontsource/jetbrains-mono/files/jetbrains-mono-latin-400-normal.woff2',
  'mono-500.woff2': '@fontsource/jetbrains-mono/files/jetbrains-mono-latin-500-normal.woff2',
};

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css',
  '.woff2': 'font/woff2', '.svg': 'image/svg+xml',
};

function sendFile(res: http.ServerResponse, file: string): void {
  fs.readFile(file, (err, data) => {
    if (err) { res.writeHead(404); res.end('Not found'); return; }
    res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] ?? 'application/octet-stream', 'Cache-Control': 'no-cache' });
    res.end(data);
  });
}

async function readBody(req: http.IncomingMessage): Promise<any> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const c of req) {
    size += c.length;
    if (size > 10 * 1024 * 1024) throw new Error('Request body is too large.');
    chunks.push(c);
  }
  const text = Buffer.concat(chunks).toString('utf8');
  if (!text) return undefined;
  try { return JSON.parse(text); } catch { /* not JSON */ }
  if ((req.headers['content-type'] ?? '').includes('application/x-www-form-urlencoded')) return Object.fromEntries(new URLSearchParams(text));
  return undefined;
}

function html(res: http.ServerResponse, status: number, body: string): void {
  res.writeHead(status, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(body);
}

function json(res: http.ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
  res.end(JSON.stringify(body));
}

// ---------- approval addresses (AP-2, AP-3) ----------

function approvalPage(token: string, justDecided = false): string | undefined {
  const a = approvalForToken(token);
  if (!a) return undefined;
  const r = a.request;
  const verb = a.approves ? 'Approve' : 'Reject';
  const details = `<dl class="facts">
<dt>Tool</dt><dd><code>${esc(r.tool)}</code> of <b>${esc(r.connection)}</b></dd>
<dt>Endpoint</dt><dd><code>${esc(r.endpoint)}</code>, key ${esc(r.key)}</dd>
<dt>Requested</dt><dd>${esc(new Date(a.created_at).toISOString().replace('T', ' ').slice(0, 19))} UTC</dd>
</dl><div class="label">Arguments</div><pre class="code">${esc(JSON.stringify(r.arguments, null, 2))}</pre>`;
  if (a.status !== 'waiting') {
    const note = justDecided ? 'Done.' : 'This request is no longer waiting.';
    return page('Approval', `<h1>${note}</h1><p>The call was <span class="badge ${a.status === 'approved' ? 'ok' : 'bad'}">${esc(a.status)}</span>.</p>${details}`);
  }
  return page('Approval', `<h1>${verb} this call?</h1>
<p class="muted">An agent wants to call a tool that requires approval. The call waits until it is decided.</p>${details}
<form method="post"><div class="row-actions"><button class="btn ${a.approves ? 'primary' : 'danger'}" type="submit">${verb}</button></div></form>`);
}

async function handleApproval(req: http.IncomingMessage, res: http.ServerResponse, token: string): Promise<void> {
  if (req.method === 'GET') {
    const body = approvalPage(token);
    return body ? html(res, 200, body) : html(res, 404, page('Approval', '<h1>Unknown address</h1><p>There is no approval request at this address.</p>'));
  }
  if (req.method !== 'POST') { res.writeHead(405); res.end(); return; }
  const result = decide(token);
  if (!result) return json(res, 404, { error: 'There is no approval request at this address.' });
  if ((req.headers.accept ?? '').includes('text/html')) return html(res, 200, approvalPage(token, true)!);
  json(res, 200, result);
}

// ---------- OAuth callback from remote servers (OA-3) ----------

async function handleOAuthCallback(res: http.ServerResponse, url: URL): Promise<void> {
  const state = url.searchParams.get('state') ?? '';
  const id = connectionForState(state);
  if (!id) return html(res, 400, page('Sign-in', '<h1>Sign-in failed</h1><p>This sign-in is not known to the hub, or it was replaced by a newer one. Start it again from the connection page.</p>'));
  const error = url.searchParams.get('error');
  const code = url.searchParams.get('code');
  try {
    if (error || !code) throw new Error(url.searchParams.get('error_description') ?? error ?? 'No code was returned.');
    const conn = getConnection(id)!;
    const server = getServer(conn.server_id)!;
    await oauthFlow(oauthProvider(id), { serverUrl: substitute(server.url, fieldValues(server, conn)), authorizationCode: code });
    run(`UPDATE connections SET oauth = json_remove(oauth, '$.state', '$.verifier') WHERE id = ?`, id);
  } catch (e: any) {
    return html(res, 400, page('Sign-in', `<h1>Sign-in failed</h1><p class="error-box">${esc(e.message)}</p><p><a href="/#/connections/${id}">Back to the connection</a></p>`));
  }
  await runner(id).stop();
  try { await runner(id).start(); } catch { /* shown on the connection page */ }
  res.writeHead(302, { Location: `/#/connections/${id}` });
  res.end();
}

// ---------- the server ----------

async function handle(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
  const url = new URL(req.url ?? '/', 'http://hub');
  const p = url.pathname;
  let m: RegExpExecArray | null;

  if ((m = /^\/mcp\/([^/]+)\/?$/.exec(p))) return handleEndpoint(req, res, decodeURIComponent(m[1]), await readBody(req));
  if (p.startsWith('/api/')) return handleApi(req, res, url, req.method === 'GET' ? undefined : await readBody(req));
  if ((m = /^\/approval\/([A-Za-z0-9_-]+)$/.exec(p))) return handleApproval(req, res, m[1]);

  if ((m = /^\/\.well-known\/oauth-protected-resource\/mcp\/([^/]+)$/.exec(p))) return json(res, 200, oauthServer.protectedResourceMetadata(decodeURIComponent(m[1])));
  if (p === '/.well-known/oauth-authorization-server') return json(res, 200, oauthServer.authorizationServerMetadata());
  if (p === '/oauth/register' && req.method === 'POST') return oauthServer.register(res, await readBody(req));
  if (p === '/oauth/authorize' && req.method === 'GET') return oauthServer.authorizeGet(res, Object.fromEntries(url.searchParams));
  if (p === '/oauth/authorize' && req.method === 'POST') return oauthServer.authorizePost(res, (await readBody(req)) ?? {});
  if (p === '/oauth/token' && req.method === 'POST') return oauthServer.token(res, (await readBody(req)) ?? {});
  if (p === CALLBACK_PATH) return handleOAuthCallback(res, url);

  if (p === '/' || p === '/index.html') return sendFile(res, path.join(webDir, 'index.html'));
  if ((m = /^\/ui\/([A-Za-z0-9_-]+\.(?:js|css|svg))$/.exec(p))) return sendFile(res, path.join(webDir, m[1]));
  if ((m = /^\/vendor\/([A-Za-z0-9.-]+)$/.exec(p)) && VENDOR[m[1]]) return sendFile(res, path.join(modules, VENDOR[m[1]]));
  res.writeHead(404, { 'Content-Type': 'text/plain' });
  res.end('Not found');
}

const server = http.createServer((req, res) => {
  handle(req, res).catch((e) => {
    console.error(e);
    if (!res.headersSent) { res.writeHead(500, { 'Content-Type': 'text/plain' }); res.end('Internal error'); }
  });
});

server.on('upgrade', (req, socket, head) => {
  const m = /^\/api\/connections\/(\d+)\/terminal$/.exec(new URL(req.url ?? '/', 'http://hub').pathname);
  if (!m) { socket.destroy(); return; }
  handleTerminalUpgrade(req, socket, head, Number(m[1]));
});

// Start: clean up what an earlier run left behind (RUN-7, AP-10).
const removed = await removeLeftovers();
cancelLeftovers();
run(`UPDATE journal SET outcome = 'cancelled', reason = 'The hub stopped while the call was in progress.' WHERE outcome = 'running'`);
pruneJournal();
setInterval(pruneJournal, 3600_000).unref();

server.listen(config.port, config.host, () => {
  console.log(`grimbox listening on ${config.host}:${config.port}, public address ${config.publicUrl}` +
    (removed ? ` (removed ${removed} container(s) left from an earlier run)` : ''));
});

let stopping = false;
async function shutdown(): Promise<void> {
  if (stopping) return;
  stopping = true;
  console.log('grimbox stopping: stopping servers');
  server.close();
  server.closeAllConnections();
  await stopAll();
  await closeSandbox();
  process.exit(0);
}
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
