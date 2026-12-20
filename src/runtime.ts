// Running servers: start on demand, sleep after idle time, one container per connection (section 12).
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import type { Duplex } from 'node:stream';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { UnauthorizedError } from '@modelcontextprotocol/sdk/client/auth.js';
import { OAuthError } from '@modelcontextprotocol/sdk/server/auth/errors.js';
import { ReadBuffer, serializeMessage } from '@modelcontextprotocol/sdk/shared/stdio.js';
import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js';
import type { JSONRPCMessage } from '@modelcontextprotocol/sdk/types.js';
import * as docker from './docker.ts';
import { config, containerLabels } from './config.ts';
import { run, getConnection, getServer, getSettings, type Server, type Connection } from './db.ts';
import { refreshTools } from './tools.ts';
import { oauthProvider } from './oauth-client.ts';

export type RunState = 'asleep' | 'starting' | 'running' | 'stopping' | 'signing in';

// ---------- values (SRV-6, SRV-7) ----------

export function fieldValues(server: Server, conn: Connection): Record<string, string> {
  const v: Record<string, string> = {};
  for (const f of server.fields) {
    const given = conn.vals[f.name];
    if (given !== undefined && given !== '') v[f.name] = given;
    else if (f.default !== undefined && f.default !== '') v[f.name] = f.default;
  }
  return v;
}

const PLACEHOLDER = /\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g;

export function substitute(text: string, values: Record<string, string>): string {
  return text.replace(PLACEHOLDER, (_, name) => values[name] ?? '');
}

function placeholdersIn(texts: string[]): Set<string> {
  const names = new Set<string>();
  for (const t of texts) for (const m of t.matchAll(PLACEHOLDER)) names.add(m[1]);
  return names;
}

export function missingRequired(server: Server, values: Record<string, string>): string[] {
  return server.fields.filter((f) => f.required && !(f.name in values)).map((f) => f.name);
}

function containerEnv(server: Server, values: Record<string, string>): string[] {
  const env = server.env.map((e) => `${e.name}=${substitute(e.value, values)}`);
  const named = placeholdersIn([...server.env.map((e) => e.value), ...server.command, ...server.entrypoint, ...server.signin]);
  const declared = new Set(server.env.map((e) => e.name));
  for (const [name, value] of Object.entries(values)) {
    if (!named.has(name) && !declared.has(name)) env.push(`${name}=${value}`);
  }
  return env;
}

// ---------- images (SRV-3, RUN-6, RUN-8) ----------

export function builtImageName(server: Server): string {
  const hash = crypto.createHash('sha256').update(JSON.stringify(server.files)).digest('hex').slice(0, 12);
  return `${config.dockerPrefix}server-${server.id}:${hash}`;
}

async function ensureImage(server: Server): Promise<string> {
  if (server.kind === 'image') {
    if (!(await docker.imageExists(server.image))) await docker.pullImage(server.image);
    return server.image;
  }
  const name = builtImageName(server);
  if (!(await docker.imageExists(name))) {
    if (!server.files.some((f) => f.path === 'Dockerfile')) throw new Error('The file list has no Dockerfile.');
    await docker.buildImage(server.files, name, containerLabels());
  }
  return name;
}

// ---------- data folders (CON-5, CON-7) ----------

export function dataFolder(connectionId: number): string {
  return path.join(config.dataDir, 'connections', String(connectionId));
}

function dataMount(connectionId: number): any {
  const dir = dataFolder(connectionId);
  fs.mkdirSync(dir, { recursive: true });
  // Any user an image runs as must be able to write its own data.
  fs.chmodSync(dir, 0o777);
  if (config.dataVolume) {
    return { Type: 'volume', Source: config.dataVolume, Target: '/data', VolumeOptions: { Subpath: `connections/${connectionId}` } };
  }
  return { Type: 'bind', Source: dir, Target: '/data' };
}

export function containerName(connectionId: number): string {
  return `${config.dockerPrefix}conn-${connectionId}`;
}

// Creates (but does not start) the container of a connection.
async function createContainer(server: Server, conn: Connection, opts: { tty: boolean; entrypoint?: string[] }): Promise<string> {
  const values = fieldValues(server, conn);
  const image = await ensureImage(server);
  const sub = (a: string[]) => a.map((x) => substitute(x, values));
  const cfg: any = {
    Image: image,
    Env: containerEnv(server, values),
    OpenStdin: true,
    StdinOnce: false,
    AttachStdin: true,
    AttachStdout: true,
    AttachStderr: true,
    Tty: opts.tty,
    Labels: { ...containerLabels(), 'grimbox.connection': String(conn.id) },
    HostConfig: {
      NanoCpus: 1_000_000_000,
      Memory: 2 * 1024 * 1024 * 1024,
      Mounts: [dataMount(conn.id)],
    },
  };
  if (opts.entrypoint) {
    cfg.Entrypoint = sub(opts.entrypoint);
    cfg.Cmd = [];
  } else {
    if (server.entrypoint.length) cfg.Entrypoint = sub(server.entrypoint);
    if (server.command.length) cfg.Cmd = sub(server.command);
  }
  // A container of an earlier, interrupted run may still hold the name.
  await docker.removeContainer(containerName(conn.id));
  return docker.createContainer(containerName(conn.id), cfg);
}

