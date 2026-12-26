// A small client for the Docker Engine API over its unix socket.
import http from 'node:http';
import type { Duplex } from 'node:stream';
import { StringDecoder } from 'node:string_decoder';

const SOCKET = '/var/run/docker.sock';
const API = '/v1.45';

class DockerError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

// How long Docker may take to answer: a minute for ordinary requests, half an hour for a build.
const QUICK_MS = 60_000;
const SLOW_MS = 30 * 60_000;

// Docker gives up a build when the request for it is ended, which `stopped` does.
function raw(method: string, path: string, opts: { body?: Buffer | string; headers?: Record<string, string>; timeoutMs?: number; stopped?: AbortSignal } = {}): Promise<{ status: number; body: Buffer }> {
  return new Promise((resolve, reject) => {
    opts.stopped?.throwIfAborted();
    const req = http.request({ socketPath: SOCKET, method, path: API + path, headers: opts.headers ?? {} }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks) }));
      res.on('error', reject);
    });
    req.setTimeout(opts.timeoutMs ?? QUICK_MS, () => req.destroy(new Error('Docker did not answer in time.')));
    opts.stopped?.addEventListener('abort', () => req.destroy(opts.stopped!.reason));
    req.on('error', reject);
    if (opts.body !== undefined) req.write(opts.body);
    req.end();
  });
}

async function call(method: string, path: string, json?: unknown, timeoutMs?: number): Promise<any> {
  const body = json === undefined ? undefined : JSON.stringify(json);
  const res = await raw(method, path, { body, headers: body ? { 'Content-Type': 'application/json' } : {}, timeoutMs });
  const text = res.body.toString('utf8');
  if (res.status >= 400) {
    let message = text;
    try { message = JSON.parse(text).message ?? text; } catch { /* plain text */ }
    throw new DockerError(res.status, message.trim());
  }
  return text ? JSON.parse(text) : undefined;
}

// Reads how a build went, which Docker tells in lines of JSON. Fails with the end of it when one of them is an error.
function checkBuild(text: string): void {
  let log = '';
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    let msg: any;
    try { msg = JSON.parse(line); } catch { continue; }
    if (msg.error) throw new DockerError(500, (log + msg.error).trim().split('\n').slice(-30).join('\n'));
    if (msg.stream) log += msg.stream;
  }
}

// The runtimes Docker can run a container with, by their names.
export async function runtimes(): Promise<string[]> {
  return Object.keys((await call('GET', '/info')).Runtimes ?? {});
}

export async function imageExists(ref: string): Promise<boolean> {
  try {
    await call('GET', `/images/${encodeURIComponent(ref)}/json`);
    return true;
  } catch (e) {
    if (e instanceof DockerError && e.status === 404) return false;
    throw e;
  }
}

// What an image says about its containers.
export async function configOf(ref: string): Promise<{ Env?: string[]; Entrypoint?: string[]; Cmd?: string[]; WorkingDir?: string; User?: string }> {
  return (await call('GET', `/images/${encodeURIComponent(ref)}/json`)).Config ?? {};
}

// Where the programs of a container of this image are looked for.
export async function pathOf(ref: string): Promise<string> {
  return (await configOf(ref)).Env?.find((e) => e.startsWith('PATH='))?.slice(5) || '/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin';
}

function safeMessage(text: string): string {
  try { return JSON.parse(text).message; } catch { return text.trim(); }
}

// A minimal ustar archive of the given files.
export function tar(files: { path: string; content: string }[]): Buffer {
  const blocks: Buffer[] = [];
  for (const f of files) {
    const data = Buffer.from(f.content, 'utf8');
    const header = Buffer.alloc(512);
    const name = f.path.replace(/^\/+/, '');
    if (Buffer.byteLength(name) > 100) throw new Error(`File path is too long: ${name}`);
    header.write(name, 0, 100, 'utf8');
    header.write('0000644\0', 100);
    header.write('0000000\0', 108);
    header.write('0000000\0', 116);
    header.write(data.length.toString(8).padStart(11, '0') + '\0', 124);
    header.write(Math.floor(Date.now() / 1000).toString(8).padStart(11, '0') + '\0', 136);
    header.write('        ', 148);
    header.write('0', 156);
    header.write('ustar\0', 257);
    header.write('00', 263);
    let sum = 0;
    for (const b of header) sum += b;
    header.write(sum.toString(8).padStart(6, '0') + '\0 ', 148);
    blocks.push(header, data, Buffer.alloc((512 - (data.length % 512)) % 512));
  }
  blocks.push(Buffer.alloc(1024));
  return Buffer.concat(blocks);
}

// Builds an image with the classic builder (no BuildKit needed), as far as the stage `target` if one is given.
export async function buildImage(files: { path: string; content: string }[], tag: string, target?: string, stopped?: AbortSignal): Promise<void> {
  const q = `t=${encodeURIComponent(tag)}&rm=1&forcerm=1${target ? `&target=${encodeURIComponent(target)}` : ''}`;
  const res = await raw('POST', `/build?${q}`, { body: tar(files), headers: { 'Content-Type': 'application/x-tar' }, timeoutMs: SLOW_MS, stopped });
  const text = res.body.toString('utf8');
  if (res.status >= 400) throw new DockerError(res.status, safeMessage(text));
  checkBuild(text);
}

