// Pages (section 13): small sites inside boxes, for the admin. The program of a page runs in the container of its box and is
// started for whoever opens the page. Nobody but the hub gets to it, which passes on what the browser asks for at an
// address that is made up anew each time the program starts (PG-5). To the browser it is a stranger on the address of the hub.
import crypto from 'node:crypto';
import http from 'node:http';
import net from 'node:net';
import { boxRunners } from './boxes.ts';
import { config } from './config.ts';
import { getBox } from './db.ts';
import * as docker from './docker.ts';
import { entriesOf, entryNamed, keepState, type Entry } from './entries.ts';
import { passedOn, pipe, strangersHeaders } from './http.ts';
import { mask, secretsOf } from './mask.ts';
import { Output } from './output.ts';
import { BUSYBOX } from './places.ts';
import { startPage, type Run } from './runs.ts';

// How a page stands for whoever has it open.
export type Standing = { state: 'starting' | 'asleep' } | { state: 'open'; address: string } | { state: 'failed'; why: string };
// Whoever has a page open, how they are told how it stands, and whether another tab of the browser is in front of it.
type Looker = { tell: (how: Standing) => void; isAway: () => boolean };
const lookers = new Map<string, Set<Looker>>();
const keyOf = (boxId: number, name: string) => `${boxId} ${name}`;
const tell = (key: string, how: Standing) => { for (const looker of lookers.get(key) ?? []) looker.tell(how); };

// ---------- its program ----------

// The program of a page that runs, and the door behind which it is. `ready` settles once it takes connections.
type Program = { boxId: number; name: string; key: string; output: Output; isEnded: boolean; door: net.Server; run: Promise<Run>; ready: Promise<string> };
const programs = new Map<string, Program>();

// Ports that nothing else in the container has. The next program takes the next one, because the last one may
// still hold its own.
const PORTS = { from: 8100, many: 800 };
let port = 0;
// How long a program may take to open its port.
const READY_S = 60;
// Waits for that, at one address of the container itself or the other, and says at which.
const WAIT = `n=0
while :; do
  for at in 127.0.0.1 ::1; do ${BUSYBOX} nc -z "$at" "$0" 2>/dev/null && echo "$at" && exit; done
  n=$((n+1)); [ $n -gt ${READY_S * 20} ] && exit 1
  ${BUSYBOX} sleep 0.05
done`;

const addressOf = ({ key }: Program) => `/page/${key}/`;

function runningOf(boxId: number, name: string, line: string): Program {
  const old = programs.get(keyOf(boxId, name));
  if (old) return old;
  const its = PORTS.from + (port = (port + 1) % PORTS.many);
  const program: Program = { boxId, name, key: crypto.randomBytes(24).toString('base64url'), output: new Output(() => secretsOf(getBox(boxId))), isEnded: false, door: net.createServer(), run: startPage(boxId, line, its), ready: Promise.resolve('') };
  programs.set(keyOf(boxId, name), program);
  program.ready = program.run.then((run) => opened(program, run, its)).catch((e) => {
    end(program);
    throw new Error(whyOf(program, e.message));
  });
  program.ready.catch(() => {});
  return program;
}

// Waits until the program takes connections, and returns where the hub gets to it.
async function opened(program: Program, run: Run, its: number): Promise<string> {
  const { boxId, name, output, door } = program;
  const listen = (text: string) => output.add(text);
  docker.demux(run.stream, listen, listen);
  const gone = run.gone.then(() => {
    if (program.isEnded) return;
    end(program);
    // It ends with its box, or by itself.
    tell(keyOf(boxId, name), boxRunners.state(boxId) === 'running' ? { state: 'failed', why: whyOf(program, 'Its program has ended.') } : { state: 'asleep' });
  });
  const { container, user } = boxRunners.of(boxId);
  const inside = (command: string[]) => docker.execInContainer(container!, [BUSYBOX, ...command], { user });
  const host = await Promise.race([
    inside(['sh', '-c', WAIT, String(its)]).then((waiting) => docker.finished(waiting, READY_S * 2000)),
    gone.then(() => { throw new Error('Its program ended before it opened its port.'); }),
  ]);
  if (!host.trim()) throw new Error(`Nothing listens on port ${its} after ${READY_S} seconds. The program has to serve HTTP on the port given in PORT.`);
  // Each connection is carried in and out by a program of its own.
  door.on('connection', (client) => {
    client.on('error', () => {});
    inside(['nc', host.trim(), String(its)]).then(({ stream }) => {
      docker.pieces(stream, (piece, isError) => {
        if (isError || client.write(piece)) return;
        stream.pause();
        client.once('drain', () => stream.resume());
      });
      stream.on('error', () => {}).on('end', () => client.end()).on('close', () => client.destroy());
      client.on('close', () => stream.destroy());
      client.pipe(stream);
    }, () => client.destroy());
  });
  await new Promise<void>((resolve, reject) => { door.once('error', reject).listen(0, '127.0.0.1', resolve); });
  return `http://127.0.0.1:${(door.address() as net.AddressInfo).port}`;
}