// ---------- MCP over a container's stdio (C-4) ----------

class ContainerTransport implements Transport {
  onclose?: () => void;
  onerror?: (e: Error) => void;
  onmessage?: (m: JSONRPCMessage) => void;
  private stream: Duplex;
  private buffer = new ReadBuffer();
  stderr = '';
  private closed = false;

  constructor(stream: Duplex) {
    this.stream = stream;
  }

  async start(): Promise<void> {
    docker.demux(this.stream, (chunk) => {
      this.buffer.append(chunk);
      for (;;) {
        let msg: JSONRPCMessage | null;
        try { msg = this.buffer.readMessage(); } catch { continue; } // not a JSON-RPC line: ignore
        if (!msg) break;
        this.onmessage?.(msg);
      }
    }, (chunk) => {
      this.stderr = (this.stderr + chunk.toString('utf8')).slice(-4000);
    });
    const end = () => {
      if (this.closed) return;
      this.closed = true;
      this.onclose?.();
    };
    this.stream.on('end', end);
    this.stream.on('close', end);
    this.stream.on('error', (e) => this.onerror?.(e));
  }

  async send(message: JSONRPCMessage): Promise<void> {
    this.stream.write(serializeMessage(message));
  }

  async close(): Promise<void> {
    this.stream.destroy();
  }
}

// ---------- one runner per connection ----------

export class StartError extends Error {}

class Runner {
  readonly id: number;
  state: RunState = 'asleep';
  client?: Client;
  containerId?: string;
  private active = 0;
  private idleTimer?: NodeJS.Timeout;
  private queue: Promise<unknown> = Promise.resolve();

  constructor(id: number) {
    this.id = id;
  }

  // Serializes start, stop and sign-in of this connection (RUN-5, SI-3).
  exclusive<T>(fn: () => Promise<T>): Promise<T> {
    const p = this.queue.then(fn, fn);
    this.queue = p.catch(() => {});
    return p;
  }

  // Runs `fn` with a started server; the first call starts it (RUN-1).
  async use<T>(fn: (client: Client) => Promise<T>): Promise<T> {
    this.active++;
    clearTimeout(this.idleTimer);
    try {
      const client = this.state === 'running' && this.client ? this.client : await this.exclusive(() => this.startLocked());
      return await fn(client);
    } finally {
      this.active--;
      this.scheduleIdle();
    }
  }

  private scheduleIdle(): void {
    clearTimeout(this.idleTimer);
    if (this.active > 0 || this.state !== 'running') return;
    const server = this.server();
    const idle = server?.idle_s ?? getSettings().idle_s;
    this.idleTimer = setTimeout(() => {
      if (this.active === 0 && this.state === 'running') this.stop().catch(() => {});
    }, idle * 1000);
    this.idleTimer.unref();
  }

  private server(): Server | undefined {
    const conn = getConnection(this.id);
    return conn ? getServer(conn.server_id) : undefined;
  }

  // Starts the server (if not running) and reads its tools (TL-1).
  start(): Promise<Client> {
    return this.exclusive(() => this.startLocked()).then((c) => { this.scheduleIdle(); return c; });
  }

  private async startLocked(): Promise<Client> {
    if (this.state === 'running' && this.client) return this.client;
    const conn = getConnection(this.id);
    if (!conn) throw new StartError('The connection no longer exists.');
    const server = getServer(conn.server_id)!;
    this.state = 'starting';
    let transport: ContainerTransport | StreamableHTTPClientTransport | undefined;
    try {
      const values = fieldValues(server, conn);
      const missing = missingRequired(server, values);
      if (missing.length) throw new StartError(`Required values are missing: ${missing.join(', ')}.`);
      const client = new Client({ name: 'grimbox', version: '1.0.0' });
      if (server.kind === 'remote') {
        const headers: Record<string, string> = {};
        for (const h of server.headers) headers[h.name] = substitute(h.value, values);
        transport = new StreamableHTTPClientTransport(new URL(substitute(server.url, values)), {
          requestInit: { headers },
          authProvider: oauthProvider(this.id),
        });
      } else {
        const id = await createContainer(server, conn, { tty: false });
        this.containerId = id;
        const stream = await docker.attachContainer(id);
        await docker.startContainer(id);
        transport = new ContainerTransport(stream);
      }
      const t = transport;
      client.onclose = () => {
        // The server went away on its own (crash, exit): clean up.
        if (this.client === client) this.exclusive(() => this.stopLocked()).catch(() => {});
      };
      await client.connect(t, { timeout: 120_000 });
      const tools: any[] = [];
      let cursor: string | undefined;
      do {
        const page = await client.listTools(cursor ? { cursor } : undefined, { timeout: 120_000 });
        tools.push(...page.tools);
        cursor = page.nextCursor;
      } while (cursor);
      refreshTools(this.id, tools);
      run('UPDATE connections SET error = NULL WHERE id = ?', this.id);
      this.client = client;
      this.state = 'running';
      return client;
    } catch (e: any) {
      const reason = this.describeFailure(e, transport);
      run('UPDATE connections SET error = ? WHERE id = ?', reason, this.id);
      this.client = undefined;
      await transport?.close().catch(() => {});
      await this.removeContainer(server);
      this.state = 'asleep';
      throw new StartError(reason);
    }
  }