export async function removeImage(ref: string): Promise<void> {
  try { await call('DELETE', `/images/${encodeURIComponent(ref)}?force=1`); } catch (e) {
    if (!(e instanceof DockerError && e.status === 404)) throw e;
  }
}

// The names of the images that are called like this, whatever follows the colon.
export async function imagesNamed(name: string): Promise<string[]> {
  const images: { RepoTags?: string[] }[] = await call('GET', `/images/json?filters=${encodeURIComponent(JSON.stringify({ reference: [name] }))}`);
  return images.flatMap(({ RepoTags }) => RepoTags ?? []).filter((tag) => tag.startsWith(`${name}:`));
}

// ---------- volumes ----------

export async function volumesWith(label: string): Promise<string[]> {
  const { Volumes } = await call('GET', `/volumes?filters=${encodeURIComponent(JSON.stringify({ label: [label] }))}`);
  return (Volumes ?? []).map(({ Name }: { Name: string }) => Name);
}

export async function createVolume(name: string, labels: Record<string, string>): Promise<void> {
  await call('POST', '/volumes/create', { Name: name, Labels: labels });
}

export async function removeVolume(name: string): Promise<void> {
  await call('DELETE', `/volumes/${encodeURIComponent(name)}?force=1`);
}

// ---------- containers ----------

export async function createContainer(name: string, config: unknown): Promise<string> {
  const res = await call('POST', `/containers/create?name=${encodeURIComponent(name)}`, config);
  return res.Id;
}

export async function startContainer(id: string): Promise<void> {
  await call('POST', `/containers/${id}/start`);
}

// Stops with the image's stop signal, then kills after `seconds` (what `docker stop -t` does).
export async function stopContainer(id: string, seconds: number): Promise<void> {
  try { await call('POST', `/containers/${id}/stop?t=${seconds}`, undefined, (seconds + 30) * 1000); } catch (e) {
    if (!(e instanceof DockerError && (e.status === 404 || e.status === 304))) throw e;
  }
}

export async function removeContainer(id: string): Promise<void> {
  try { await call('DELETE', `/containers/${id}?force=1&v=1`); } catch (e) {
    if (!(e instanceof DockerError && (e.status === 404 || e.status === 409))) throw e;
  }
}

// A resize can arrive after the container has ended; that is not an error.
export async function resizeContainer(id: string, rows: number, cols: number): Promise<void> {
  await call('POST', `/containers/${id}/resize?h=${rows}&w=${cols}`).catch(() => {});
}

export async function inspectContainer(id: string): Promise<any> {
  return call('GET', `/containers/${encodeURIComponent(id)}/json`);
}

// The address of a running container on a network.
export async function containerAddress(id: string, network: string): Promise<string> {
  const address = (await inspectContainer(id)).NetworkSettings?.Networks?.[network]?.IPAddress;
  if (!address) throw new DockerError(500, 'The container has no network address.');
  return address;
}

// The address of the machine itself on one of Docker's networks.
export async function gatewayAddress(network: string): Promise<string> {
  const { IPAM } = await call('GET', `/networks/${encodeURIComponent(network)}`);
  const address = (IPAM?.Config ?? []).map((c: any) => c.Gateway).find((a: string) => a?.includes('.'));
  if (!address) throw new DockerError(500, `The network ${network} has no gateway.`);
  return address;
}

// Makes a network that nothing gets out of, and on which the machine itself has no address.
export async function createClosedNetwork(name: string, subnet: string, labels: Record<string, string>): Promise<void> {
  await call('POST', '/networks/create', {
    Name: name, Driver: 'bridge', Internal: true, EnableIPv6: false, IPAM: { Config: [{ Subnet: subnet }] }, Labels: labels,
    Options: { 'com.docker.network.bridge.inhibit_ipv4': 'true' },
  });
}

export async function listNetworks(label: string): Promise<{ Id: string; Name: string }[]> {
  return call('GET', `/networks?filters=${encodeURIComponent(JSON.stringify({ label: [label] }))}`);
}

// Removes a network, from which whoever is still on it is taken first.
export async function removeNetwork(network: string): Promise<void> {
  try {
    const { Containers } = await call('GET', `/networks/${encodeURIComponent(network)}`);
    for (const id of Object.keys(Containers ?? {})) await call('POST', `/networks/${encodeURIComponent(network)}/disconnect`, { Container: id, Force: true });
    await call('DELETE', `/networks/${encodeURIComponent(network)}`);
  } catch (e) {
    if (!(e instanceof DockerError && e.status === 404)) throw e;
  }
}

// Puts a running container on one more network.
export async function connectNetwork(network: string, container: string): Promise<void> {
  await call('POST', `/networks/${encodeURIComponent(network)}/connect`, { Container: container });
}

export async function listContainers(label: string): Promise<{ Id: string; Names: string[]; State: string }[]> {
  const filters = encodeURIComponent(JSON.stringify({ label: [label] }));
  return call('GET', `/containers/json?all=1&filters=${filters}`);
}

