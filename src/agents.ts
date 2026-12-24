// Hosted agents (section 16): a folder with everything that makes an agent, its interface included,
// and a container with Claude Code that works in it, under gVisor. The hub publishes what the
// container serves over HTTP at an address nobody can guess and keeps it apart from its own pages.
import crypto from 'node:crypto';
import fs from 'node:fs';
import type http from 'node:http';
import type net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as wait } from 'node:timers/promises';
import { config } from './config.ts';
import { Sleepers, dataFolder, type ContainerSpec } from './containers.ts';
import { all, getAgent, getSettings, run, type Agent, type FileEntry, type Planned } from './db.ts';
import { bearer, handleOwnEndpoint } from './endpoint.ts';
import { esc, page } from './html.ts';
import { sendHtml } from './http.ts';
import { addressOf, hasNewEmail, mailboxData, mailboxesOf, makeFolder } from './mail.ts';
import { ServiceRunner, ask, connect, pipe, requestHeaders } from './service.ts';
import { Terminal } from './terminal.ts';

// ---------- a new agent (HA-2) ----------

// What a new agent is given: the files for its container, the content of its two folders, and the
// interface of the template it is made from.
const newAgent = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'agent');
export const newAgentFiles: FileEntry[] = [{ path: 'Dockerfile', content: fs.readFileSync(path.join(newAgent, 'Dockerfile'), 'utf8') }];
export const TEMPLATES = ['messenger', 'minimal'] as const;

// The data of an agent, as a sub-folder of the hub's data, and what is in it: the folder it works
// in and its home (HA-4).
export function agentData(agentId: number): string {
  return `agents/${agentId}`;
}
const FOLDERS = { files: '/workspace', home: '/home/agent' };

// Puts there what a new agent begins with. From then on it belongs to the agent.
export function fillFolders(agentId: number, template: (typeof TEMPLATES)[number]): void {
  const data = dataFolder(agentData(agentId));
  if (fs.existsSync(data)) throw new Error(`${data} exists already and may belong to another agent.`);
  try {
    for (const name of Object.keys(FOLDERS)) fs.cpSync(path.join(newAgent, name), path.join(data, name), { recursive: true, verbatimSymlinks: true });
    fs.cpSync(path.join(newAgent, 'templates', template), path.join(data, 'files'), { recursive: true, verbatimSymlinks: true });
    // Whatever user the container has must be able to change it.
    for (const entry of fs.readdirSync(data, { recursive: true, withFileTypes: true })) {
      if (!entry.isSymbolicLink()) fs.chmodSync(path.join(entry.parentPath, entry.name), entry.isDirectory() ? 0o777 : 0o666);
    }
  } catch (e) {
    fs.rmSync(data, { recursive: true, force: true });
    throw e;
  }
}

// ---------- the container ----------

// What the hub makes up for an agent: the key in its address, the secret by which the agent
// recognises the hub, and the one by which the hub recognises the agent. They stay the same until
// the hub is started again.
const SEED = crypto.randomBytes(32);
const madeUp = (use: 'key' | 'secret' | 'token', agentId: number) => crypto.createHmac('sha256', SEED).update(`${use} ${agentId}`).digest('base64url');

// The header that carries the secret, which the container finds in GRIMBOX_SECRET (HA-7).
const fromHub = (agentId: number) => ({ 'x-grimbox-secret': madeUp('secret', agentId) });

// ---------- what comes from the hub (HA-16) ----------

// Where Claude Code looks for instructions and settings that are not the user's own.
const SYSTEM = '/etc/claude-code';

// Where an agent finds the emails of its mailboxes, each mailbox a folder that it can only read (ML-6).
const MAIL = '/mail';
function mailFolders(agentId: number): Record<string, string> {
  return Object.fromEntries(mailboxesOf(agentId).map(({ id, name }) => {
    makeFolder(id);
    return [`${MAIL}/${name}`, mailboxData(id)];
  }));
}

