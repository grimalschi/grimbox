// A small client for the Docker Engine API over its unix socket.
import http from 'node:http';
import type { Duplex } from 'node:stream';

const SOCKET = '/var/run/docker.sock';
const API = '/v1.45';

export class DockerError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

function raw(method: string, path: string, body?: Buffer | string, headers: Record<string, string> = {}): Promise<{ status: number; body: Buffer }> {
  return new Promise((resolve, reject) => {
    const req = http.request({ socketPath: SOCKET, method, path: API + path, headers }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks) }));
      res.on('error', reject);
    });
    req.on('error', reject);
    if (body !== undefined) req.write(body);
    req.end();
  });
}

async function call(method: string, path: string, json?: unknown): Promise<any> {
  const body = json === undefined ? undefined : JSON.stringify(json);
  const res = await raw(method, path, body, body ? { 'Content-Type': 'application/json' } : {});
  const text = res.body.toString('utf8');
  if (res.status >= 400) {
    let message = text;
    try { message = JSON.parse(text).message ?? text; } catch { /* plain text */ }
    throw new DockerError(res.status, message.trim());
  }
  return text ? JSON.parse(text) : undefined;
}

// Reads a JSON-lines progress stream (pull, build) and returns its text; throws on an error line.
function parseProgress(text: string): string {
  let log = '';
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    let msg: any;
    try { msg = JSON.parse(line); } catch { continue; }
    if (msg.error) throw new DockerError(500, (log + msg.error).trim());
    if (msg.stream) log += msg.stream;
  }
  return log;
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

export async function pullImage(ref: string): Promise<void> {
  let name = ref;
  let tag = 'latest';
  const at = ref.indexOf('@');
  const colon = ref.lastIndexOf(':');
  if (at >= 0) { name = ref.slice(0, at); tag = ref.slice(at + 1); }
  else if (colon > ref.lastIndexOf('/')) { name = ref.slice(0, colon); tag = ref.slice(colon + 1); }
  const res = await raw('POST', `/images/create?fromImage=${encodeURIComponent(name)}&tag=${encodeURIComponent(tag)}`);
  const text = res.body.toString('utf8');
  if (res.status >= 400) throw new DockerError(res.status, safeMessage(text));
  parseProgress(text);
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

// Builds an image with the classic builder (no BuildKit needed).
export async function buildImage(files: { path: string; content: string }[], tag: string, labels: Record<string, string>): Promise<string> {
  const q = `t=${encodeURIComponent(tag)}&rm=1&forcerm=1&labels=${encodeURIComponent(JSON.stringify(labels))}`;
  const res = await raw('POST', `/build?${q}`, tar(files), { 'Content-Type': 'application/x-tar' });
  const text = res.body.toString('utf8');
  if (res.status >= 400) throw new DockerError(res.status, safeMessage(text));
  return parseProgress(text);
}

export async function removeImage(ref: string): Promise<void> {
  try { await call('DELETE', `/images/${encodeURIComponent(ref)}?force=1`); } catch (e) {
    if (!(e instanceof DockerError && e.status === 404)) throw e;
  }
}

export async function createContainer(name: string, config: unknown): Promise<string> {
  const res = await call('POST', `/containers/create?name=${encodeURIComponent(name)}`, config);
  return res.Id;
}

export async function startContainer(id: string): Promise<void> {
  await call('POST', `/containers/${id}/start`);
}

// Stops with the image's stop signal, then kills after `seconds` (what `docker stop -t` does).
export async function stopContainer(id: string, seconds: number): Promise<void> {
  try { await call('POST', `/containers/${id}/stop?t=${seconds}`); } catch (e) {
    if (!(e instanceof DockerError && (e.status === 404 || e.status === 304))) throw e;
  }
}

export async function removeContainer(id: string): Promise<void> {
  try { await call('DELETE', `/containers/${id}?force=1&v=1`); } catch (e) {
    if (!(e instanceof DockerError && (e.status === 404 || e.status === 409))) throw e;
  }
}

export async function resizeContainer(id: string, rows: number, cols: number): Promise<void> {
  await call('POST', `/containers/${id}/resize?h=${rows}&w=${cols}`).catch(() => {});
}

export async function listContainers(label: string): Promise<{ Id: string; Names: string[] }[]> {
  const filters = encodeURIComponent(JSON.stringify({ label: [label] }));
  return call('GET', `/containers/json?all=1&filters=${filters}`);
}

// Attaches to a created container's stdin/stdout/stderr. Returns the raw two-way stream.
export function attachContainer(id: string): Promise<Duplex> {
  return new Promise((resolve, reject) => {
    const req = http.request({
      socketPath: SOCKET,
      method: 'POST',
      path: `${API}/containers/${id}/attach?stream=1&stdin=1&stdout=1&stderr=1`,
      headers: { Connection: 'Upgrade', Upgrade: 'tcp' },
    });
    req.on('upgrade', (_res, socket, head) => {
      if (head.length) socket.unshift(head);
      resolve(socket);
    });
    req.on('response', (res) => reject(new DockerError(res.statusCode ?? 500, 'Docker refused to attach to the container')));
    req.on('error', reject);
    req.end();
  });
}

// Splits Docker's multiplexed stream (containers without a TTY) into stdout and stderr.
export function demux(stream: Duplex, onStdout: (b: Buffer) => void, onStderr: (b: Buffer) => void): void {
  let buf = Buffer.alloc(0);
  stream.on('data', (chunk: Buffer) => {
    buf = Buffer.concat([buf, chunk]);
    while (buf.length >= 8) {
      const size = buf.readUInt32BE(4);
      if (buf.length < 8 + size) break;
      const payload = buf.subarray(8, 8 + size);
      if (buf[0] === 2) onStderr(payload); else onStdout(payload);
      buf = buf.subarray(8 + size);
    }
  });
}