// A request after which the connection is a raw two-way stream.
function openStream(path: string, json?: unknown): Promise<Duplex> {
  return new Promise((resolve, reject) => {
    const body = json === undefined ? '' : JSON.stringify(json);
    const req = http.request({
      socketPath: SOCKET,
      method: 'POST',
      path: API + path,
      headers: { Connection: 'Upgrade', Upgrade: 'tcp', ...(body && { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) }) },
    });
    req.on('upgrade', (_res, socket, head) => {
      if (head.length) socket.unshift(head);
      resolve(socket);
    });
    req.on('response', (res) => reject(new DockerError(res.statusCode ?? 500, 'Docker refused to attach to the container')));
    req.on('error', reject);
    req.end(body);
  });
}

// Attaches to the input and the output of a created container.
export const attachContainer = (id: string): Promise<Duplex> => openStream(`/containers/${id}/attach?stream=1&stdin=1&stdout=1&stderr=1`);

// One more program in a running container, attached to its input and its output.
type Exec = { id: string; stream: Duplex };

// Nothing can be started in a container that is held still. So that waits, and holding it waits for what is being started.
const still = new Map<string, Promise<void>>();
const starting = new Map<string, Set<Promise<Exec>>>();

// Starts one. `asRoot` lets it do whatever root can in there; `isTerminal` gives it a terminal.
export async function execInContainer(id: string, command: string[], opts: { env?: string[]; workdir?: string; user?: string; asRoot?: boolean; isTerminal?: boolean } = {}): Promise<Exec> {
  const { env, workdir, user, asRoot, isTerminal = false } = opts;
  while (still.has(id)) await still.get(id);
  const started = (async () => {
    const { Id } = await call('POST', `/containers/${id}/exec`, {
      AttachStdin: true, AttachStdout: true, AttachStderr: true, Tty: isTerminal, Cmd: command, Env: env, WorkingDir: workdir, User: user, ...(asRoot && { User: '0', Privileged: true }),
    });
    return { id: Id, stream: await openStream(`/exec/${Id}/start`, { Detach: false, Tty: isTerminal }) };
  })();
  const its = starting.get(id) ?? new Set();
  starting.set(id, its.add(started));
  try { return await started; } finally {
    its.delete(started);
    if (!its.size && starting.get(id) === its) starting.delete(id);
  }
}

// With what a program has ended, once it has.
export async function exitOf({ id }: Exec): Promise<number | undefined> {
  return (await call('GET', `/exec/${id}/json`)).ExitCode ?? undefined;
}

export async function resizeExec({ id }: Exec, columns: number, rows: number): Promise<void> {
  await call('POST', `/exec/${id}/resize?h=${rows}&w=${columns}`).catch(() => {});
}

// Waits until a program has ended, but no longer than this, and returns what it has printed.
export function finished({ stream }: Pick<Exec, 'stream'>, ms: number): Promise<string> {
  let printed = '';
  const listen = (text: string) => { printed = (printed + text).slice(-4000); };
  demux(stream, listen, listen);
  return new Promise((resolve) => {
    const limit = setTimeout(() => stream.destroy(), ms);
    for (const event of ['end', 'close', 'error']) stream.on(event, () => { clearTimeout(limit); resolve(printed); });
  });
}

// Holds everything in a container still while `work` goes on.
export async function heldStill<T>(id: string, work: () => Promise<T>): Promise<T> {
  let goOn!: () => void;
  still.set(id, new Promise<void>((resolve) => { goOn = resolve; }));
  try {
    await Promise.allSettled(starting.get(id) ?? []);
    await call('POST', `/containers/${id}/pause`);
    try { return await work(); } finally { await unpauseContainer(id); }
  } finally {
    still.delete(id);
    goOn();
  }
}
export async function unpauseContainer(id: string): Promise<void> {
  await call('POST', `/containers/${id}/unpause`);
}

// Waits until a container has ended and returns its exit code.
export async function waitContainer(id: string): Promise<number> {
  return (await call('POST', `/containers/${id}/wait`, undefined, SLOW_MS)).StatusCode;
}

// What a program without a terminal prints, on its standard output and its standard error, in the pieces in which Docker
// sends it over one stream.
export function pieces(stream: Duplex, take: (piece: Buffer, isError: boolean) => void): void {
  let buf = Buffer.alloc(0);
  stream.on('data', (chunk: Buffer) => {
    buf = Buffer.concat([buf, chunk]);
    while (buf.length >= 8) {
      const size = buf.readUInt32BE(4);
      if (buf.length < 8 + size) break;
      const payload = buf.subarray(8, 8 + size);
      take(payload, buf[0] === 2);
      buf = buf.subarray(8 + size);
    }
  });
}

// The same as text.
export function demux(stream: Duplex, onStdout: (text: string) => void, onStderr: (text: string) => void): void {
  // A letter can be divided between two pieces.
  const [out, err] = [new StringDecoder('utf8'), new StringDecoder('utf8')];
  pieces(stream, (piece, isError) => { if (isError) onStderr(err.write(piece)); else onStdout(out.write(piece)); });
}