// Where a container reaches the endpoints of its agent; unknown until the hub listens there.
let forAgents: string | undefined;
export function agentsReachTheHubAt(address: string): void {
  forAgents = address;
}

// The endpoints whose tools an agent has (HA-15).
const endpointsOf = (agentId: number) => all<{ id: number; name: string }>(
  'SELECT e.id, e.name FROM agent_endpoints a JOIN endpoints e ON e.id = a.endpoint_id WHERE a.agent_id = ? ORDER BY e.name', agentId);

// Writes the part of an agent that is the hub's, anew for every start, and returns its folder.
function fillSystem(agent: Agent): string {
  const sub = `${agentData(agent.id)}/system`;
  const folder = dataFolder(sub);
  fs.rmSync(folder, { recursive: true, force: true });
  fs.cpSync(path.join(newAgent, 'system'), folder, { recursive: true });
  const notes = path.join(folder, 'CLAUDE.md');
  fs.writeFileSync(notes, fs.readFileSync(notes, 'utf8').replace('{name}', () => agent.name));
  const mailboxes = mailboxesOf(agent.id);
  if (mailboxes.length) {
    const named = mailboxes.map((m) => `- \`${MAIL}/${m.name}/\`: ${addressOf(m)}`).join('\n');
    fs.appendFileSync(notes, fs.readFileSync(path.join(newAgent, 'mail.md'), 'utf8').replace('{mailboxes}', () => named).replace('{days}', String(getSettings().journal_days)));
  }
  const endpoints = endpointsOf(agent.id);
  if (endpoints.length && !forAgents) throw new Error('The hub is not reachable for agents, so this one cannot have the tools of its endpoints. The log of the hub says why.');
  // With this file Claude Code uses the servers in it and no others.
  if (endpoints.length) {
    const headers = { Authorization: `Bearer ${madeUp('token', agent.id)}` };
    const mcpServers = Object.fromEntries(endpoints.map((e) => [e.name, { type: 'http', url: `${forAgents}/${e.id}`, headers }]));
    fs.writeFileSync(path.join(folder, 'managed-mcp.json'), JSON.stringify({ mcpServers }, null, 2));
  }
  // Whatever user the container has must be able to read it.
  fs.chmodSync(folder, 0o755);
  for (const name of fs.readdirSync(folder)) fs.chmodSync(path.join(folder, name), 0o644);
  return sub;
}

// A request of an agent to one of its endpoints, at the address only containers reach. The agent
// proves itself with what the hub wrote into its part.
export async function handleFromAgent(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
  const endpointId = Number(/^\/(\d+)$/.exec(req.url ?? '')?.[1]);
  const given = Buffer.from(bearer(req) ?? '');
  const agent = all<{ id: number; name: string }>('SELECT a.id, a.name FROM agent_endpoints e JOIN agents a ON a.id = e.agent_id WHERE e.endpoint_id = ?', endpointId || 0)
    .find(({ id }) => { const right = Buffer.from(madeUp('token', id)); return given.length === right.length && crypto.timingSafeEqual(given, right); });
  return handleOwnEndpoint(req, res, endpointId || 0, agent && { label: `Agent: ${agent.name}`, credential: `agent:${agent.id}` });
}

// ---------- signing in to Claude (HA-14) ----------

// In this variable Claude Code looks for a token to sign in with.
const CLAUDE_TOKEN = 'CLAUDE_CODE_OAUTH_TOKEN';
// The folder in which Claude Code keeps its sign-in. All agents have the same one, so whoever signs
// in in one of them has signed in for all. Copies would not do: what renews a sign-in works once,
// and only within one folder does Claude Code see to it that nobody else is renewing it.
const SIGN_IN = '/var/sign-in';
// The variables that name this folder. The first is for a plan of Claude, the second for an account
// of the Console. The first is not documented: https://github.com/anthropics/claude-code/issues/79223
const SIGN_IN_VARIABLES = ['CLAUDE_SECURESTORAGE_CONFIG_DIR', 'ANTHROPIC_CONFIG_DIR'];

