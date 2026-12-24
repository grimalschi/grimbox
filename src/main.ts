// The hub: one HTTP server for the web interface, the API, endpoints, functions, hosted agents,
// OAuth and approval addresses.
import http from 'node:http';
import type net from 'node:net';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { auth as oauthFlow } from '@modelcontextprotocol/sdk/client/auth.js';
import { config } from './config.ts';
import { run, tx, getAgent, getConnection, getServer, getSettings } from './db.ts';
import { handleApi } from './api.ts';
import { isAdmin } from './auth.ts';
import { handleEndpoint } from './endpoint.ts';
import { handleFunctionRequest, functionRunners } from './functions.ts';
import { handleAgentRequest, handleAgentUpgrade, handleFromAgent, removeOldRuns, agentAddress, agentNamed, agentsReachTheHubAt, agentRunners, startWaking, stopWaking, wakeWhoIsDue } from './agents.ts';
import * as oauthServer from './oauth-server.ts';
import { oauthProvider, connectionForState, CALLBACK_PATH } from './oauth-client.ts';
import { approvalForToken, cancelLeftovers, decide, sitesOf, stopTelling } from './approvals.ts';
import { handleTrigger } from './triggers.ts';
import { runners, fieldValues, substitute } from './runtime.ts';
import { addressForAgents, doorsAreOpenedBy, isDoor, locateHub, removeLeftovers, startNothingMore } from './containers.ts';
import { openDoor } from './door.ts';
import { endSignIn } from './claude-signin.ts';
import { prepareHubConnection } from './hub-connection.ts';
import { removeEmailsBefore, startMail, stopMail } from './mail.ts';
import { closeSandbox } from './sandbox.ts';
import { closeOldSessions, endSessions, forgetOldSessions } from './sessions.ts';
import { endAllRuns } from './agent-runs.ts';
import { handleScreen } from './browser-window.ts';
import { esc, page } from './html.ts';
import { HttpError, accepted, readJson, readForm, sendJson as json, sendHtml as html, SMALL_BODY } from './http.ts';

// The web interface as `npm run build` leaves it: one page, and files whose names change with their content.
const webDir = path.join(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'), 'web', 'dist');
// The addresses of the web interface: for each of them a browser gets the page, which then shows the section.
const SECTIONS = /^\/(?:(?:agents|schedule|manage|endpoints|connections|servers|functions|mailboxes|approvals|journal|settings)(?:\/.*)?)?$/;

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.woff2': 'font/woff2', '.svg': 'image/svg+xml',
};

// The files of the web interface as they were compressed when they were asked for first. The names of
// all but the page change with what is in them.
const smaller = new Map<string, Uint8Array>();

function sendFile(req: http.IncomingMessage, res: http.ServerResponse, file: string, cache: string): void {
  fs.readFile(file, (err, data) => {
    if (err) { res.writeHead(404, { 'Content-Type': 'text/plain' }); res.end('Not found. If the web interface is missing altogether, build it with: npm run build'); return; }
    const headers: http.OutgoingHttpHeaders = { 'Content-Type': TYPES[path.extname(file)] ?? 'application/octet-stream', 'Cache-Control': cache };
    if (/\.(?:js|css|svg)$/.test(file)) {
      headers.Vary = 'Accept-Encoding';
      if (accepted(req)) {
        headers['Content-Encoding'] = 'gzip';
        if (!smaller.has(file)) smaller.set(file, zlib.gzipSync(data));
      }
    }
    res.writeHead(200, headers);
    res.end(headers['Content-Encoding'] ? smaller.get(file) : data);
  });
}

// The page of the web interface. Opened at an agent by the admin, it has the address of the agent
// with it, so that it does not have to ask for it first.
async function sendPage(req: http.IncomingMessage, res: http.ServerResponse, agentId: number): Promise<void> {
  const text = await fs.promises.readFile(path.join(webDir, 'index.html'), 'utf8').catch(() => undefined);
  if (!text) throw new HttpError(404, 'The web interface is missing. Build it with: npm run build');
  const known = agentId && getAgent(agentId) && isAdmin(req) ? { id: agentId, address: agentAddress(agentId) } : undefined;
  html(res, 200, known ? text.replace('<head>', () => `<head><script>window.openAgent = ${JSON.stringify(known)}</script>`) : text);
}

