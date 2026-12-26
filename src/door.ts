// The door for a container that is kept to a list of sites (ST-2). Such a container is alone with the
// hub on a network that leads nowhere else. The hub tells it that every site is at its own address
// there, reads from the beginning of a connection which site is meant, and passes the connection on if
// that is allowed. It does not see what is said on an encrypted connection.
import dgram from 'node:dgram';
import dns from 'node:dns/promises';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import { Readable } from 'node:stream';
import type { Guest, Way } from './containers.ts';
import { passedOn, pipe } from './http.ts';
import { HUB_NAME, isOpen, keptFromBrowser, refusal, siteName, watchList } from './sites.ts';

// How long a container may take to say which site it means, and how much it may send for that.
const HELLO_MS = 10_000;
const HELLO_MAX = 64 * 1024;
// How long a site may take to accept a connection.
const CONNECT_MS = 15_000;
// How many connections a container may have at the same time.
const MOST_OPEN = 1000;

// ---------- names ----------

// The answer to a question about a name: every site is at `own`, and nothing else is known of any.
function answer(question: Buffer, own: string): Buffer {
  let end = 12;
  let labels = 0;
  while (question[end]) { end += question[end] + 1; labels++; }
  const type = question.readUInt16BE(end + 1);
  const isSite = labels > 1 && !/\x04arpa$/i.test(question.toString('latin1', 12, end));
  const isAddress = isSite && type === 1;
  return Buffer.concat([
    question.subarray(0, 2), Buffer.from([0x81, isSite ? 0x80 : 0x83, 0, 1, 0, isAddress ? 1 : 0, 0, 0, 0, 0]),
    question.subarray(12, end + 5),
    isAddress ? Buffer.from([0xc0, 12, 0, 1, 0, 1, 0, 0, 0, 60, 0, 4, ...own.split('.').map(Number)]) : Buffer.alloc(0),
  ]);
}

// ---------- sites ----------

// Addresses that are not on the internet: the machine, its networks, the networks of these containers
// (198.18.0.0), and whatever else is private.
const inside = new net.BlockList();
for (const [address, bits] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.168.0.0', 16],
  ['198.18.0.0', 15], ['224.0.0.0', 3],
] as const) inside.addSubnet(address, bits);

// Where a site is. Whoever owns its name could let it lead back inside, so that does not count.
async function addressOf(site: string): Promise<string> {
  const address = (await dns.resolve4(site)).find((a) => !inside.check(a));
  if (!address) throw new Error(`${site} is not on the internet.`);
  return address;
}

// The site that the first message of an encrypted connection names: undefined while the message is not
// all there, and '' when there is none in it.
function siteInHello(b: Buffer): string | undefined {
  if (b.length && b[0] !== 22) return '';
  if (b.length < 5 || b.length < 5 + b.readUInt16BE(3)) return undefined;
  const end = 5 + b.readUInt16BE(3);
  if (b[5] !== 1) return '';
  // Behind the version and a random number: the session, the ciphers, the kinds of compression, and
  // then the extensions, of which the one with number 0 has the name.
  let at = 43;
  at += 1 + b[at];
  at += 2 + b.readUInt16BE(at);
  at += 1 + b[at];
  for (at += 2; at + 4 <= end; at += 4 + b.readUInt16BE(at + 2)) {
    if (b.readUInt16BE(at) === 0) return b.toString('latin1', at + 9, at + 9 + b.readUInt16BE(at + 7));
  }
  return '';
}

// Whether that message is from a browser of the Chrome family. These put made-up values among the ciphers
// they offer, so that no server gets used to a fixed set (RFC 8701). Other programs do not do this.
function isOfBrowser(b: Buffer): boolean {
  const from = 44 + b[43];
  const to = from + 2 + b.readUInt16BE(from);
  for (let at = from + 2; at < to; at += 2) if ((b[at] & 15) === 10 && b[at] === b[at + 1]) return true;
  return false;
}

// Whether the admin has entered this site as an address of the container (CN-4). It need not be on the list
// then, nor on the internet.
const isEntered = (guest: Guest, site: string, port: number) => !!guest.ways?.some((way) => way.host === site && way.port === port);