// What the container of an agent is given for it. An agent with a token of its own has no part in
// the sign-in of the others.
function signIn({ env }: Agent): Pick<ContainerSpec, 'env' | 'folders'> {
  if (env.some((e) => e.name === CLAUDE_TOKEN)) return { env: [], folders: {} };
  return {
    env: SIGN_IN_VARIABLES.map((name) => `${name}=${SIGN_IN}`),
    folders: { [SIGN_IN]: 'agents/sign-in' },
  };
}

// ---------- the runner ----------

// How long the interface may take to say whether the agent is at work, and how many times in a row
// it may say nothing: the machine may be loaded, or the agent may be repairing the interface.
const PING_MS = 5000;
const SILENT_TIMES = 3;
// How long is waited for what is only told, not asked for a decision.
const LOOK_MS = 500;

// What an interface tells of its schedule, as far as it can be used (HA-19).
function planned(told: unknown): Planned[] {
  if (!Array.isArray(told)) return [];
  const text = (value: unknown) => (typeof value === 'string' ? value.trim().slice(0, 200) : '');
  return told.slice(0, 200).filter((it) => text(it?.name)).map((it) => {
    const next = new Date(text(it.next));
    const mail = Array.isArray(it.mail) ? it.mail.slice(0, 50).map(text).filter(Boolean) : [];
    return {
      name: text(it.name), when: text(it.when),
      ...(Number.isNaN(next.getTime()) ? {} : { next: next.toISOString() }),
      ...(mail.length && Number.isSafeInteger(it.after) ? { mail, after: it.after } : {}),
    };
  });
}

// Asks the interface how the agent is (HA-8). How many chats hold something that nobody has seen and
// what is planned is kept, so that it is known of an agent that sleeps.
async function ping(id: number, address: string, ms: number): Promise<{ status?: unknown } | undefined> {
  const answer = await ask(address, { method: 'GET', path: '/ping', headers: fromHub(id), signal: AbortSignal.timeout(ms) }).catch(() => undefined);
  if (!answer) return undefined;
  let told: any;
  try { told = JSON.parse(answer.body); } catch { /* An interface may know nothing of this. */ }
  const unread = Number.isSafeInteger(told?.unread) && told.unread > 0 ? told.unread : 0;
  const schedule = JSON.stringify(planned(told?.schedule));
  run('UPDATE agents SET unread = ?, schedule = ? WHERE id = ? AND (unread != ? OR schedule != ?)', unread, schedule, id, unread, schedule);
  return told ?? {};
}

// What the terminal of an agent runs: a shell that begins with Claude Code, if the container has it.
// So Claude Code can be ended, and put into the background and brought back, as in any terminal.
const SHELL = `cd /workspace
claude='claude --dangerously-skip-permissions'
command -v claude >/dev/null || claude=:
command -v bash >/dev/null && PROMPT_COMMAND="unset PROMPT_COMMAND; $claude" exec bash
$claude
exec sh`;

class AgentRunner extends ServiceRunner<Agent> {
  // Runs in place of the interface, so that an agent whose interface is broken can be repaired (HA-13).
  readonly terminal: Terminal;
  // How many times in a row the interface has not said whether the agent is at work.
  private silent = 0;

