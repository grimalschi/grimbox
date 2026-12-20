// Functions: HTTP services of the admin's own that the hub runs in a container and publishes at
// /fn/<name>/ (section 15). The container is the one of the container layer; this file adds HTTP.
import http from 'node:http';
import net from 'node:net';
import type { Duplex, Readable } from 'node:stream';
import * as docker from './docker.ts';
import { config } from './config.ts';
import { Sleeper, Sleepers, ensureImage, startContainer, stopContainer, type ImageSource, type Running, type SleepState } from './containers.ts';
import { get, run, getFunction, getSettings, type Fn } from './db.ts';
import { mask } from './mask.ts';

// The port a function listens on; the hub passes it in the environment variable PORT (FN-3).
const PORT = 8080;
// How long a started container may take to open its port.
const READY_MS = 60_000;
// How many lines of what the container printed the hub keeps (FN-13).
const OUTPUT_LINES = 200;
// How long the hub waits for the answer to a request (RUN-10).
const ANSWER_MS = 3_600_000;
// How long the answer to a request of the hub itself may be.
const ANSWER_MAX = 1024 * 1024;
// The type of the event that carries an approval request (FN-11).
export const APPROVAL_EVENT = 'grimbox.approval.requested';

export function functionImage(fn: Fn): ImageSource {
  return fn.kind === 'image' ? { image: fn.image } : { files: fn.files, owner: `function-${fn.id}` };
}

// The sub-folder of the hub's data that belongs to a function (FN-7).
export function functionData(functionId: number): string {
  return `functions/${functionId}`;
}

export function functionUrl(name: string): string {
  return `${config.publicUrl}/fn/${name}/`;
}

// The secret values of a function (FN-6), which nothing the hub shows of it may contain.
export function functionSecrets(fn: Fn | undefined): string[] {
  return (fn?.env ?? []).filter((e) => e.secret).map((e) => e.value);
}

// Resolves once the address accepts connections; rejects when the container ends first or takes too long.
function waitForPort(address: string, stream: Duplex): Promise<void> {
  const { hostname, port } = new URL(address);
  return new Promise((resolve, reject) => {
    const until = Date.now() + READY_MS;
    let timer: NodeJS.Timeout | undefined;
    let done = false;
    const finish = (e?: Error) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      stream.off('close', ended);
      if (e) reject(e); else resolve();
    };
    const ended = () => finish(new Error('The container ended before it opened its port.'));
    stream.on('close', ended);
    const attempt = () => {
      const socket = net.connect(Number(port), hostname);
      socket.once('connect', () => { socket.destroy(); finish(); });
      socket.once('error', () => {
        socket.destroy();
        if (Date.now() > until) finish(new Error(`The container did not open port ${port} within ${READY_MS / 1000} seconds. A function has to listen on the port given in PORT.`));
        else timer = setTimeout(attempt, 100);
      });
    };
    attempt();
  });
}

class FunctionRunner {
  readonly id: number;
  private readonly sleeper: Sleeper<Running>;
  private lines: string[] = [];
  private partial = '';
  // The secret values the container was started with.
  private secrets: string[] = [];

  constructor(id: number) {
    this.id = id;
    this.lines = (getFunction(id)?.output ?? '').split('\n').filter(Boolean);
    this.sleeper = new Sleeper<Running>({
      open: () => this.open(),
      close: (running) => this.close(running),
      idleSeconds: () => getFunction(this.id)?.idle_s ?? getSettings().idle_s,
    });
  }

  get state(): SleepState {
    return this.sleeper.state;
  }

  // Runs `fn` with the address of the started container; the first use starts it (FN-8).
  use<T>(fn: (address: string) => Promise<T>): Promise<T> {
    return this.sleeper.use((running) => fn(running.address!));
  }

  start(): Promise<void> {
    return this.sleeper.start();
  }

  stop(): Promise<void> {
    return this.sleeper.stop();
  }

  // The function is being removed (FN-12).
  remove(): Promise<void> {
    return this.sleeper.remove();
  }

  // The last lines the container printed (FN-13).
  output(): string {
    return [...this.lines, ...(this.partial ? [mask(this.partial, this.secrets)] : [])].join('\n');
  }

  // Keeps what the container prints, line by line. A secret value of the function is masked as the
  // line is kept: an agent the admin lets read functions must not find one there (FN-6, CON-2).
  private collect(stream: Duplex): void {
    const add = (chunk: Buffer) => {
      const parts = (this.partial + chunk.toString('utf8')).split('\n');
      this.partial = parts.pop()!.slice(-2000);
      this.lines.push(...parts.map((l) => mask(l, this.secrets).slice(0, 2000)));
      if (this.lines.length > OUTPUT_LINES) this.lines.splice(0, this.lines.length - OUTPUT_LINES);
    };
    docker.demux(stream, add, add);
    stream.on('error', () => {});
  }

