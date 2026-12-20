// The server of a connection: an MCP session over a container's standard input and output, or with a
// remote server, opened by the first call and closed after the idle time (sections 5, 6 and 12).
import type { Duplex } from 'node:stream';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { UnauthorizedError } from '@modelcontextprotocol/sdk/client/auth.js';
import { OAuthError } from '@modelcontextprotocol/sdk/server/auth/errors.js';
import { ReadBuffer, serializeMessage } from '@modelcontextprotocol/sdk/shared/stdio.js';
import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js';
import type { JSONRPCMessage } from '@modelcontextprotocol/sdk/types.js';
import * as docker from './docker.ts';
import { Sleeper, Sleepers, ensureImage, startContainer, stopContainer, type ContainerSpec, type ImageSource, type Running, type SleepState } from './containers.ts';
import { run, getConnection, getServer, getSettings, type Server, type Connection } from './db.ts';
import { refreshTools } from './tools.ts';
import { oauthProvider } from './oauth-client.ts';
import { mask } from './mask.ts';

export type RunState = SleepState | 'signing in';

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

// CON-2: text the hub keeps or passes on where an agent may read it has the secrets of the
// connection replaced by a mask, also when it quotes what the server printed.
export function scrub(text: string, connectionId: number): string {
  const conn = getConnection(connectionId);
  const server = conn?.server_id === null || !conn ? undefined : getServer(conn.server_id);
  if (!conn || !server) return text;
  const values = fieldValues(server, conn);
  return mask(text, [
    ...server.fields.filter((f) => f.secret).map((f) => values[f.name]),
    conn.oauth.tokens?.access_token, conn.oauth.tokens?.refresh_token, conn.oauth.client?.client_secret,
  ]);
}

function placeholdersIn(texts: string[]): Set<string> {
  const names = new Set<string>();
  for (const t of texts) for (const m of t.matchAll(PLACEHOLDER)) names.add(m[1]);
  return names;
}