  constructor(agentId: number) {
    super({
      what: 'agent',
      table: 'agents',
      get: getAgent,
      image: ({ id, files }) => ({ files, owner: `agent-${id}` }),
      // At its first start an agent installs the packages of its interface, also over a slow line.
      readySeconds: 300,
      secrets: (id) => [madeUp('key', id), madeUp('secret', id), madeUp('token', id)],
      container: (agent) => {
        const { env, folders } = signIn(agent);
        return {
          name: `agent-${agent.id}`,
          folders: { ...Object.fromEntries(Object.entries(FOLDERS).map(([name, target]) => [target, `${agentData(agent.id)}/${name}`])), ...folders },
          readOnly: { [SYSTEM]: fillSystem(agent), ...mailFolders(agent.id) },
          env: [`GRIMBOX_SECRET=${madeUp('secret', agent.id)}`, ...env],
          gvisor: true,
          processors: 2,
          memoryGb: 4,
        };
      },
      // HA-8: an agent that works while nobody looks is not put to sleep.
      busy: async (id, address) => {
        const told = await ping(id, address, PING_MS);
        if (!told && ++this.silent < SILENT_TIMES) return true;
        this.silent = 0;
        return told?.status === 'HealthyBusy';
      },
      leaving: (id, address) => ping(id, address, LOOK_MS),
    }, agentId);
    this.terminal = new Terminal({
      what: 'terminal',
      // A repaired agent may start again.
      instead: async (fn) => {
        await this.sleeper.instead(fn);
        run('UPDATE agents SET error = NULL WHERE id = ?', agentId);
      },
      container: async (stopped) => {
        const { env, ...rest } = await this.container(stopped);
        return {
          ...rest,
          env: [...env, 'TERM=xterm-256color', 'COLORTERM=truecolor'],
          io: 'terminal',
          entrypoint: ['sh', '-c', SHELL],
          command: [],
          // What a shell is told when its terminal is closed; it does not end when it is told to stop.
          stopSignal: 'SIGHUP',
        };
      },
      stop: (container) => this.stopContainer(container),
    });
  }

  // HA-5: a start that failed is not repeated by whoever happens to have the interface open.
  override use<T>(fn: (address: string) => Promise<T>): Promise<T> {
    if (this.state === 'asleep' && getAgent(this.id)?.error) return Promise.reject(new Error('It could not be started. The settings of the agent say why.'));
    return super.use(fn);
  }

  override get state(): ServiceRunner<Agent>['state'] {
    return this.terminal.open ? 'terminal' : super.state;
  }

  // Reads what the interface tells at this moment. For the agent this is no use.
  async look(): Promise<void> {
    const running = this.sleeper.current;
    if (running) await ping(this.id, running.address!, LOOK_MS);
  }

  override stop(): Promise<void> {
    this.terminal.end();
    return super.stop();
  }

  override change(fn: () => void): Promise<void> {
    this.terminal.end();
    return super.change(fn);
  }

  override remove(): Promise<void> {
    this.terminal.end();
    return super.remove();
  }
}

// The runner of each agent.
export const agentRunners = new Sleepers((agentId) => new AgentRunner(agentId));

// A question of the hub to the interface of an agent, which is woken for it (HA-21).
export function requestAgent(agentId: number, path: string, body: unknown, signal: AbortSignal): ReturnType<typeof ask> {
  return agentRunners.of(agentId).use((address) => ask(address, { method: 'POST', path, headers: { ...fromHub(agentId), 'content-type': 'application/json' }, body: JSON.stringify(body), signal }));
}

// ---------- waking for the schedule (HA-19) and for emails (ML-7) ----------

const TICK_MS = 10_000;
// A running agent is also asked from time to time, in case the hub ends without asking it.
const ASK_MS = 60_000;
// An agent that was started for something and left it undone, or that cannot be started, is not
// started again and again.
const AGAIN_MS = 5 * 60_000;
const FAILED_AGAIN_MS = 60 * 60_000;
const woken = new Map<number, { at: number; what: string }>();
let asked = 0;

// Starts the agents for which something is due. What it is and how it is done is up to their interfaces.
export function wakeWhoIsDue(): void {
  // An email may still come while the hub stops.
  if (!waking) return;
  const now = Date.now();
  const isAsking = now - asked >= ASK_MS;
  if (isAsking) asked = now;
  for (const { id, schedule, error } of all<{ id: number; schedule: string; error: string | null }>('SELECT id, schedule, error FROM agents')) {
    const state = agentRunners.state(id);
    if (state === 'running' && isAsking) void agentRunners.of(id).look();
    if (state !== 'asleep') continue;
    const due = (JSON.parse(schedule) as Planned[]).filter(({ next, mail, after }) => (next ? Date.parse(next) <= now : mail && hasNewEmail(id, mail, after!)));
    if (!due.length) continue;
    const what = JSON.stringify(due.map(({ name, next, after }) => [name, next, after]));
    const last = woken.get(id);
    if (last && (error ? now - last.at < FAILED_AGAIN_MS : last.what === what && now - last.at < AGAIN_MS)) continue;
    woken.set(id, { at: now, what });
    // Why it could not be started is kept with the agent.
    agentRunners.of(id).start().catch(() => {});
  }
}

