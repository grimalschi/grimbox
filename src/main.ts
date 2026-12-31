// The hub: one HTTP server for the web interface, its API and the webhooks of boxes, and another for the boxes.
import http from 'node:http';
import type net from 'node:net';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { auth as oauthFlow } from '@modelcontextprotocol/sdk/client/auth.js';
import { config } from './config.ts';
import { getConnection, getSettings, run } from './db.ts';
import { adviseOn } from './advice.ts';
import { handleApi } from './api.ts';
import { adviceIsGivenBy } from './approvals.ts';
import { isOwnPage } from './auth.ts';
import { boxRunners, prepareContainers, removeOldRuns } from './boxes.ts';
import { passScreen } from './browser-window.ts';
import { stopReading } from './chats.ts';
import { endSignIn } from './claude-signin.ts';
import { addressForBoxes, doorsAreOpenedBy, isDoor, locateHub, removeLeftovers, startNothingMore } from './containers.ts';
import { convert } from './convert.ts';
import { openDoor } from './door.ts';
import { handleFromBox } from './from-box.ts';
import { HttpError, TYPES, takesGzip } from './http.ts';
import './hub-slot.ts';
import { endUnfinished, removeEntriesBefore } from './journal.ts';
import { closePages, connectPage } from './live.ts';
import { removeEmailsBefore, startMail, stopMail } from './mail.ts';
import { oauthProvider, connectionForState, CALLBACK_PATH } from './oauth-client.ts';
import { handlePage, handlePageSocket } from './pages.ts';
import { WEB } from './places.ts';
import { endAllRuns } from './runs.ts';
import { runners, wayTo } from './runtime.ts';
import { endSessions } from './sessions.ts';
import { boxesReachTheHubAt } from './system.ts';
import { lookWhatIsDue, startTasks, stopTasks } from './tasks.ts';
import { handleWebhook } from './webhooks.ts';

// ---------- the web interface ----------

// Its files as they were compressed when they were asked for first. The names of all but the page change with what
// is in them.
const smaller = new Map<string, Uint8Array>();

// It is in no frame of another page, runs only its own code and loads nothing from elsewhere (CH-12). Not every browser
// counts a WebSocket to the address of the page as its own.
function policyFor({ headers: { host = '' } }: http.IncomingMessage): string {
  const sockets = /^[\w.:[\]-]+$/.test(host) ? ` ws://${host} wss://${host}` : '';
  return `default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'self'${sockets}; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'`;
}

async function sendPart(req: http.IncomingMessage, res: http.ServerResponse, name: string): Promise<void> {
  const data = await fs.promises.readFile(path.join(WEB, name)).catch(() => undefined);
  if (!data) throw new HttpError(404, 'Not found. If the web interface is missing altogether, build it with: npm run build');
  const isPage = name === 'index.html';
  const headers: http.OutgoingHttpHeaders = {
    'Content-Type': TYPES[path.extname(name)] ?? 'application/octet-stream', 'Cache-Control': isPage ? 'no-cache' : 'public, max-age=31536000, immutable', Vary: 'Accept-Encoding',
    ...(isPage && { 'Content-Security-Policy': policyFor(req), 'Referrer-Policy': 'no-referrer' }),
  };
  const isSmaller = takesGzip(req) && /\.(?:js|css|svg)$/.test(name);
  if (isSmaller && !smaller.has(name)) smaller.set(name, zlib.gzipSync(data));
  res.writeHead(200, { ...headers, ...(isSmaller && { 'Content-Encoding': 'gzip' }) }).end(isSmaller ? smaller.get(name) : data);
}

// ---------- the way back from remote servers (CN-9) ----------

async function handleOAuthCallback(res: http.ServerResponse, url: URL): Promise<void> {
  const id = connectionForState(url.searchParams.get('state') ?? '');
  const connection = id && getConnection(id);
  if (!id || !connection) throw new HttpError(400, 'This sign-in is not known to the hub, or it was replaced by a newer one. Start it again.');
  const error = url.searchParams.get('error');
  const code = url.searchParams.get('code');
  try {
    if (error || !code) throw new Error(url.searchParams.get('error_description') ?? error ?? 'No code was returned.');
    const { address, fetch } = wayTo(connection);
    await oauthFlow(oauthProvider(id, { signIn: true }), { serverUrl: address, fetchFn: fetch, authorizationCode: code });
    // The server is reached with the new access from now on.
    await runners.of(id).stop();
    await runners.of(id).start().catch(() => { /* shown with the connection */ });
  } catch (e: any) {
    run('UPDATE connections SET error = ? WHERE id = ?', `The sign-in failed: ${e.message}`, id);
  }
  // How it went stands with the connection.
  res.writeHead(302, { Location: `/boxes/${connection.box_id}/connections` }).end();
}

// ---------- the server ----------

