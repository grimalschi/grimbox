// The hub: one HTTP server for the web interface, the API, endpoints, functions, OAuth and approval addresses.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { auth as oauthFlow } from '@modelcontextprotocol/sdk/client/auth.js';
import { config } from './config.ts';
import { run, tx, getConnection, getServer, getSettings } from './db.ts';
import { handleApi } from './api.ts';
import { handleEndpoint } from './endpoint.ts';
import { handleFunctionRequest, functionRunners } from './functions.ts';
import * as oauthServer from './oauth-server.ts';
import { oauthProvider, connectionForState, CALLBACK_PATH } from './oauth-client.ts';
import { approvalForToken, cancelLeftovers, decide } from './approvals.ts';
import { runners, fieldValues, substitute } from './runtime.ts';
import { locateHub, removeLeftovers } from './containers.ts';
import { prepareHubConnection } from './hub-connection.ts';
import { closeSandbox } from './sandbox.ts';
import { esc, page } from './html.ts';
import { HttpError, readJson, readForm, sendJson as json, sendHtml as html, SMALL_BODY } from './http.ts';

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

// A POST decides; a GET, which is what a browser or a link previewer sends, shows the request and a button.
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
    const server = getServer(conn.server_id!)!;
    await oauthFlow(oauthProvider(id, { signIn: true }), { serverUrl: substitute(server.url, fieldValues(server, conn)), authorizationCode: code });
  } catch (e: any) {
    return html(res, 400, page('Sign-in', `<h1>Sign-in failed</h1><p class="error-box">${esc(e.message)}</p><p><a href="/#/connections/${id}">Back to the connection</a></p>`));
  }
  // The server is reached with the new access from now on.
  await runners.of(id).stop();
  await runners.of(id).start().catch(() => { /* shown on the connection page */ });
  res.writeHead(302, { Location: `/#/connections/${id}` });
  res.end();
}

// ---------- the server ----------

// A name taken from an address; one that is not valid matches nothing.
function named(part: string): string {
  try { return decodeURIComponent(part); } catch { return ''; }
}

async function handle(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
  const target = req.url ?? '/';
  let m: RegExpExecArray | null;

  // A function receives its request as it is, without the name in the path (FN-4).
  if ((m = /^\/fn\/([^/?#]+)([^#]*)/.exec(target))) {
    return handleFunctionRequest(req, res, named(m[1]), m[2].startsWith('/') ? m[2] : `/${m[2]}`);
  }

  let url: URL;
  try { url = new URL(target, 'http://hub'); } catch { throw new HttpError(400, 'The address of the request is not valid.'); }
  const p = url.pathname;
  if ((m = /^\/mcp\/([^/]+)\/?$/.exec(p))) return handleEndpoint(req, res, named(m[1]));
  if (p.startsWith('/api/')) return handleApi(req, res, p.slice('/api/'.length));
  if ((m = /^\/approval\/([A-Za-z0-9_-]+)$/.exec(p))) return handleApproval(req, res, m[1]);

  if ((m = /^\/\.well-known\/oauth-protected-resource\/mcp\/([^/]+)$/.exec(p))) return json(res, 200, oauthServer.protectedResourceMetadata(named(m[1])));
  if (p === '/.well-known/oauth-authorization-server') return json(res, 200, oauthServer.authorizationServerMetadata());
  if (p === '/oauth/register' && req.method === 'POST') return oauthServer.register(res, await readJson(req, SMALL_BODY));
  if (p === '/oauth/authorize' && req.method === 'GET') return oauthServer.authorizeGet(res, Object.fromEntries(url.searchParams));
  if (p === '/oauth/authorize' && req.method === 'POST') return oauthServer.authorizePost(res, await readForm(req));
  if (p === '/oauth/token' && req.method === 'POST') return oauthServer.token(res, await readForm(req));
  if (p === CALLBACK_PATH) return handleOAuthCallback(res, url);

  if (p === '/' || p === '/index.html') return sendFile(res, path.join(webDir, 'index.html'));
  if ((m = /^\/ui\/([A-Za-z0-9_-]+\.(?:js|css|svg))$/.exec(p))) return sendFile(res, path.join(webDir, m[1]));
  if ((m = /^\/vendor\/([A-Za-z0-9.-]+)$/.exec(p)) && Object.hasOwn(VENDOR, m[1])) return sendFile(res, path.join(modules, VENDOR[m[1]]));
  throw new HttpError(404, 'Not found');
}

const server = http.createServer((req, res) => {
  handle(req, res).catch((e) => {
    if (!(e instanceof HttpError)) console.error(e);
    if (res.headersSent) { res.destroy(); return; }
    res.writeHead(e instanceof HttpError ? e.status : 500, { 'Content-Type': 'text/plain' });
    res.end(e instanceof HttpError ? e.message : 'Internal error');
  });
});

// One request or one server that misbehaves must not take the hub down with everything agents rely on.
process.on('uncaughtException', (e) => console.error('An error nothing handled:', e));
process.on('unhandledRejection', (e) => console.error('A failure nothing handled:', e));

// J-5: entries older than the retention are removed, and ended approval requests with them (AP-8).
// What is still in progress stays.
function pruneJournal(): void {
  const cutoff = Date.now() - getSettings().journal_days * 86400_000;
  tx(() => {
    run(`DELETE FROM approvals WHERE created_at < ? AND status != 'waiting'`, cutoff);
    run(`DELETE FROM journal WHERE at < ? AND outcome != 'running'`, cutoff);
  });
}

// Start: find out where the hub runs (DEP-2), then clean up what an earlier run left behind (RUN-7, AP-10).
await locateHub();
const removed = await removeLeftovers();
cancelLeftovers();
run(`UPDATE journal SET outcome = 'cancelled', reason = 'The hub stopped while the call was in progress.' WHERE outcome = 'running'`);
pruneJournal();
setInterval(pruneJournal, 3600_000).unref();
prepareHubConnection();

// A hub that cannot listen is of no use: say why and end. Any later error of the server is only logged.
server.on('error', (e: NodeJS.ErrnoException) => {
  if (e.syscall !== 'listen') return console.error('The HTTP server reported an error:', e);
  console.error(`The hub cannot listen on ${config.host}:${config.port}: ${e.message}`);
  process.exit(1);
});
server.listen(config.port, config.host, () => {
  console.log(`grimbox listening on ${config.host}:${config.port}, public address ${config.publicUrl}` +
    (removed ? ` (removed ${removed} container(s) left from an earlier run)` : ''));
});

let stopping = false;
async function shutdown(): Promise<void> {
  // A second signal ends the hub at once; what it left running is removed at the next start (RUN-7).
  if (stopping) process.exit(1);
  stopping = true;
  console.log('grimbox stopping: stopping containers');
  server.close();
  server.closeAllConnections();
  await Promise.all([runners.stopAll(), functionRunners.stopAll()]);
  await closeSandbox();
  process.exit(0);
}
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