let waking: NodeJS.Timeout | undefined;
export function startWaking(): void {
  waking = setInterval(wakeWhoIsDue, TICK_MS);
}
export function stopWaking(): void {
  clearInterval(waking);
  waking = undefined;
}

// ---------- the address ----------

export function agentAddress(agentId: number): string {
  const { protocol, port } = new URL(config.publicUrl);
  const origin = config.agentDomain ? `${protocol}//${agentId}.${config.agentDomain}${port && `:${port}`}` : config.publicUrl;
  return `${origin}/agent/${agentId}-${madeUp('key', agentId)}/`;
}

// The agent to whose own name a request came (HA-18), or 0 if there is none of this name. At the
// name of the hub it is undefined.
export function agentNamed(host = ''): number | undefined {
  const name = host.toLowerCase().replace(/:\d+$/, '');
  if (!config.agentDomain || !name.endsWith(`.${config.agentDomain}`) || name === new URL(config.publicUrl).hostname) return undefined;
  const agentId = Number(/^[1-9]\d{0,14}$/.exec(name.slice(0, -config.agentDomain.length - 1))?.[0] ?? 0);
  return agentId && getAgent(agentId) ? agentId : 0;
}

// The identifier of the agent with this key in its address. At the name of an agent only its own is right.
function agentWithKey(key: string, host?: string): number | undefined {
  const agentId = Number(key.split('-', 1)[0]);
  if (![undefined, agentId].includes(agentNamed(host))) return undefined;
  const right = Buffer.from(`${agentId}-${madeUp('key', agentId)}`);
  const given = Buffer.from(key);
  return given.length === right.length && crypto.timingSafeEqual(given, right) && getAgent(agentId) ? agentId : undefined;
}

const NO_AGENT = 'There is no agent at this address.';

// ---------- requests ----------

// HA-7: the interface has the address of the hub, so the browser is told to treat it as a stranger
// there: it has no cookies and no storage, and it cannot reach the hub's own pages. At a name of its
// own it is one already, and may keep something in the browser.
const SANDBOX = 'sandbox allow-scripts allow-forms allow-popups allow-popups-to-escape-sandbox allow-modals allow-downloads';
// To a stranger the browser gives an answer only if the answer allows it. Who sends a request here
// knows the address, which is all it takes.
const ALLOWED = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': '*',
  'Access-Control-Allow-Headers': '*, Authorization',
  'Access-Control-Expose-Headers': '*',
};
// What an answer may say. Anything else, such as a cookie, would hold for the hub's own pages too.
// To some proxies, others are orders about files of the machine.
const ANSWER_HEADERS = /^(?:content-(?!security).*|x-(?!frame-options|accel-|sendfile|lighttpd-).*|accept-ranges|cache-control|etag|expires|last-modified|link|location|retry-after|vary)$/;

const answerHeaders = (req: http.IncomingMessage) => (headers: http.IncomingHttpHeaders): http.OutgoingHttpHeaders => {
  return {
    ...Object.fromEntries(Object.entries(headers).filter(([name]) => ANSWER_HEADERS.test(name))),
    ...ALLOWED,
    'Content-Security-Policy': [`${SANDBOX}${agentNamed(req.headers.host) ? ' allow-same-origin' : ''}`, ...[headers['content-security-policy'] ?? []].flat()],
    'Referrer-Policy': 'no-referrer',
  };
};

// The agent is not told what the browser says for the hub's own pages.
function headersFor(req: http.IncomingMessage, agentId: number, key: string): http.OutgoingHttpHeaders {
  const { cookie, origin, referer, ...headers } = requestHeaders(req, `/agent/${key}`);
  return { ...headers, ...fromHub(agentId) };
}