const whyOf = ({ output }: Program, why: string) => [why, output.text(15)].filter(Boolean).join('\n');

// Ends it, and lets nobody in any more.
function end(program?: Program): void {
  if (!program || program.isEnded) return;
  program.isEnded = true;
  const key = keyOf(program.boxId, program.name);
  if (programs.get(key) === program) programs.delete(key);
  program.door.close();
  void program.run.then((run) => run.end(), () => {});
}

// ---------- whoever opens it ----------

// Starts the program of a page if it does not run, and with it the box, and returns the address of the page.
async function open(boxId: number, name: string): Promise<string> {
  const says = entryNamed(boxId, 'pages', name)?.says;
  if (!says) throw new Error('The box has no such page any more.');
  const program = runningOf(boxId, name, says.run);
  await program.ready;
  return addressOf(program);
}
const howIs = (boxId: number, name: string): Promise<Standing> => open(boxId, name).then((address) => ({ state: 'open', address }), (e) => ({ state: 'failed', why: e.message }));

// Shows a page to somebody until `leave`, for which the box is woken.
export function lookAt(boxId: number, name: string, looker: Looker): () => void {
  const key = keyOf(boxId, name);
  const all = lookers.get(key) ?? new Set();
  lookers.set(key, all.add(looker));
  looker.tell({ state: 'starting' });
  void howIs(boxId, name).then((how) => { if (all.has(looker)) looker.tell(how); });
  return () => {
    all.delete(looker);
    if (!all.size && lookers.get(key) === all) lookers.delete(key);
  };
}

// The box has published something. What is new is tried, and what did not work, so that the box hears whether it does. A page
// that somebody looks at goes on with its new program.
export async function renewPages(boxId: number, isNew: boolean): Promise<void> {
  await Promise.all(entriesOf(boxId, 'pages').filter(({ state }) => isNew || state.error).map(async ({ id, name, says }) => {
    const key = keyOf(boxId, name);
    end(programs.get(key));
    if (!says && !lookers.has(key)) return;
    const how = await howIs(boxId, name);
    if (says) keepState('pages', id, { error: how.state === 'failed' ? how.why : undefined });
    if (lookers.has(key)) tell(key, how); else end(programs.get(key));
  }));
}

export const pageInWords = ({ state }: Entry<'pages'>): [string, string[]] => (state.error ? ['it does NOT work.', [state.error]] : ['it works.', []]);

// ---------- requests ----------

// It loads what its program serves and what is on the sites of its box, and nothing else (PG-4). The hub may be reached at
// another address than its public one, such as that of a tunnel.
function policyFor(req: http.IncomingMessage, program: Program): string {
  const hosts = [new URL(config.publicUrl).host, ...(/^[\w.:[\]-]+$/.test(req.headers.host ?? '') ? [req.headers.host!] : [])];
  const own = [...new Set(hosts)].flatMap((host) => ['http', 'https', 'ws', 'wss'].map((scheme) => `${scheme}://${host}${addressOf(program)}`));
  const { sites } = getBox(program.boxId)!;
  const others = !sites || sites.includes('*') ? ['*'] : sites.flatMap((site) => [`https://${site}`, `http://${site}`]);
  return `default-src ${[...own, ...others].join(' ')} 'unsafe-inline' 'unsafe-eval' data: blob:`;
}

