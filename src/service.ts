// HTTP services in containers: what functions (section 15) and hosted agents (section 16) have in
// common. The container is the one of the container layer; this file adds HTTP.
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import type { Duplex, Transform } from 'node:stream';
import * as docker from './docker.ts';
import { config } from './config.ts';
import { Sleeper, ensureImage, requireGvisor, requireRooms, startContainer, stopContainer, unlessStopped, type ContainerSpec, type ImageSource, type Running, type SleepState } from './containers.ts';
import { run, getSettings, type Service } from './db.ts';
import { compressing } from './http.ts';
import { mask } from './mask.ts';

// The port a service listens on; the hub passes it in the environment variable PORT (FN-3).
export const PORT = 8080;
// How many lines of what the container printed the hub keeps (FN-13).
const OUTPUT_LINES = 200;
// How long the hub waits for the answer to a request (RUN-10).
const ANSWER_MS = 3_600_000;
// How long the answer to a request of the hub itself may be, if nothing else is said.
const ANSWER_MAX = 1024 * 1024;

// What the hub has to know about one kind of service to run it.
export type ServiceKind<S extends Service> = {
  what: 'function' | 'agent';
  table: 'functions' | 'agents';
  get: (id: number) => S | undefined;
  image: (service: S) => ImageSource;
  container: (service: S) => Pick<ContainerSpec, 'name' | 'folders' | 'readOnly' | 'env' | 'gvisor' | 'guest' | 'processors' | 'memoryGb'>;
  // How long a started container may take to open its port.
  readySeconds: number;
  // What the hub itself keeps secret about it.
  secrets?: (id: number) => string[];
  // Whether it is at work although nobody uses it.
  busy?: (id: number, address: string) => Promise<boolean>;
  // Asked for a last word before its container is stopped.
  leaving?: (id: number, address: string) => Promise<unknown>;
};

// The secret values of a service (FN-6), which nothing the hub shows of it may contain.
export function secretsOf(service: Service | undefined): string[] {
  return (service?.env ?? []).filter((e) => e.secret).map((e) => e.value);
}

// Resolves once the address accepts connections; rejects when the container ends first or takes too long.
export function waitForPort(address: string, stream: Duplex, seconds: number): Promise<void> {
  const { hostname, port } = new URL(address);
  return new Promise((resolve, reject) => {
    const until = Date.now() + seconds * 1000;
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
        if (Date.now() > until) finish(new Error(`The container did not open port ${port} within ${seconds} seconds. It has to listen on the port given in PORT.`));
        else timer = setTimeout(attempt, 100);
      });
    };
    attempt();
  });
}

export class ServiceRunner<S extends Service> {
  readonly id: number;
  private readonly kind: ServiceKind<S>;
  protected readonly sleeper: Sleeper<Running>;
  private lines: string[] = [];
  private partial = '';
  // How many of the lines are from the container that was started last.
  private recent = 0;
  // The secret values the container was started with.
  private secrets: string[] = [];

  constructor(kind: ServiceKind<S>, id: number) {
    this.kind = kind;
    this.id = id;
    this.lines = (kind.get(id)?.output ?? '').split('\n').filter(Boolean);
    this.sleeper = new Sleeper<Running>({
      open: (stopped) => this.open(stopped),
      close: (running) => this.close(running),
      idleSeconds: () => kind.get(id)?.idle_s ?? getSettings().idle_s,
      busy: async (running) => !!(await kind.busy?.(id, running.address!)),
    });
  }

  get state(): SleepState | 'terminal' {
    return this.sleeper.state;
  }

  // Runs `fn` with the address of the started container; the first use starts it (FN-8).
  use<T>(fn: (address: string) => Promise<T>): Promise<T> {
    return this.sleeper.use((running) => fn(running.address!));
  }

  // A sign of use on a connection that stays open (HA-8).
  touch(): void {
    this.sleeper.touch();
  }

  start(): Promise<void> {
    return this.sleeper.start();
  }

  stop(): Promise<void> {
    return this.sleeper.stop();
  }

  // Stops it and changes what defines it: nothing starts it before that is done.
  change(fn: () => void): Promise<void> {
    return this.sleeper.instead(async () => fn());
  }

  // The service is being removed (FN-12, HA-17).
  remove(): Promise<void> {
    return this.sleeper.remove();
  }

  // The last lines the container printed (FN-13).
  output(): string {
    return [...this.lines, ...(this.partial ? [mask(this.partial, this.secrets)] : [])].join('\n');
  }

  // Keeps what the container prints, line by line. A secret value of the service is masked as the
  // line is kept: an agent the admin lets read it must not find one there (FN-6, CON-2).
  private collect(stream: Duplex): void {
    const add = (chunk: Buffer) => {
      const parts = (this.partial + chunk.toString('utf8')).split('\n');
      this.partial = parts.pop()!.slice(-2000);
      this.lines.push(...parts.map((l) => mask(l, this.secrets).slice(0, 2000)));
      this.recent += parts.length;
      if (this.lines.length > OUTPUT_LINES) this.lines.splice(0, this.lines.length - OUTPUT_LINES);
    };
    docker.demux(stream, add, add);
    stream.on('error', () => {});
    // A line the container did not end is still one of this container, with its secrets.
    stream.on('close', () => { if (this.partial) add(Buffer.from('\n')); });
  }