// How long a page waits for the container to start before the hub shows that it is starting. The
// first start builds the image, for which neither a person nor a proxy waits in silence.
const PATIENCE_MS = 3000;

// Starts the container for a page. A start that failed is not repeated until the admin asks for it (HA-5).
async function startForPage(agentId: number): Promise<'running' | 'starting' | 'failed' | 'terminal'> {
  const runner = agentRunners.of(agentId);
  if (runner.state === 'running' || runner.state === 'terminal') return runner.state;
  const failed = () => !!getAgent(agentId)?.error;
  if (runner.state === 'asleep' && failed()) return 'failed';
  // A start that was stopped, because the agent is started anew or removed, has not failed.
  const start = runner.start().then(() => 'running' as const, () => (failed() ? 'failed' as const : 'starting' as const));
  return Promise.race([start, wait(PATIENCE_MS, 'starting' as const, { ref: false })]);
}

// Passes a request for /agent/<key>/… on to the interface of the agent, with the key removed from the path.
export async function handleAgentRequest(req: http.IncomingMessage, res: http.ServerResponse, key: string, rest: string): Promise<void> {
  const agentId = agentWithKey(key, req.headers.host);
  if (agentId === undefined) {
    res.writeHead(404, { 'Content-Type': 'text/plain' });
    res.end(NO_AGENT);
    return;
  }
  if (req.method === 'OPTIONS' && req.headers['access-control-request-method']) {
    res.writeHead(204, ALLOWED);
    res.end();
    return;
  }
  // What a person sees while there is no interface. All but a failure passes, so it is looked at again.
  const say = (status: number, title: string, more: string, passes = true) => {
    if (passes) res.setHeader('Refresh', '2');
    sendHtml(res, status, page('Agent', `<h1>${title}</h1>${more}`), {});
  };
  const forPerson = /^(GET|HEAD)$/.test(req.method!) && req.headers.accept?.includes('text/html');
  if (forPerson) {
    const state = await startForPage(agentId);
    if (state === 'starting') return say(200, 'The agent is starting', '<p class="muted">The first time takes a minute or two, because its container has to be built.</p>');
    if (state === 'terminal') return say(200, 'The terminal of the agent is open', '<p class="muted">It takes the place of the interface until it is closed.</p>');
    if (state === 'failed') return say(502, 'The agent could not be started', `<p>Correct it in its settings, or repair it in the terminal there.</p><pre class="code">${esc(getAgent(agentId)?.error)}</pre>`, false);
  }
  try {
    await agentRunners.of(agentId).use((address) => pipe(req, res, address, rest, headersFor(req, agentId, key), answerHeaders(req), true));
  } catch (e: any) {
    if (res.headersSent) { res.destroy(); return; }
    if (forPerson) return say(502, 'The interface does not answer', '<p class="muted">The agent may be restarting it. If this stays, the agent can be repaired in the terminal in its settings.</p>');
    res.writeHead(502, { 'Content-Type': 'text/plain', ...ALLOWED });
    res.end(`The agent could not serve the request: ${String(e.message).split('\n')[0]}`);
  }
}

// The same for a request that opens a WebSocket.
export async function handleAgentUpgrade(req: http.IncomingMessage, socket: net.Socket, head: Buffer, key: string, rest: string): Promise<void> {
  socket.on('error', () => {});
  const agentId = agentWithKey(key, req.headers.host);
  try {
    if (agentId === undefined) throw new Error(NO_AGENT);
    const runner = agentRunners.of(agentId);
    await runner.use((address) => connect(req, socket, head, address, rest, headersFor(req, agentId, key), () => runner.touch()));
  } catch (e: any) {
    socket.write(`HTTP/1.1 502 Bad Gateway\r\nConnection: close\r\nContent-Type: text/plain\r\n\r\n${e.message}`);
    // Whoever asked is not waited for: nothing else would close the connection.
    socket.destroySoon();
  }
}