  private async open(): Promise<Running> {
    const fn = getFunction(this.id);
    if (!fn) throw new Error('The function no longer exists.');
    this.secrets = functionSecrets(fn);
    let running: Running | undefined;
    try {
      running = await startContainer({
        name: `fn-${fn.id}`,
        image: await ensureImage(functionImage(fn)),
        env: [...fn.env.map((e) => `${e.name}=${e.value}`), `PORT=${PORT}`],
        data: functionData(fn.id),
        io: { port: PORT },
      });
      this.collect(running.stream);
      await waitForPort(running.address!, running.stream);
      const started = running;
      // The container ended on its own: clean up.
      running.stream.on('close', () => this.sleeper.lost(started));
      run('UPDATE functions SET error = NULL WHERE id = ?', this.id);
      return running;
    } catch (e: any) {
      if (running) await this.stopContainer(running.id);
      const printed = this.output().split('\n').slice(-15).join('\n').trim();
      const reason = mask(`${e.message}${printed ? `\nOutput:\n${printed}` : ''}`, this.secrets).slice(-4000);
      run('UPDATE functions SET error = ?, output = ? WHERE id = ?', reason, this.output(), this.id);
      throw new Error(reason);
    }
  }

  private async close(running: Running): Promise<void> {
    await this.stopContainer(running.id);
    run('UPDATE functions SET output = ? WHERE id = ?', this.output(), this.id);
  }

  private async stopContainer(id: string): Promise<void> {
    const seconds = getFunction(this.id)?.stop_s ?? getSettings().stop_s;
    await stopContainer(id, seconds).catch((e) => console.error(`Could not stop the container of function ${this.id}: ${e.message}`));
  }
}

// The runner of each function.
export const functionRunners = new Sleepers((functionId) => new FunctionRunner(functionId));

// ---------- HTTP ----------

// One request to a function from the hub itself, sent to the container directly (FN-11).
export function requestFunction(functionId: number, opts: { method: string; path: string; headers: Record<string, string>; body?: string; signal?: AbortSignal }): Promise<{ status: number; body: string }> {
  return functionRunners.of(functionId).use((address) => new Promise((resolve, reject) => {
    const target = new URL(address);
    const req = http.request({ host: target.hostname, port: target.port, method: opts.method, path: opts.path, headers: opts.headers, signal: opts.signal }, (res) => {
      const chunks: Buffer[] = [];
      let size = 0;
      res.on('data', (c) => {
        size += c.length;
        if (size > ANSWER_MAX) req.destroy(new Error('The answer of the function is too long.'));
        else chunks.push(c);
      });
      res.on('end', () => resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString('utf8') }));
      res.on('error', reject);
    });
    req.on('error', reject);
    req.end(opts.body);
  }));
}

// Headers that belong to one connection and are not passed on, in either direction.
const HOP_BY_HOP = new Set(['connection', 'keep-alive', 'proxy-connection', 'te', 'trailer', 'upgrade']);

function passedOn(headers: http.IncomingHttpHeaders): http.OutgoingHttpHeaders {
  const out: http.OutgoingHttpHeaders = {};
  for (const [k, v] of Object.entries(headers)) if (!HOP_BY_HOP.has(k) && v !== undefined) out[k] = v;
  return out;
}

// Passes a request for /fn/<name>/… on to the function, with the name removed from the path (FN-4).
export async function handleFunctionRequest(req: http.IncomingMessage, res: http.ServerResponse, name: string, rest: string): Promise<void> {
  const fn = get<{ id: number }>('SELECT id FROM functions WHERE name = ?', name);
  if (!fn) {
    res.writeHead(404, { 'Content-Type': 'text/plain' });
    res.end('There is no such function.');
    return;
  }
  // FN-11: an approval request comes from the hub alone, so a function can trust the ones it receives.
  if (req.headers['ce-type'] === APPROVAL_EVENT) {
    res.writeHead(403, { 'Content-Type': 'text/plain' });
    res.end('Approval requests reach a function from the hub only.');
    return;
  }
  const headers = passedOn(req.headers);
  const pub = new URL(config.publicUrl);
  const forwarded = `for="${req.socket.remoteAddress ?? 'unknown'}";host=${pub.host};proto=${pub.protocol.slice(0, -1)}`;
  headers.forwarded = req.headers.forwarded ? `${req.headers.forwarded}, ${forwarded}` : forwarded;
  headers['x-forwarded-prefix'] = `/fn/${name}`;
  try {
    await functionRunners.of(fn.id).use((address) => pipe(req, res, address, rest, headers));
  } catch (e: any) {
    // FN-10: the caller is told that the request could not be served.
    if (res.headersSent) { res.destroy(); return; }
    res.writeHead(502, { 'Content-Type': 'text/plain' });
    res.end(`The function ${name} could not serve the request: ${String(e.message).split('\n')[0]}`);
  }
}

// Sends `from` to the container and its answer to `to`. Resolves when the answer has been passed on.
function pipe(from: Readable & { method?: string }, to: http.ServerResponse, address: string, path: string, headers: http.OutgoingHttpHeaders): Promise<void> {
  return new Promise((resolve, reject) => {
    const target = new URL(address);
    const out = http.request({ host: target.hostname, port: target.port, method: from.method, path, headers }, (answer) => {
      to.writeHead(answer.statusCode ?? 502, passedOn(answer.headers));
      answer.pipe(to);
      answer.on('end', resolve);
      answer.on('error', reject);
    });
    out.on('error', reject);
    // RUN-10: the hub waits for an answer for at most one hour.
    out.setTimeout(ANSWER_MS, () => out.destroy(new Error('The function did not answer in time.')));
    // The caller went away: stop waiting for the function.
    to.on('close', () => { if (!to.writableFinished) out.destroy(); });
    from.pipe(out);
  });
}