function missingRequired(server: Server, values: Record<string, string>): string[] {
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

// ---------- the container of a connection ----------

// Where the image of a container server comes from.
export function imageSource(server: Server): ImageSource {
  return server.kind === 'image' ? { image: server.image } : { files: server.files, owner: `server-${server.id}` };
}

// The sub-folder of the hub's data that belongs to a connection (CON-5, CON-7).
export function connectionData(connectionId: number): string {
  return `connections/${connectionId}`;
}

// The container that runs the server, or the sign-in command in its place (SI-3).
async function containerSpec(server: Server, conn: Connection, io: 'stdio' | 'terminal'): Promise<ContainerSpec> {
  const values = fieldValues(server, conn);
  const filled = (items: string[]) => items.map((x) => substitute(x, values));
  const spec: ContainerSpec = {
    name: `conn-${conn.id}`,
    image: await ensureImage(imageSource(server)),
    env: containerEnv(server, values),
    data: connectionData(conn.id),
    io,
  };
  if (io === 'terminal') {
    spec.entrypoint = filled(server.signin);
    spec.command = [];
  } else {
    if (server.entrypoint.length) spec.entrypoint = filled(server.entrypoint);
    if (server.command.length) spec.command = filled(server.command);
  }
  return spec;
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
      try {
        this.buffer.append(chunk);
      } catch (e: any) {
        // The server sent more than the buffer takes without ending a message: give up on it.
        this.onerror?.(e);
        this.stream.destroy();
        return;
      }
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

// What is open while the server runs: the MCP client, and the container behind it unless it is remote.
type Session = { client: Client; container?: string };

class Runner {
  readonly id: number;
  // Set while a sign-in runs in place of the server: how to end it.
  private signInEnd: (() => void) | undefined;
  private readonly sleeper: Sleeper<Session>;

  constructor(id: number) {
    this.id = id;
    this.sleeper = new Sleeper<Session>({
      open: () => this.open(),
      close: (session) => this.close(session),
      idleSeconds: () => this.server()?.idle_s ?? getSettings().idle_s,
    });
  }

  get state(): RunState {
    return this.signInEnd ? 'signing in' : this.sleeper.state;
  }

  // Runs `fn` with a started server; the first call starts it (RUN-1).
  use<T>(fn: (client: Client) => Promise<T>): Promise<T> {
    return this.sleeper.use((session) => fn(session.client));
  }

  // Starts the server (if not running) and reads its tools (TL-1).
  start(): Promise<void> {
    return this.sleeper.start();
  }

  // Stops the server: the stop signal first, a kill after the stop time (RUN-3). A sign-in is ended too.
  stop(): Promise<void> {
    this.endSignIn();
    return this.sleeper.stop();
  }

  // The connection is being removed (CON-9).
  remove(): Promise<void> {
    this.endSignIn();
    return this.sleeper.remove();
  }

  endSignIn(): void {
    this.signInEnd?.();
  }

  private server(): Server | undefined {
    const conn = getConnection(this.id);
    return conn && conn.server_id !== null ? getServer(conn.server_id) : undefined;
  }

  private async open(): Promise<Session> {
    const conn = getConnection(this.id);
    const server = this.server();
    if (!conn || !server) throw new StartError('The connection no longer exists.');
    let container: Running | undefined;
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
        container = await startContainer(await containerSpec(server, conn, 'stdio'));
        transport = new ContainerTransport(container.stream);
      }
      const session: Session = { client, container: container?.id };
      // The server went away on its own (crash, exit): clean up.
      client.onclose = () => this.sleeper.lost(session);
      await client.connect(transport, { timeout: 120_000 });
      const tools: any[] = [];
      let cursor: string | undefined;
      let pages = 0;
      do {
        // A server that never ends its list must not keep the hub reading.
        if (++pages > 100) throw new Error('The server does not end its list of tools.');
        const page = await client.listTools(cursor ? { cursor } : undefined, { timeout: 120_000 });
        tools.push(...page.tools);
        cursor = page.nextCursor;
      } while (cursor);
      refreshTools(this.id, tools);
      run('UPDATE connections SET error = NULL WHERE id = ?', this.id);
      return session;
    } catch (e: any) {
      const reason = scrub(this.describeFailure(e, transport), this.id).slice(-4000);
      run('UPDATE connections SET error = ? WHERE id = ?', reason, this.id);
      await transport?.close().catch(() => {});
      if (container) await this.stopContainer(container.id);
      throw new StartError(reason);
    }
  }

  private async close(session: Session): Promise<void> {
    // Stop the container first so the server sees the stop signal, not a closed input.
    if (session.container) await this.stopContainer(session.container);
    await session.client.close().catch(() => {});
  }

  private async stopContainer(id: string): Promise<void> {
    const seconds = this.server()?.stop_s ?? getSettings().stop_s;
    await stopContainer(id, seconds).catch((e) => console.error(`Could not stop the container of connection ${this.id}: ${e.message}`));
  }

  private describeFailure(e: any, transport: unknown): string {
    // OA-1: the server asked for authorization and has OAuth metadata, so the connection asks the admin to sign in.
    if (e instanceof UnauthorizedError && getConnection(this.id)?.oauth.needed) {
      return 'The remote server requires sign-in. Sign in on the page of this connection.';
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

  // Runs the sign-in command in place of the server (SI-2, SI-3). `attach` is given the terminal of the
  // started command. Resolves when the command has ended or the sign-in was ended.
  signIn(attach: (terminal: Running) => void): Promise<void> {
    if (this.signInEnd) return Promise.reject(new Error('A sign-in for this connection is already running.'));
    if (!this.server()?.signin.length) return Promise.reject(new Error('This server has no sign-in command.'));
    let ended = false;
    let wake = () => {};
    this.signInEnd = () => { ended = true; wake(); };
    return this.sleeper.exclusive(async () => {
      let container: Running | undefined;
      try {
        await this.sleeper.closeNow();
        const conn = getConnection(this.id);
        const server = conn && this.server();
        if (!conn || !server?.signin.length) throw new Error('This server has no sign-in command.');
        if (ended) return;
        container = await startContainer(await containerSpec(server, conn, 'terminal'));
        const terminal = container;
        if (!ended) {
          await new Promise<void>((resolve) => {
            wake = resolve;
            terminal.stream.on('end', resolve);
            terminal.stream.on('close', resolve);
            attach(terminal);
          });
        }
      } finally {
        if (container) await this.stopContainer(container.id);
        this.signInEnd = undefined;
      }
    });
  }
}

// The runner of each connection.
export const runners = new Sleepers((connectionId) => new Runner(connectionId));