// Nobody is asked about what the browser of a box wants: a page loads from dozens of other sites. The
// box asks for those that it needs (ST-5).
function isKeptFromBrowser(guest: Guest, site: string): boolean {
  if (isOpen(guest.boxId, site)) return false;
  keptFromBrowser(guest.boxId, site);
  return true;
}

// Ends an encrypted connection the way the protocol does, so that the program can say why.
const ACCESS_DENIED = 49;
const UNRECOGNIZED_NAME = 112;
function refuse(client: net.Socket, why: number): void {
  client.end(Buffer.from([21, 3, 3, 0, 2, 2, why]), () => client.destroy());
}

// Connects a program with an address, and passes on what either says. `first` was said already.
function lead(client: net.Socket, to: { host: string; port: number }, first: Buffer, connected = () => {}): void {
  const out = net.connect({ ...to, allowHalfOpen: true });
  // What is passed on is not held back, and a side that has gone is noticed.
  client.setNoDelay(true);
  out.setNoDelay(true).setKeepAlive(true, 60_000);
  out.setTimeout(CONNECT_MS, () => out.destroy());
  out.on('error', () => {}).on('close', () => client.destroy());
  client.on('close', () => out.destroy());
  out.on('connect', () => {
    out.setTimeout(0);
    connected();
    out.write(first);
    client.pipe(out).pipe(client);
  });
}

// An encrypted connection: it goes to the site named in its first message, with everything that was said.
// `leadsTo` is told the site once the connection may go there.
async function passEncrypted(client: net.Socket, guest: Guest, leadsTo: (site: string) => void): Promise<void> {
  let said = Buffer.alloc(0);
  let hear!: (chunk: Buffer) => void;
  const giveUp = () => client.destroy();
  client.setTimeout(HELLO_MS, giveUp);
  const named = await new Promise<string>((resolve, reject) => {
    // It is listened to for as long as it waits: only so is it noticed when the program gives up.
    hear = (chunk) => {
      said = Buffer.concat([said, chunk]);
      if (said.length > HELLO_MAX) return giveUp();
      try {
        const site = siteInHello(said);
        if (site !== undefined) resolve(site);
      } catch (e) { reject(e); }
    };
    client.on('data', hear).on('end', giveUp).on('close', () => reject(new Error('The program went away.')));
  });
  client.setTimeout(0);
  const site = siteName(named);
  const isOwn = !!site && isEntered(guest, site, 443);
  if (!site || (!isOwn && ((isOfBrowser(said) && isKeptFromBrowser(guest, site)) || await refusal(guest, site)))) return refuse(client, ACCESS_DENIED);
  if (!isOwn) leadsTo(site);
  const host = isOwn ? site : await addressOf(site).catch(() => undefined);
  if (!host) return refuse(client, UNRECOGNIZED_NAME);
  if (client.destroyed) return;
  lead(client, { host, port: 443 }, said, () => client.off('data', hear).off('end', giveUp));
}

// A request that is not encrypted. The hub passes on each one by itself: on the connection of another
// request a program could name another site.
async function passRequest(req: http.IncomingMessage, res: http.ServerResponse, guest: Guest, hub: http.RequestListener, leadsTo: (site: string) => void): Promise<void> {
  const say = (status: number, text: string) => {
    res.writeHead(status, { 'Content-Type': 'text/plain' });
    res.end(`${text}\n`);
  };
  const site = siteName(req.headers.host?.replace(/:\d+$/, '') ?? '');
  // A whole address in place of the path could name another site as well.
  if (!site || !req.url!.startsWith('/')) return say(400, 'The request does not name a site.');
  // A box reaches the hub in the same way as a site (CN-2, AI-2).
  if (site === HUB_NAME) return hub(req, res);
  const isOwn = isEntered(guest, site, 80);
  const isBrowser = /\bChrome\//.test(req.headers['user-agent'] ?? '');
  const why = isOwn ? undefined : isBrowser && isKeptFromBrowser(guest, site) ? `${site} is not open yet, and nobody is asked for a browser.` : await refusal(guest, site);
  if (why) return say(403, why);
  if (!isOwn) leadsTo(site);
  try {
    // A connection to a site serves one request, so that none is shared between containers.
    await pipe(req, res, `http://${isOwn ? site : await addressOf(site)}`, req.url!, { ...passedOn(req.headers), connection: 'close' });
  } catch (e: any) {
    if (res.headersSent) res.destroy();
    else say(502, `${site} could not be reached: ${e.message}`);
  }
}