  // The container of the service, but for how it is talked to.
  protected async container(stopped: AbortSignal): Promise<Omit<ContainerSpec, 'io'>> {
    const { get, image, container, what } = this.kind;
    const service = get(this.id);
    if (!service) throw new Error(`The ${what} no longer exists.`);
    if (service.sites) requireRooms();
    const spec = container(service);
    if (spec.gvisor) await requireGvisor();
    const ready = await ensureImage(image(service), stopped);
    stopped.throwIfAborted();
    return {
      ...spec,
      image: ready,
      env: [...service.env.map((e) => `${e.name}=${e.value}`), ...spec.env, `PORT=${PORT}`],
    };
  }

  private async open(stopped: AbortSignal): Promise<Running> {
    const { get, secrets, table } = this.kind;
    this.secrets = [...secretsOf(get(this.id)), ...(secrets?.(this.id) ?? [])];
    this.recent = 0;
    let running: Running | undefined;
    try {
      running = await startContainer({ ...(await this.container(stopped)), io: { port: PORT } });
      this.collect(running.stream);
      await unlessStopped(waitForPort(running.address!, running.stream, this.kind.readySeconds), stopped);
      const started = running;
      // The container ended on its own: clean up.
      running.stream.on('close', () => this.sleeper.lost(started));
      run(`UPDATE ${table} SET error = NULL WHERE id = ?`, this.id);
      return running;
    } catch (e: any) {
      if (running) await this.stopContainer(running.id);
      // That it was stopped meanwhile is not a failure of its own, which would be kept.
      if (stopped.aborted) throw stopped.reason;
      const printed = this.recent ? this.lines.slice(-Math.min(this.recent, 15)).join('\n').trim() : '';
      const reason = `${mask(e.message, this.secrets).slice(-4000)}${printed ? `\nOutput:\n${printed.slice(-4000)}` : ''}`;
      run(`UPDATE ${table} SET error = ?, output = ? WHERE id = ?`, reason, this.output(), this.id);
      throw new Error(reason);
    }
  }

  private async close(running: Running): Promise<void> {
    await this.kind.leaving?.(this.id, running.address!);
    await this.stopContainer(running.id);
    run(`UPDATE ${this.kind.table} SET output = ? WHERE id = ?`, this.output(), this.id);
  }

  protected async stopContainer(id: string): Promise<void> {
    const seconds = this.kind.get(this.id)?.stop_s ?? getSettings().stop_s;
    await stopContainer(id, seconds).catch((e) => console.error(`Could not stop the container of ${this.kind.what} ${this.id}: ${e.message}`));
  }
}

// ---------- requests ----------

// Where a request goes, for `http.request`.
function target(address: string): { host: string; port: string } {
  const { hostname, port } = new URL(address);
  return { host: hostname, port };
}

// One request of the hub itself, sent to the container directly.
export function ask(address: string, opts: { method: string; path: string; headers: Record<string, string>; body?: string; signal?: AbortSignal; most?: number }): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const { body, most = ANSWER_MAX, ...request } = opts;
    const req = http.request({ ...target(address), ...request }, (res) => {
      const chunks: Buffer[] = [];
      let size = 0;
      res.on('data', (c) => {
        size += c.length;
        if (size > most) req.destroy(new Error('The answer is too long.'));
        else chunks.push(c);
      });
      res.on('end', () => resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString('utf8') }));
      res.on('error', reject);
    });
    req.on('error', reject);
    req.end(body);
  });
}

// Headers that belong to one connection and are not passed on, in either direction.
const HOP_BY_HOP = new Set(['connection', 'keep-alive', 'proxy-connection', 'te', 'trailer', 'upgrade']);

export function passedOn(headers: http.IncomingHttpHeaders): http.OutgoingHttpHeaders {
  const out: http.OutgoingHttpHeaders = {};
  for (const [k, v] of Object.entries(headers)) if (!HOP_BY_HOP.has(k) && v !== undefined) out[k] = v;
  return out;
}

// The headers with which a request reaches a service: its own, where it came from, and the part of
// the path the hub removed (FN-4).
export function requestHeaders(req: http.IncomingMessage, prefix: string): http.OutgoingHttpHeaders {
  const pub = new URL(config.publicUrl);
  const forwarded = `for="${req.socket.remoteAddress ?? 'unknown'}";host=${pub.host};proto=${pub.protocol.slice(0, -1)}`;
  return {
    ...passedOn(req.headers),
    forwarded: req.headers.forwarded ? `${req.headers.forwarded}, ${forwarded}` : forwarded,
    'x-forwarded-prefix': prefix,
  };
}