// ---------- approval addresses (AP-2, AP-3) ----------

function approvalPage(token: string, justDecided = false): string | undefined {
  const a = approvalForToken(token);
  if (!a) return undefined;
  const r = a.request;
  const sites = sitesOf(r);
  const it = !sites ? 'call' : sites.length > 1 ? 'sites' : 'site';
  const verb = !a.approves ? 'Reject' : sites ? 'Allow' : 'Approve';
  const what = sites
    ? `<dt>${it === 'site' ? 'Site' : 'Sites'}</dt><dd>${sites.map((site) => `<code>${esc(site)}</code>`).join('<br>')}</dd>
<dt>For</dt><dd>${esc(r.key)}</dd>${r.arguments.why ? `\n<dt>It says</dt><dd>“${esc(r.arguments.why)}”</dd>` : ''}`
    : `<dt>Tool</dt><dd><code>${esc(r.tool)}</code> of <b>${esc(r.connection)}</b></dd>
${r.step ? `<dt>Step</dt><dd><code>${esc(r.step)}</code></dd>` : ''}
${r.before?.length ? `<dt>Before it</dt><dd>${r.before.map((b: any) => `<code>${esc(b.step)}</code> ${esc(JSON.stringify(b.arguments))}`).join('<br>')}</dd>` : ''}
${r.said !== undefined ? `<dt>It said</dt><dd>${esc(typeof r.said === 'string' ? r.said : JSON.stringify(r.said))}</dd>` : ''}
<dt>${r.endpoint ? 'Endpoint' : 'Key'}</dt><dd>${r.endpoint ? `<code>${esc(r.endpoint)}</code>, key ` : ''}${esc(r.key)}</dd>`;
  const details = `<dl class="facts">
${what}
<dt>Requested</dt><dd>${esc(new Date(a.created_at).toISOString().replace('T', ' ').slice(0, 19))} UTC</dd>
</dl>${sites ? '' : `<div class="label">Arguments</div><pre class="code">${esc(JSON.stringify(r.arguments, null, 2))}</pre>`}`;
  if (a.status !== 'waiting') {
    const note = justDecided ? 'Done.' : 'This request is no longer waiting.';
    const how = sites && a.status === 'approved' ? 'allowed' : a.status;
    return page('Approval', `<h1>${note}</h1><p>The ${it} ${it === 'sites' ? 'were' : 'was'} <span class="badge ${a.status === 'approved' ? 'ok' : 'bad'}">${esc(how)}</span>.</p>${details}`);
  }
  return page('Approval', `<h1>${verb} ${it === 'sites' ? 'these' : 'this'} ${it}?</h1>
<p class="muted">${sites
    ? `A container wants to reach ${it === 'sites' ? 'sites that are' : 'a site that is'} not on its list. “Allow” holds until the container is stopped, “Allow always” puts the ${it} on the list.`
    : 'An agent wants to call a tool that requires approval. The call waits until it is decided.'}</p>${details}
<form method="post"><div class="row-actions"><button class="btn ${a.approves ? 'primary' : 'danger'}" type="submit">${verb}</button>${
  sites && a.approves ? `<button class="btn" type="submit" formaction="${token}/always">Allow always</button>` : ''}</div></form>`);
}

// A POST decides, for sites also for good; a GET, which is what a browser or a link previewer sends,
// shows the request and a button.
async function handleApproval(req: http.IncomingMessage, res: http.ServerResponse, token: string, forGood: boolean): Promise<void> {
  if (req.method === 'GET') {
    // The page of the request has both buttons.
    if (forGood) { res.writeHead(302, { Location: `../${token}` }); res.end(); return; }
    const body = approvalPage(token);
    return body ? html(res, 200, body) : html(res, 404, page('Approval', '<h1>Unknown address</h1><p>There is no approval request at this address.</p>'));
  }
  if (req.method !== 'POST') { res.writeHead(405); res.end(); return; }
  const result = decide(token, forGood);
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
    return html(res, 400, page('Sign-in', `<h1>Sign-in failed</h1><p class="error-box">${esc(e.message)}</p><p><a href="/connections/${id}">Back to the connection</a></p>`));
  }
  // The server is reached with the new access from now on.
  await runners.of(id).stop();
  await runners.of(id).start().catch(() => { /* shown on the connection page */ });
  res.writeHead(302, { Location: `/connections/${id}` });
  res.end();
}