// Like fetch, for what the hub asks in the place of a box that is kept to a list: it gets no further than a container of
// the box, to a name on the internet at one of the two usual ports. Whether the site is open is not asked here.
export async function fetchSite(url: string | URL, init?: RequestInit): Promise<Response> {
  const asked = new Request(url, init);
  const { protocol, hostname, port, pathname, search } = new URL(asked.url);
  const site = siteName(hostname);
  if (!site || port) throw new Error(`${hostname}${port && `:${port}`} is not a site at its usual port, and a box with a list of sites reaches nothing else.`);
  const [host, body] = [await addressOf(site), Buffer.from(await asked.arrayBuffer())];
  const answer = await new Promise<http.IncomingMessage>((resolve, reject) => {
    const headers = { ...Object.fromEntries(asked.headers), host: site };
    const out = (protocol === 'https:' ? https : http).request({ host, servername: site, method: asked.method, path: pathname + search, headers, signal: asked.signal }, resolve);
    out.on('error', reject);
    out.end(body);
  });
  const status = answer.statusCode!;
  const hasBody = ![204, 205, 304].includes(status);
  if (!hasBody) answer.resume();
  return new Response(hasBody ? Readable.toWeb(answer) as ReadableStream : null, { status, headers: Object.entries(answer.headers).map(([name, value]) => [name, String(value)]) });
}

// Opens the door for a container at the address the hub has on its network, and returns what closes it.
// `hub` answers a box that means the hub itself.
export async function openDoor(own: string, guest: Guest, hub: http.RequestListener): Promise<() => void> {
  // The open connections, each with the site it leads to once that is known.
  const open = new Map<net.Socket, string>();
  const leads = (client: net.Socket) => (site: string) => { if (open.has(client)) open.set(client, site); };
  // A site that is taken off the list loses the connections that are open to it (ST-2).
  watchList(guest, () => { for (const [client, site] of open) if (site && !isOpen(guest.boxId, site)) client.destroy(); });
  // Counts a connection, or closes it when it is one too many.
  const letIn = (client: net.Socket): boolean => {
    client.on('error', () => {});
    if (open.size >= MOST_OPEN) return client.destroy(), false;
    open.set(client, '');
    client.on('close', () => open.delete(client));
    return true;
  };
  const names = dgram.createSocket('udp4');
  names.on('message', (question, from) => {
    try { names.send(answer(question, own), from.port, from.address); } catch { /* It was no question. */ }
  });
  const encrypted = net.createServer({ allowHalfOpen: true }, (client) => { if (letIn(client)) passEncrypted(client, guest, leads(client)).catch(() => client.destroy()); });
  const plain = http.createServer((req, res) => { passRequest(req, res, guest, hub, leads(req.socket)).catch(() => res.destroy()); });
  plain.on('connection', letIn);
  // Something large may take long to send, and a request may wait for approval.
  plain.requestTimeout = 0;
  // Whatever is spoken at an address that the admin has entered. At these two ports the site says which it is.
  const entered = (guest.ways ?? []).filter(({ port }) => port !== 443 && port !== 80)
    .map((way: Way) => [net.createServer({ allowHalfOpen: true }, (client) => { if (letIn(client)) lead(client, { host: way.host, port: way.to }, Buffer.alloc(0)); }), way.port] as const);
  const servers = [[encrypted, 443], [plain, 80], ...entered] as const;
  const close = () => {
    try { names.close(); } catch { /* It was not open. */ }
    for (const [server] of servers) server.close();
    // A container that was killed does not close its connections itself.
    for (const client of open.keys()) client.destroy();
  };
  try {
    await Promise.all([
      new Promise<void>((resolve, reject) => { names.once('error', reject).bind(53, own, resolve); }),
      ...servers.map(([server, port]) => new Promise<void>((resolve, reject) => { server.once('error', reject).listen(port, own, resolve); })),
    ]);
  } catch (e) {
    close();
    throw e;
  }
  for (const it of [names, ...servers.map(([server]) => server)]) it.on('error', (e: Error) => console.error('The door of a container reported an error:', e));
  return close;
}