// The webhooks and the pages of boxes: a key, and what follows it. Whoever serves one is given that as the whole address.
const WEBHOOK = /^\/hook\/([\w-]+)([^#]*)/;
const PAGE = /^\/page\/([\w-]+)([^#]*)/;
const fromRoot = (rest: string) => (rest.startsWith('/') ? rest : `/${rest}`);

async function handle(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
  const target = req.url ?? '/';
  const hook = WEBHOOK.exec(target);
  if (hook) return handleWebhook(req, res, hook[1], fromRoot(hook[2]));
  const page = PAGE.exec(target);
  if (page) return handlePage(req, res, page[1], fromRoot(page[2]));
  let url: URL;
  try { url = new URL(target, 'http://hub'); } catch { throw new HttpError(400, 'The address of the request is not valid.'); }
  const { pathname } = url;
  if (pathname.startsWith('/api/')) return handleApi(req, res, pathname.slice('/api/'.length), url.searchParams);
  if (pathname === CALLBACK_PATH) return handleOAuthCallback(res, url);
  if (req.method !== 'GET') throw new HttpError(404, 'Not found');
  const asset = /^\/(assets\/[\w.-]+)$/.exec(pathname)?.[1];
  // At any other address a browser gets the page, which then shows what belongs there.
  return sendPart(req, res, asset ?? 'index.html');
}

// Two WebSockets are for the web interface: one for the chats, and one for the screen of a browser (BR-2). The others are of
// the pages of boxes. Any other request that offers to change to another protocol is answered as an ordinary one.
const LIVE = '/api/live';
const SCREEN = /^\/api\/box_browser_screen\/(\d{1,15})\/(\d{1,10})$/;
const opensSocket = ({ headers, url = '' }: http.IncomingMessage) => headers.upgrade?.toLowerCase() === 'websocket' && (url === LIVE || SCREEN.test(url) || PAGE.test(url));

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
  socket.on('error', () => {});
  const page = PAGE.exec(req.url!);
  if (page) return void handlePageSocket(req, socket as net.Socket, head, page[1], fromRoot(page[2]));
  if (!isOwnPage(req)) return void socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
  const [, box, session] = SCREEN.exec(req.url!) ?? [];
  if (box) void passScreen(req, socket as net.Socket, head, Number(box), Number(session));
  else connectPage(req, socket as net.Socket, head);
});

// J-5: what is older than the retention is removed, emails too (ML-8). What is still in progress stays.
function removeOld(): void {
  const before = Date.now() - getSettings().journal_days * 86400_000;
  removeEntriesBefore(before);
  removeEmailsBefore(before);
}

// Start: clean up what an earlier run left behind (RUN-7), networks the hub is still on among it, find out where the hub
// runs (DEP-2), and bring over what an earlier version had (DEP-8).
const removed = await removeLeftovers();
await locateHub();
await convert();
await removeOldRuns();
endUnfinished();
removeOld();
setInterval(removeOld, 3600_000).unref();

// Where boxes reach the hub: on the network they are on and on nothing else.
const inside = http.createServer(answering(handleFromBox));
try {
  const address = await addressForBoxes();
  await new Promise<void>((resolve, reject) => { inside.once('error', reject).listen(0, address, resolve); });
  inside.on('error', (e) => console.error('The server for boxes reported an error:', e));
  boxesReachTheHubAt(`http://${address}:${(inside.address() as net.AddressInfo).port}`);
} catch (e: any) {
  console.error(`The hub cannot listen where boxes could reach it, so they will have neither Claude nor what they are connected to: ${e.message}`);
}

// ST-2: a container that is kept to a list of sites finds its door at the address of the hub, and
// nothing else of the hub.
doorsAreOpenedBy((address, guest) => openDoor(address, guest, answering((req, res) => handleFromBox(req, res, guest.boxId))));
server.on('connection', (socket) => { if (isDoor(socket.localAddress)) socket.destroy(); });

// Whoever is asked for advice about a call answers like a slot, of which approvals know nothing (AP-12).
adviceIsGivenBy(adviseOn);

await startMail(lookWhatIsDue);

// From here on one request or one server that misbehaves must not take the hub down with everything that others rely on.
process.on('uncaughtException', (e) => console.error('An error nothing handled:', e));
process.on('unhandledRejection', (e) => console.error('A failure nothing handled:', e));

// A hub that cannot listen is of no use: say why and end. Any later error of the server is only logged.
server.on('error', (e: NodeJS.ErrnoException) => {
  if (e.syscall !== 'listen') return console.error('The HTTP server reported an error:', e);
  console.error(`The hub cannot listen on ${config.host}:${config.port}: ${e.message}`);
  process.exit(1);
});
server.listen(config.port, config.host, () => {
  startTasks();
  // The first start of a box after an update would take minutes otherwise.
  void prepareContainers().catch((e) => console.error(`The containers for boxes could not be made ready: ${e.message}`));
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
  stopTasks();
  stopMail();
  for (const s of [server, inside]) {
    s.close();
    s.closeAllConnections();
  }
  closePages();
  await Promise.all([runners.stopAll(), boxRunners.stopAll(), endSignIn()]);
  await endAllRuns();
  stopReading();
  process.exit(0);
}
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