// ---------- the server ----------

// A name taken from an address; one that is not valid matches nothing.
function named(part: string): string {
  try { return decodeURIComponent(part); } catch { return ''; }
}

// The addresses of functions and of agents: the name or the key, and what follows it. A service
// receives its request with that as the whole address (FN-4).
const FUNCTION = /^\/fn\/([^/?#]+)([^#]*)/;
const AGENT = /^\/agent\/([\w-]+)([^#]*)/;
const fromRoot = (rest: string) => (rest.startsWith('/') ? rest : `/${rest}`);

async function handle(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
  const target = req.url ?? '/';
  let m: RegExpExecArray | null;

  // At the name of an agent there is nothing but the agent.
  if (agentNamed(req.headers.host) !== undefined && !AGENT.test(target)) throw new HttpError(404, 'Not found');
  if ((m = FUNCTION.exec(target))) return handleFunctionRequest(req, res, named(m[1]), fromRoot(m[2]));
  if ((m = AGENT.exec(target))) return handleAgentRequest(req, res, m[1], fromRoot(m[2]));

  let url: URL;
  try { url = new URL(target, 'http://hub'); } catch { throw new HttpError(400, 'The address of the request is not valid.'); }
  const p = url.pathname;
  if ((m = /^\/mcp\/([^/]+)\/?$/.exec(p))) return handleEndpoint(req, res, named(m[1]));
  if (p.startsWith('/api/')) return handleApi(req, res, p.slice('/api/'.length));
  if ((m = /^\/trigger\/([\w-]+)$/.exec(p))) return handleTrigger(req, res, m[1]);
  if ((m = /^\/approval\/([A-Za-z0-9_-]+)(\/always)?$/.exec(p))) return handleApproval(req, res, m[1], !!m[2]);

  if ((m = /^\/\.well-known\/oauth-protected-resource\/mcp\/([^/]+)$/.exec(p))) return json(res, 200, oauthServer.protectedResourceMetadata(named(m[1])));
  if (p === '/.well-known/oauth-authorization-server') return json(res, 200, oauthServer.authorizationServerMetadata());
  if (p === '/oauth/register' && req.method === 'POST') return oauthServer.register(res, await readJson(req, SMALL_BODY));
  if (p === '/oauth/authorize' && req.method === 'GET') return oauthServer.authorizeGet(res, Object.fromEntries(url.searchParams));
  if (p === '/oauth/authorize' && req.method === 'POST') return oauthServer.authorizePost(res, await readForm(req));
  if (p === '/oauth/token' && req.method === 'POST') return oauthServer.token(res, await readForm(req));
  if (p === CALLBACK_PATH) return handleOAuthCallback(res, url);

  if ((m = /^\/assets\/([A-Za-z0-9._-]+)$/.exec(p))) return sendFile(req, res, path.join(webDir, 'assets', m[1]), 'public, max-age=31536000, immutable');
  // HA-18: a proxy asks whether it shall obtain a certificate for a name.
  if (p === '/agent-name') return json(res, agentNamed(url.searchParams.get('domain') ?? '') ? 200 : 404, {});
  if (SECTIONS.test(p)) return sendPage(req, res, Number(/^\/agents\/(\d+)$/.exec(p)?.[1] ?? 0));
  throw new HttpError(404, 'Not found');
}

// WebSockets are used by the interface of an agent (HA-6) and for the screen of its browser (HA-31). Any
// other request that offers to change to another protocol is answered as an ordinary one.
const SCREEN = /^\/api\/agent_browser_screen\/(\d{1,15})\/(\d{1,10})$/;
const opensSocket = ({ headers, url = '' }: http.IncomingMessage) => headers.upgrade?.toLowerCase() === 'websocket' && (AGENT.test(url) || SCREEN.test(url));

const answering = (serve: typeof handle): http.RequestListener => (req, res) => {
  serve(req, res).catch((e) => {
    if (!(e instanceof HttpError)) console.error(e);
    if (res.headersSent) { res.destroy(); return; }
    res.writeHead(e instanceof HttpError ? e.status : 500, { 'Content-Type': 'text/plain' });
    res.end(e instanceof HttpError ? e.message : 'Internal error');
  });
};
const server = http.createServer({ shouldUpgradeCallback: opensSocket }, answering(handle));
server.on('upgrade', (req, socket, head) => {
  const screen = SCREEN.exec(req.url!);
  if (screen) return void handleScreen(req, socket as net.Socket, head, Number(screen[1]), Number(screen[2]));
  const [, key, rest] = AGENT.exec(req.url!)!;
  void handleAgentUpgrade(req, socket as net.Socket, head, key, fromRoot(rest));
});

// One request or one server that misbehaves must not take the hub down with everything agents rely on.
process.on('uncaughtException', (e) => console.error('An error nothing handled:', e));
process.on('unhandledRejection', (e) => console.error('A failure nothing handled:', e));

// J-5: entries older than the retention are removed, and with them ended approval requests (AP-8) and
// emails (ML-8). What is still in progress stays.
function pruneJournal(): void {
  const cutoff = Date.now() - getSettings().journal_days * 86400_000;
  tx(() => {
    run(`DELETE FROM approvals WHERE created_at < ? AND status != 'waiting'`, cutoff);
    run(`DELETE FROM journal WHERE at < ? AND outcome != 'running'`, cutoff);
  });
  removeEmailsBefore(cutoff);
  forgetOldSessions();
}

// Start: clean up what an earlier run left behind (RUN-7, AP-10), networks the hub is still on among
// it, and find out where the hub runs (DEP-2).
const removed = await removeLeftovers();
await locateHub();
await removeOldRuns();
cancelLeftovers();
closeOldSessions();
run(`UPDATE journal SET outcome = 'cancelled', reason = 'The hub stopped while the call was in progress.' WHERE outcome = 'running'`);
pruneJournal();
setInterval(pruneJournal, 3600_000).unref();
prepareHubConnection();

// Where hosted agents reach Claude and their endpoints (HA-14, HA-15): on the network they are on and on
// nothing else.
const inside = http.createServer(answering(handleFromAgent));
try {
  const address = await addressForAgents();
  await new Promise<void>((resolve, reject) => { inside.once('error', reject).listen(0, address, resolve); });
  inside.on('error', (e) => console.error('The server for hosted agents reported an error:', e));
  agentsReachTheHubAt(`http://${address}:${(inside.address() as net.AddressInfo).port}`);
} catch (e: any) {
  console.error(`The hub cannot listen where hosted agents could reach it, so they will have neither Claude nor the tools of endpoints: ${e.message}`);
}

// RUN-11: a container that is kept to a list of sites finds its door at the address of the hub, and
// nothing else of the hub.
doorsAreOpenedBy((address, guest) => openDoor(address, guest, answering((req, res) => handleFromAgent(req, res, guest.id))));
server.on('connection', (socket) => { if (isDoor(socket.localAddress)) socket.destroy(); });

await startMail(wakeWhoIsDue);

// A hub that cannot listen is of no use: say why and end. Any later error of the server is only logged.
server.on('error', (e: NodeJS.ErrnoException) => {
  if (e.syscall !== 'listen') return console.error('The HTTP server reported an error:', e);
  console.error(`The hub cannot listen on ${config.host}:${config.port}: ${e.message}`);
  process.exit(1);
});
server.listen(config.port, config.host, () => {
  startWaking();
  console.log(`grimbox listening on ${config.host}:${config.port}, public address ${config.publicUrl}` +
    (removed ? ` (removed ${removed} container(s) left from an earlier run)` : ''));
});

let stopping = false;
async function shutdown(): Promise<void> {
  // A second signal ends the hub at once; what it left running is removed at the next start (RUN-7).
  if (stopping) process.exit(1);
  stopping = true;
  console.log('grimbox stopping: stopping containers');
  endSessions('The hub was stopped.');
  startNothingMore();
  stopTelling();
  stopWaking();
  stopMail();
  for (const s of [server, inside]) {
    s.close();
    s.closeAllConnections();
  }
  await endAllRuns();
  await Promise.all([runners.stopAll(), functionRunners.stopAll(), agentRunners.stopAll(), endSignIn()]);
  await closeSandbox();
  process.exit(0);
}
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