// To a stranger the browser gives an answer only if the answer allows it, also when it is its own. Who sends a request
// here knows the address, which is all it takes.
const ALLOWED = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Methods': '*', 'Access-Control-Allow-Headers': '*, Authorization', 'Access-Control-Expose-Headers': '*' };

// The box is not told what the browser says for the hub's own pages.
function headersFor({ headers }: http.IncomingMessage): http.OutgoingHttpHeaders {
  const { cookie, origin, referer, ...others } = passedOn(headers);
  return others;
}

// The program at this address. It is started for whoever opens the page, and not for a page that was left open.
const programAt = (key: string) => [...programs.values()].find((program) => program.key === key);

// While somebody looks at the page and it asks for something, it is used, and keeps the box awake.
function used({ boxId, name }: Program): void {
  if ([...lookers.get(keyOf(boxId, name)) ?? []].some((looker) => !looker.isAway())) boxRunners.of(boxId).touch();
}

// Passes a request for /page/<key>/… on to the program of the page, with the key removed from the path.
export async function handlePage(req: http.IncomingMessage, res: http.ServerResponse, key: string, rest: string): Promise<void> {
  const refuse = (status: number, why: string) => {
    if (res.headersSent) return void res.destroy();
    res.writeHead(status, { ...strangersHeaders({}), ...ALLOWED, 'Content-Type': 'text/plain; charset=utf-8' }).end(why);
  };
  if (req.method === 'OPTIONS' && req.headers['access-control-request-method']) return void res.writeHead(204, ALLOWED).end();
  const program = programAt(key);
  if (!program) return refuse(503, 'The page is not open any more. Open it again.');
  used(program);
  try {
    const own = (headers: http.IncomingHttpHeaders) => ({ ...strangersHeaders({ ...headers, 'content-security-policy': [policyFor(req, program), ...[headers['content-security-policy'] ?? []].flat()] as any }), ...ALLOWED });
    await pipe(req, res, await program.ready, rest, headersFor(req), { answerHeaders: own });
  } catch (e: any) { refuse(502, `The page does not answer: ${mask(e.message, secretsOf(getBox(program.boxId)))}`); }
}

// The same for a request that opens a WebSocket: passes it on, and then whatever the two sides say.
export async function handlePageSocket(req: http.IncomingMessage, socket: net.Socket, head: Buffer, key: string, rest: string): Promise<void> {
  const refuse = () => socket.end('HTTP/1.1 502 Bad Gateway\r\nConnection: close\r\n\r\n');
  const program = programAt(key);
  const address = await program?.ready.catch(() => undefined);
  if (!program || !address || socket.destroyed) return void refuse();
  const { hostname, port } = new URL(address);
  const out = http.request({ host: hostname, port, method: 'GET', path: rest, headers: { ...headersFor(req), connection: 'Upgrade', upgrade: 'websocket' } });
  const gone = () => out.destroy();
  socket.on('close', gone);
  out.on('error', refuse).on('response', (answer) => { answer.resume(); refuse(); });
  out.on('upgrade', (answer, stream, first) => {
    const inner = stream as net.Socket;
    socket.off('close', gone);
    const lines = ['HTTP/1.1 101 Switching Protocols'];
    for (let i = 0; i < answer.rawHeaders.length; i += 2) if (/^(?:connection|upgrade|sec-websocket-.*)$/i.test(answer.rawHeaders[i])) lines.push(`${answer.rawHeaders[i]}: ${answer.rawHeaders[i + 1]}`);
    socket.write(`${lines.join('\r\n')}\r\n\r\n`);
    if (first.length) socket.write(first);
    if (head.length) inner.write(head);
    for (const [from, to] of [[inner, socket], [socket, inner]]) {
      // A sign that the other side is still there is no use of the page: ping and pong.
      from.on('data', (chunk: Buffer) => { if (![0x89, 0x8a].includes(chunk[0])) used(program); });
      from.on('error', () => {}).on('close', () => to.destroySoon());
      from.pipe(to);
    }
  });
  out.end();
}