type Pass = {
  // The headers of the answer to `to`, made of the ones it has.
  answerHeaders?: (headers: http.IncomingHttpHeaders) => http.OutgoingHttpHeaders;
  compress?: boolean;
  // Looks at what `from` says on its way. An error of it ends the request.
  through?: Transform;
  // Takes care of an answer that is not to be passed on as it is; undefined for one that is.
  instead?: (answer: http.IncomingMessage) => Promise<void> | undefined;
};

// Sends `from` to an address and the answer to `to`. Resolves when the answer has been passed on.
export function pipe(from: http.IncomingMessage, to: http.ServerResponse, address: string, path: string, headers: http.OutgoingHttpHeaders, { answerHeaders = passedOn, compress, through, instead }: Pass = {}): Promise<void> {
  return new Promise((resolve, reject) => {
    // The caller may have gone away while the container was starting.
    if (to.destroyed) return resolve();
    let answered = false;
    const { request } = address.startsWith('https:') ? https : http;
    const out = request({ ...target(address), method: from.method, path, headers }, (answer) => {
      answered = true;
      const other = instead?.(answer);
      if (other) return void other.then(resolve, reject);
      let smaller: Duplex | undefined;
      try {
        // Below 200 it is no answer: something else would follow, which nobody asked for.
        if (answer.statusCode! < 200) throw new Error(`It answered with status ${answer.statusCode}.`);
        const given = answerHeaders(answer.headers);
        if (compress) smaller = compressing(from, answer.statusCode!, given);
        to.writeHead(answer.statusCode!, given);
      } catch (e) {
        out.destroy();
        return reject(e);
      }
      if (smaller) answer.pipe(smaller).pipe(to);
      else answer.pipe(to);
      answer.on('end', resolve);
      answer.on('error', reject);
    });
    out.on('error', reject);
    out.on('close', () => { if (!answered) reject(new Error(NO_ANSWER)); });
    waitAnHour(out);
    // The caller went away: stop waiting for the answer.
    to.on('close', () => {
      if (!to.writableFinished) out.destroy();
      resolve();
    });
    if (!through) return void from.pipe(out);
    through.on('error', (e) => { reject(e); out.destroy(); });
    from.pipe(through).pipe(out);
  });
}

const NO_ANSWER = 'It closed the connection without an answer.';

// RUN-10: the hub waits for an answer for at most one hour.
function waitAnHour(out: http.ClientRequest): void {
  out.setTimeout(ANSWER_MS, () => out.destroy(new Error('There was no answer in time.')));
}

// The first byte of the messages with which the two sides of a WebSocket make sure that the other
// is still there: ping and pong.
const SIGNS_OF_LIFE = [0x89, 0x8a];

// Connects a WebSocket to the container: passes the request for it on, and then whatever the two
// sides say. Resolves when the connection stands; `said` is called for everything said on it.
export function connect(req: http.IncomingMessage, socket: net.Socket, head: Buffer, address: string, path: string, headers: http.OutgoingHttpHeaders, said: () => void): Promise<void> {
  return new Promise((resolve, reject) => {
    // The caller may have gone away while the container was starting, and may go before it answers.
    const left = new Error('The caller went away.');
    if (socket.destroyed || socket.readableEnded) return reject(left);
    const out = http.request({ ...target(address), method: req.method, path, headers: { ...headers, connection: 'Upgrade', upgrade: 'websocket' } });
    waitAnHour(out);
    const gone = () => out.destroy(left);
    for (const event of ['end', 'close']) socket.on(event, gone);
    out.on('upgrade', (answer, stream, first) => {
      const inner = stream as net.Socket;
      inner.setTimeout(0);
      for (const event of ['end', 'close']) socket.off(event, gone);
      const lines = ['HTTP/1.1 101 Switching Protocols'];
      for (let i = 0; i < answer.rawHeaders.length; i += 2) {
        if (/^(connection|upgrade|sec-websocket-.*)$/i.test(answer.rawHeaders[i])) lines.push(`${answer.rawHeaders[i]}: ${answer.rawHeaders[i + 1]}`);
      }
      socket.write(`${lines.join('\r\n')}\r\n\r\n`);
      if (first.length) socket.write(first);
      if (head.length) inner.write(head);
      for (const [from, to] of [[inner, socket], [socket, inner]]) {
        from.on('data', (chunk: Buffer) => { if (!SIGNS_OF_LIFE.includes(chunk[0])) said(); });
        from.on('error', () => {});
        from.on('close', () => to.destroySoon());
        from.pipe(to);
      }
      resolve();
    });
    out.on('response', (answer) => {
      answer.resume();
      reject(new Error(`It answered with status ${answer.statusCode}.`));
    });
    out.on('error', reject);
    out.on('close', () => reject(new Error(NO_ANSWER)));
    out.end();
  });
}