  private describeFailure(e: any, transport: unknown): string {
    if (e instanceof UnauthorizedError || getConnection(this.id)?.oauth.authorization_url) {
      const conn = getConnection(this.id);
      if (conn?.oauth.authorization_url) return 'The remote server requires sign-in. Sign in on the page of this connection.';
    }
    let reason = String(e?.message ?? e);
    if (e instanceof OAuthError || e instanceof UnauthorizedError) {
      reason = `The remote server refused access, and OAuth sign-in could not be started (${e.constructor.name}${e.message ? `: ${e.message}` : ''}). ` +
        'Check the address, the headers and their values; for OAuth without automatic registration, enter a client ID.';
    }
    if (transport instanceof ContainerTransport && transport.stderr.trim()) {
      reason += `\nServer output:\n${transport.stderr.trim().split('\n').slice(-15).join('\n')}`;
    }
    return reason;
  }

  private async removeContainer(server: Server): Promise<void> {
    if (!this.containerId) return;
    const id = this.containerId;
    this.containerId = undefined;
    await docker.stopContainer(id, server.stop_s ?? getSettings().stop_s).catch(() => {});
    await docker.removeContainer(id).catch(() => {});
  }

  // Stops the server: the stop signal first, a kill after the stop time (RUN-3).
  stop(): Promise<void> {
    clearTimeout(this.idleTimer);
    return this.exclusive(() => this.stopLocked());
  }

  private async stopLocked(): Promise<void> {
    if (this.state === 'asleep') return;
    this.state = 'stopping';
    const client = this.client;
    this.client = undefined;
    const server = this.server();
    try {
      if (server?.kind === 'remote') {
        await client?.close().catch(() => {});
      } else {
        // Stop the container first so the server sees the stop signal, not a closed input.
        if (server) await this.removeContainer(server);
        await client?.close().catch(() => {});
      }
    } finally {
      this.state = 'asleep';
    }
  }

  // Runs the sign-in command in place of the server until `session` ends (SI-2, SI-3).
  signIn(session: (containerId: string, stream: Duplex) => Promise<void>): Promise<void> {
    clearTimeout(this.idleTimer);
    return this.exclusive(async () => {
      await this.stopLocked();
      const conn = getConnection(this.id)!;
      const server = getServer(conn.server_id)!;
      if (!server.signin.length) throw new Error('This server has no sign-in command.');
      this.state = 'signing in';
      try {
        const id = await createContainer(server, conn, { tty: true, entrypoint: server.signin });
        this.containerId = id;
        const stream = await docker.attachContainer(id);
        await docker.startContainer(id);
        await session(id, stream);
      } finally {
        await this.removeContainer(server);
        this.state = 'asleep';
      }
    });
  }
}

const runners = new Map<number, Runner>();

export function runner(connectionId: number): Runner {
  let r = runners.get(connectionId);
  if (!r) {
    r = new Runner(connectionId);
    runners.set(connectionId, r);
  }
  return r;
}

export function runState(connectionId: number): RunState {
  return runners.get(connectionId)?.state ?? 'asleep';
}

export async function forgetRunner(connectionId: number): Promise<void> {
  const r = runners.get(connectionId);
  if (r) await r.stop();
  runners.delete(connectionId);
}

// RUN-7: at start, remove containers of an earlier run; at stop, stop what this run started.
export async function removeLeftovers(): Promise<number> {
  const list = await docker.listContainers(`grimbox.hub=${config.dockerPrefix}`);
  for (const c of list) await docker.removeContainer(c.Id);
  return list.length;
}

export async function stopAll(): Promise<void> {
  await Promise.all([...runners.values()].map((r) => r.stop().catch(() => {})));
}
