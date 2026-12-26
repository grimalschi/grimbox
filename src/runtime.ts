// The server behind a slot, as one connection uses it (sections 8 and 9): an MCP session with a program in a
// container or with a remote server, opened by the first call and closed after the idle time.
import type { Duplex } from 'node:stream';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { UnauthorizedError } from '@modelcontextprotocol/sdk/client/auth.js';
import { OAuthError } from '@modelcontextprotocol/sdk/server/auth/errors.js';
import { deserializeMessage, serializeMessage } from '@modelcontextprotocol/sdk/shared/stdio.js';
import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js';
import type { JSONRPCMessage } from '@modelcontextprotocol/sdk/types.js';
import type { Behind } from './box-file.ts';
import { Sleeper, Sleepers, type SleepState } from './containers.ts';
import { getBox, getConnection, run, type Connection, type ToolDef } from './db.ts';
import * as docker from './docker.ts';
import { fetchSite } from './door.ts';
import type { Entry } from './entries.ts';
import { LARGE_BODY } from './http.ts';
import { Lines } from './lines.ts';
import { mask, maskAll, secretsOf } from './mask.ts';
import { oauthProvider } from './oauth-client.ts';
import { Output } from './output.ts';
import { lasting, startServer, type Run } from './runs.ts';
import { aboutRefused, mayReach, siteName } from './sites.ts';
import { slotOf } from './slots.ts';
import { Terminal } from './terminal.ts';

export type RunState = SleepState | 'signing in';
// Why a server cannot be had, for the admin.
export class StartError extends Error {}

// The server behind the slot of a connection. The hub itself, Claude and a program that answers have none.
export const behindOf = (conn: Connection | undefined): Behind | undefined => conn && slotOf(conn)?.says?.server;

// ---------- values (CN-3, CN-5) ----------

// The values of a connection that its server needs now, and those that are missing.
const valuesFor = ({ needs }: Behind, { vals }: Connection) => Object.fromEntries(Object.keys(needs).filter((name) => vals[name]).map((name) => [name, vals[name]]));
export const missingIn = (behind: Behind, conn: Connection) => Object.keys(behind.needs).filter((name) => !conn.vals[name]);

const substitute = (text: string, values: Record<string, string>) => text.replace(/\$\{(\w+)\}/g, (_, name) => values[name] ?? '');

// ---------- the way to a remote server (MS-4) ----------

// Where the server is, as the box has written it: what stands before the path; '' for one that a command starts.
export const serverAt = ({ url = '' }: Behind): string => url.split('/', 3).join('/');

// The address of the remote server behind the slot of a connection, and what the hub asks it with. To where the admin has
// connected it the way is open. When the box names another server later, that is a site to the box like any other, and so
// is whatever a server leads to, such as the one at which one signs in.
export function wayTo(conn: Connection): { address: URL; fetch: (url: string | URL, init?: RequestInit) => Promise<Response> } {
  const { box_id: boxId, says } = slotOf(conn)!;
  const behind = says!.server!;
  const address = new URL(substitute(behind.url!, valuesFor(behind, conn)));
  const { name, sites } = getBox(boxId)!;
  if (!sites) return { address, fetch };
  const isConnected = conn.address === serverAt(behind);
  const site = siteName(address.hostname);
  if (!isConnected && !site) throw new StartError(`${address.hostname} is not a site, and ${name} is kept to a list of sites.`);
  if (!isConnected && !mayReach(boxId, site!)) throw new StartError(`${site} is not open to ${name}.`);
  return { address, fetch: (url, init) => (isConnected && new URL(url).origin === address.origin ? fetch(url, init) : fetchSite(url, init)) };
}

// What a server prints and answers, and what is said of it, has these secrets replaced by a mask where a box may read
// it: those of the connection, and those of its own box, which it finds among its variables.
function secretsIn(connectionId: number): string[] {
  const conn = getConnection(connectionId);
  const slot = conn && slotOf(conn);
  if (!slot?.says?.server) return [];
  const { tokens, client } = conn!.oauth;
  const own = Object.entries(slot.says.server.needs).filter(([, { kind }]) => kind === 'secret').map(([name]) => conn!.vals[name]);
  return [...own, tokens?.access_token, tokens?.refresh_token, client?.client_secret, ...secretsOf(getBox(slot.box_id))].filter(Boolean);
}
export const scrub = (text: string, connectionId: number): string => mask(text, secretsIn(connectionId));
export const scrubAll = <T>(value: T, connectionId: number): T => maskAll(value, secretsIn(connectionId));

// ---------- MCP over the input and output of a program (C-3) ----------

class ProgramTransport implements Transport {
  onclose?: () => void;
  onerror?: (e: Error) => void;
  onmessage?: (m: JSONRPCMessage) => void;
  private readonly stream: Duplex;
  private readonly complain: (text: string) => void;
  private closed = false;

  // `complain` hears what the program prints besides.
  constructor(stream: Duplex, complain: (text: string) => void) {
    this.stream = stream;
    this.complain = complain;
  }

  async start(): Promise<void> {
    const lines = new Lines();
    docker.demux(this.stream, (text) => {
      for (const line of lines.add(text)) {
        let message: JSONRPCMessage;
        try { message = deserializeMessage(line); } catch { continue; } // It printed something else.
        this.onmessage?.(message);
      }
      // A message without an end is waited for no longer.
      if (lines.length > LARGE_BODY) this.stream.destroy();
    }, this.complain);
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

// What a server answers is looked at where it is used. Here its patterns could keep the hub busy.
const UNCHECKED = { getValidator: () => (data: any) => ({ valid: true as const, data, errorMessage: undefined }) };

// How long calls that go on may take when a server is started anew.
const FINISH_MS = 20_000;

// What is open while the server runs: the MCP client, and the program behind it unless it is remote.
type Session = { client: Client; run?: Run };

class Runner {
  readonly id: number;
  // Runs the sign-in command in place of the server (CN-8).
  readonly signIn: Terminal;
  // What the server has printed since it was started last (MS-5).
  output: Output;
  private readonly sleeper: Sleeper<Session>;

  constructor(id: number) {
    this.id = id;
    this.output = new Output(() => secretsIn(id));
    this.sleeper = new Sleeper<Session>({
      open: () => this.open(),
      close: (session) => this.close(session),
      idleSeconds: () => {
        const conn = getConnection(id);
        return getBox((conn && slotOf(conn)?.box_id) ?? 0)?.idle_s ?? 0;
      },
    });
    this.signIn = new Terminal({
      what: 'sign-in',
      run: (work) => this.sleeper.instead(async () => {
        const { conn, slot, behind } = this.its();
        if (!behind.signin) throw new Error('This server has no sign-in command.');
        await lasting(await startServer(conn, slot, valuesFor(behind, conn), true), work);
      }),
    });
  }

  get state(): RunState {
    return this.signIn.open ? 'signing in' : this.sleeper.state;
  }

  // Runs `fn` with a started server; the first call starts it (RUN-1).
  use<T>(fn: (client: Client) => Promise<T>): Promise<T> {
    return this.sleeper.use((session) => fn(session.client));
  }

  // Starts the server (if not running) and reads its tools.
  start(): Promise<void> {
    return this.sleeper.start();
  }

  // Stops the server: the stop signal first, a kill after the stop time. A sign-in is ended too.
  stop(): Promise<void> {
    this.signIn.end();
    return this.sleeper.stop();
  }

  // Its idle time begins again.
  touch(): void {
    this.sleeper.touch();
  }

  // Starts it anew, if there is one behind the slot, to see what it says and whether it starts at all. The reason is
  // kept with the connection when it does not. Whoever waits for an answer still gets it.
  async tryOut(): Promise<void> {
    await this.sleeper.unused(FINISH_MS);
    await this.stop();
    if (behindOf(getConnection(this.id))) await this.start().catch(() => {});
  }

  // The connection is being removed (CN-10).
  remove(): Promise<void> {
    this.signIn.end();
    return this.sleeper.remove();
  }

  private its(): { conn: Connection; slot: Entry<'slots'>; behind: Behind } {
    const conn = getConnection(this.id);
    const slot = conn && slotOf(conn);
    if (!conn || !slot?.says?.server) throw new StartError(conn ? 'The slot is not offered any more.' : 'The connection no longer exists.');
    return { conn, slot, behind: slot.says.server };
  }

  private async open(): Promise<Session> {
    const began = Date.now();
    let boxId = 0;
    let started: Run | undefined;
    let transport: ProgramTransport | StreamableHTTPClientTransport | undefined;
    const output = this.output = new Output(() => secretsIn(this.id));
    try {
      const { conn, slot, behind } = this.its();
      boxId = slot.box_id;
      const missing = missingIn(behind, conn);
      if (missing.length) throw new StartError(`The admin has not entered ${missing.join(', ')}.`);
      const values = valuesFor(behind, conn);
      const client = new Client({ name: 'grimbox', version: '1.0.0' }, { jsonSchemaValidator: UNCHECKED });
      if (behind.url) {
        const { address, fetch } = wayTo(conn);
        transport = new StreamableHTTPClientTransport(address, {
          fetch,
          requestInit: { headers: Object.fromEntries(Object.entries(behind.headers).map(([name, value]) => [name, substitute(value, values)])) },
          authProvider: oauthProvider(this.id),
        });
      } else {
        started = await startServer(conn, slot, values);
        transport = new ProgramTransport(started.stream, (text) => output.add(text));
      }
      const session: Session = { client, run: started };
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
      // It is kept what the server says that it has, for as long as it sleeps. The slot says what of it is shown.
      const definitions: ToolDef[] = tools.map(({ name, title, description, inputSchema = { type: 'object' }, outputSchema, annotations }) => ({ name, title, description, inputSchema, outputSchema, annotations }));
      run('UPDATE connections SET error = NULL, tools = ? WHERE id = ?', JSON.stringify(definitions), this.id);
      return session;
    } catch (e: any) {
      const printed = output.text(15).trim();
      const reason = [scrub(this.describeFailure(e), this.id), started && scrub(aboutRefused(boxId, began), this.id), printed && `Server output:\n${printed}`].filter(Boolean).join('\n').slice(-4000);
      run('UPDATE connections SET error = ? WHERE id = ?', reason, this.id);
      await transport?.close().catch(() => {});
      started?.end();
      await started?.gone;
      throw new StartError(reason);
    }
  }

  // The program is stopped first, so that it sees the stop signal and not a closed input.
  private async close(session: Session): Promise<void> {
    session.run?.end();
    await session.run?.gone;
    await session.client.close().catch(() => {});
  }

  private describeFailure(e: any): string {
    // The server asked for authorization and has OAuth metadata, so the connection asks the admin to sign in.
    if (e instanceof UnauthorizedError && getConnection(this.id)?.oauth.needed) return 'The remote server requires sign-in. Sign in with this connection.';
    if (e instanceof OAuthError || e instanceof UnauthorizedError) {
      return `The remote server refused access, and OAuth sign-in could not be started (${e.constructor.name}${e.message ? `: ${e.message}` : ''}). ` +
        'Check the address, the headers and their values; for OAuth without automatic registration, enter a client ID.';
    }
    return String(e?.message ?? e);
  }
}

// The runner of each connection.
export const runners = new Sleepers((connectionId) => new Runner(connectionId));
