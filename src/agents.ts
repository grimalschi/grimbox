// Hosted agents (section 16): a folder with everything that makes an agent, its interface included,
// and a container with Claude Code that works in it, under gVisor. The hub publishes what the
// container serves over HTTP at an address nobody can guess and keeps it apart from its own pages.
import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import type http from 'node:http';
import type net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as wait } from 'node:timers/promises';
import { promisify } from 'node:util';
import { claudeVariables, passToClaude } from './claude.ts';
import { config } from './config.ts';
import * as docker from './docker.ts';
import { Sleepers, asRoot, builtImageName, dataFolder, ensureImage, type ContainerSpec, type Running } from './containers.ts';
import { all, getAgent, getSettings, run, type Agent, type FileEntry, type Planned } from './db.ts';
import { bearer, callFromAgent, handleOwnEndpoint, type Caller } from './endpoint.ts';
import { checkTools, refreshAgentTools, toolsToTry } from './agent-tools.ts';
import { esc, page } from './html.ts';
import { HttpError, LARGE_BODY, SMALL_BODY, readJson, readText, sendHtml } from './http.ts';
import { addressOf, hasNewEmail, mailboxData, mailboxesOf, makeFolder } from './mail.ts';
import { ServiceRunner, ask, connect, pipe, requestHeaders } from './service.ts';
import { HUB_NAME, askFor, inOneLine, standingOf } from './sites.ts';
import { Terminal } from './terminal.ts';

// ---------- a new agent (HA-2) ----------

// What a new agent is given: the files for its container, the content of its two folders, and the
// interface of the template it is made from.
export const newAgent = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'agent');
export const newAgentFiles: FileEntry[] = [{ path: 'Dockerfile', content: fs.readFileSync(path.join(newAgent, 'Dockerfile'), 'utf8') }];
export const TEMPLATES = ['messenger', 'minimal'] as const;

// The data of an agent, as a sub-folder of the hub's data, and what is in it: the folder it works
// in and its home (HA-4).
export function agentData(agentId: number): string {
  return `agents/${agentId}`;
}
export const FOLDERS = { files: '/workspace', home: '/home/agent' };

// Whatever user a container has must be able to change what is in its folders. A program stays one.
export function openFolder(folder: string): void {
  for (const entry of fs.readdirSync(folder, { recursive: true, withFileTypes: true })) {
    const file = path.join(entry.parentPath, entry.name);
    if (!entry.isSymbolicLink()) fs.chmodSync(file, fs.statSync(file).mode | (entry.isDirectory() ? 0o777 : 0o666));
  }
}

// Puts there what a new agent begins with. From then on it belongs to the agent.
export function fillFolders(agentId: number, template: (typeof TEMPLATES)[number]): void {
  const data = dataFolder(agentData(agentId));
  if (fs.existsSync(data)) throw new Error(`${data} exists already and may belong to another agent.`);
  try {
    for (const name of Object.keys(FOLDERS)) fs.cpSync(path.join(newAgent, name), path.join(data, name), { recursive: true, verbatimSymlinks: true });
    fs.cpSync(path.join(newAgent, 'templates', template), path.join(data, 'files'), { recursive: true, verbatimSymlinks: true });
    openFolder(data);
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
export const SYSTEM = '/etc/claude-code';

// Where an agent finds the emails of its mailboxes, each mailbox a folder that it can only read (ML-6).
const MAIL = '/mail';
export function mailFolders(agentId: number): Record<string, string> {
  return Object.fromEntries(mailboxesOf(agentId).map(({ id, name }) => {
    makeFolder(id);
    return [`${MAIL}/${name}`, mailboxData(id)];
  }));
}

// Where a container reaches Claude and the endpoints of its agent; unknown until the hub listens there.
let forAgents: string | undefined;
export function agentsReachTheHubAt(address: string): void {
  forAgents = address;
}

// The endpoints whose tools an agent has (HA-15).
const endpointsOf = (agentId: number) => all<{ id: number; name: string }>(
  'SELECT e.id, e.name FROM agent_endpoints a JOIN endpoints e ON e.id = a.endpoint_id WHERE a.agent_id = ? ORDER BY e.name', agentId);

// ---------- a list of sites (HA-23) ----------

const QUIET = [
  // By themselves Claude Code and the command that drives the browser look for updates and plugins and
  // report on themselves. They are told not to, so that nobody is asked for sites that the agent does not
  // need.
  'CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1',
  'CLAUDE_CODE_DISABLE_OFFICIAL_MARKETPLACE_AUTOINSTALL=1',
  'AGENT_BROWSER_NO_VERSION_CHECK=1',
  // Claude Code gives a page up after half a minute in which nothing comes. Without this limit it tries
  // twice, for a minute each, while the admin decides: https://code.claude.com/docs/en/env-vars
  'CLAUDE_CODE_WEBFETCH_SILENCE_MS=0',
];

// What a container of the agent is given for it. What the admin has set is left as it is.
export const keptToList = (agent: Agent): Pick<ContainerSpec, 'guest'> & { env: string[] } => ({
  env: agent.sites ? QUIET.filter((v) => !agent.env.some(({ name }) => v.startsWith(`${name}=`))) : [],
  guest: agent.sites ? { what: 'agent', id: agent.id } : undefined,
});

// What the agent is told about it. How to ask for other sites it is told only if that is of use.
function aboutSites({ sites, sites_approval }: Agent): string {
  const isEvery = sites!.includes('*');
  const reached = isEvery ? 'every site over HTTP and HTTPS'
    : sites!.length ? `only these sites, over HTTP and HTTPS: ${sites!.map((site) => `\`${site}\``).join(', ')}` : 'no site';
  const [always, asking] = fs.readFileSync(path.join(newAgent, 'sites.md'), 'utf8').split('{asking}\n');
  return always.replace('{sites}', () => reached) + (sites_approval && !isEvery ? asking : '');
}

// Writes the part of an agent that is the hub's, anew for every start, and returns its folder. What
// runs beside the agent has a folder and a `token` of its own, and is `bare` when it is to have
// nothing of the agent (HA-26).
export function fillSystem(agent: Agent, sub = `${agentData(agent.id)}/system`, token = madeUp('token', agent.id), bare = false): string {
  const folder = dataFolder(sub);
  fs.rmSync(folder, { recursive: true, force: true });
  fs.cpSync(path.join(newAgent, 'system'), folder, { recursive: true });
  const notes = path.join(folder, 'CLAUDE.md');
  fs.writeFileSync(notes, fs.readFileSync(notes, 'utf8').replace('{name}', () => agent.name).replace('{browser}', () => `${config.publicUrl}/manage/agents/${agent.id}/browser`));
  const hub = agent.sites ? `http://${HUB_NAME}` : forAgents;
  const command = path.join(folder, 'hub');
  fs.writeFileSync(command, fs.readFileSync(command, 'utf8').replace('{token}', () => token).replace('{address}', () => hub ?? ''));
  const mailboxes = bare ? [] : mailboxesOf(agent.id);
  if (mailboxes.length) {
    const named = mailboxes.map((m) => `- \`${MAIL}/${m.name}/\`: ${addressOf(m)}`).join('\n');
    fs.appendFileSync(notes, fs.readFileSync(path.join(newAgent, 'mail.md'), 'utf8').replace('{mailboxes}', () => named).replace('{days}', String(getSettings().journal_days)));
  }
  if (agent.sites) fs.appendFileSync(notes, aboutSites(agent));
  const env = claudeVariables(agent, `${hub}`, token);
  const endpoints = bare ? [] : endpointsOf(agent.id);
  if (!hub && (endpoints.length || Object.keys(env).length)) throw new Error('The hub is not reachable for agents, so this one would have neither Claude nor the tools of its endpoints. The log of the hub says why.');
  const settings = path.join(folder, 'managed-settings.json');
  // Before it opens a site Claude Code asks Anthropic about it, whose site may not be on the list.
  const more = agent.sites && { skipWebFetchPreflight: true };
  fs.writeFileSync(settings, JSON.stringify({ ...JSON.parse(fs.readFileSync(settings, 'utf8')), env, ...more }, null, 2));
  // With this file Claude Code uses the servers in it and no others.
  if (endpoints.length) {
    const headers = { Authorization: `Bearer ${token}` };
    const mcpServers = Object.fromEntries(endpoints.map((e) => [e.name, { type: 'http', url: `${hub}/${e.id}`, headers }]));
    fs.writeFileSync(path.join(folder, 'managed-mcp.json'), JSON.stringify({ mcpServers }, null, 2));
  }
  // Whatever user the container has must be able to read it.
  fs.chmodSync(folder, 0o755);
  for (const entry of fs.readdirSync(folder, { recursive: true, withFileTypes: true })) fs.chmodSync(path.join(entry.parentPath, entry.name), entry.isDirectory() || entry.name === 'hub' ? 0o755 : 0o644);
  return sub;
}

// What runs for an agent in a container of its own, by what it proves itself with (HA-26). It is not
// taken for the agent: what is open for the one is not open for the other.
export type Apart = { agentId: number; credential: string; label: string; hasTools: boolean; depth: number };
const apart = new Map<string, Apart>();
export function admit(run: Apart): { token: string; dismiss: () => void } {
  const token = crypto.randomBytes(32).toString('base64url');
  apart.set(token, run);
  return { token, dismiss: () => { apart.delete(token); } };
}

const same = (given: string, right: string) => {
  const [a, b] = [given, right].map((text) => crypto.createHash('sha256').update(text).digest());
  return crypto.timingSafeEqual(a, b);
};

// Which agent, or what runs for one, sent a request to the address only containers reach. It
// proves itself with what the hub wrote into its part. `guest` is the one whose door it came through.
function whoAsks(req: http.IncomingMessage, guest?: number): { agentId: number; hasTools: boolean; caller: Caller } | undefined {
  const given = bearer(req) ?? '';
  const run = apart.get(given);
  if (run && ![undefined, run.agentId].includes(guest)) return undefined;
  if (run) return { agentId: run.agentId, hasTools: run.hasTools, caller: { label: run.label, credential: run.credential, depth: run.depth } };
  const agent = all<{ id: number; name: string }>('SELECT id, name FROM agents').find(({ id }) => (guest ?? id) === id && same(given, madeUp('token', id)));
  return agent && { agentId: agent.id, hasTools: true, caller: { label: `Agent: ${agent.name}`, credential: `agent:${agent.id}`, depth: 0 } };
}

// A request of an agent: to Claude, to one of its endpoints, for sites, or of the command `hub` (HA-29).
export async function handleFromAgent(req: http.IncomingMessage, res: http.ServerResponse, guest?: number): Promise<void> {
  if (guest && /^\/sites(?:\?|$)/.test(req.url ?? '')) return handleSites(req, res, guest);
  const [, endpoint, command, tool] = /^\/(?:(\d+)|(check|call)(?:\/([\w-]+))?)$/.exec(req.url ?? '') ?? [];
  const who = whoAsks(req, guest);
  const toClaude = /^\/claude(\/.*)$/.exec(req.url ?? '')?.[1];
  if (toClaude) return passToClaude(req, res, toClaude, getAgent(who?.agentId ?? guest ?? 0), !!who);
  const its = who?.hasTools ? endpointsOf(who.agentId) : [];
  if (!command) return handleOwnEndpoint(req, res, Number(endpoint ?? 0), its.some(({ id }) => id === Number(endpoint)) ? who!.caller : undefined);
  if (!who) throw new HttpError(403, 'The hub does not know this agent.');
  const text = await readText(req, LARGE_BODY);
  const say = (status: number, answer: string) => { res.writeHead(status, { 'Content-Type': 'text/plain; charset=utf-8' }).end(answer); };
  if (command === 'check') return say(200, checkTools(who.agentId));
  // Its own tools the agent can try, but not what runs beside it: one of them could change the agent.
  const own = apart.has(bearer(req) ?? '') ? undefined : toolsToTry(who.agentId);
  const { ok, answer } = await callFromAgent(res, its.map(({ id }) => id), own, who.caller, tool ?? '', text);
  return say(ok ? 200 : 422, answer);
}

// How long an interface may take to say something in a chat, its start included.
const SAY_MS = 300_000;

// Says something in a chat of an agent, which is woken for it.
async function say(agentId: number, chat: string, text: string): Promise<void> {
  const { status } = await requestAgent(agentId, '/say', { chat, text: `<grimbox>\n${text}\n</grimbox>` }, AbortSignal.timeout(SAY_MS));
  if (status !== 200) throw new Error(`its interface answered with status ${status}.`);
}

// Whether the interface of an agent can say something in this chat. In the terminal there is no interface.
async function canSay(agentId: number, chat: string): Promise<boolean> {
  if (agentRunners.state(agentId) !== 'running') return false;
  return requestAgent(agentId, '/say', { chat }, AbortSignal.timeout(PING_MS)).then(({ status }) => status === 200, () => false);
}

const HOW_TO_ASK = 'Name the sites, and say in a few words what you need them for: --json \'{"sites": ["<site>", "<site>"], "why": "<what for>"}\'';

// An agent that is kept to a list of sites asks for others by their names, or how they stand (HA-23).
async function handleSites(req: http.IncomingMessage, res: http.ServerResponse, id: number): Promise<void> {
  const answer = (status: number, text: string) => {
    res.writeHead(status, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end(`${text}\n`);
  };
  // A page that is open in a browser of the agent must not ask in its place.
  if (req.headers.origin) return answer(403, 'This is not for web pages.');
  const owner = { what: 'agent' as const, id };
  const asked = await readJson(req, SMALL_BODY).catch(() => null);
  if (asked === undefined) return answer(200, standingOf(owner));
  const names: string[] = Array.isArray(asked?.sites) ? asked.sites.filter((name: unknown) => name && typeof name === 'string').slice(0, 100) : [];
  const why = typeof asked?.why === 'string' ? inOneLine(asked.why) : '';
  if (!names.length || !why) return answer(400, HOW_TO_ASK);
  const chat = new URL(req.url!, 'http://hub').searchParams.get('chat') ?? '';
  const tell = (text: string) => void say(id, chat, text).catch((e) => console.error(`Agent ${id} could not be told what was decided: ${e.message}`));
  answer(200, await askFor(owner, names, why, chat && await canSay(id, chat) ? { id: chat, tell } : undefined));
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

// What the hub has of an agent for as long as something runs for it beside it (HA-26).
export const runsOf = (agentId: number) => `${agentData(agentId)}/runs`;
let made = 0;
export const nextRun = () => ++made;

// Deletes a folder of a run. Some of it belongs to the kernel, or to whoever the container ran as.
export async function discard(agentId: number, sub: string, image?: string): Promise<void> {
  const failed = await fs.promises.rm(dataFolder(sub), { recursive: true, force: true }).then(() => undefined, (e) => e);
  const agent = getAgent(agentId);
  if (!failed || !(image ?? agent)) return;
  await asRoot(image ?? builtImageName(`agent-${agentId}`, agent!.files), path.posix.dirname(sub), ['rm', '-rf', path.posix.basename(sub)])
    .catch((e) => console.error(`The folder ${dataFolder(sub)} has to be deleted by hand: ${e.message}`));
}

// At start the hub deletes what the runs of an earlier one have left.
export async function removeOldRuns(): Promise<void> {
  for (const { id } of all<{ id: number }>('SELECT id FROM agents')) if (fs.existsSync(dataFolder(runsOf(id)))) await discard(id, runsOf(id));
}

class AgentRunner extends ServiceRunner<Agent> {
  // Runs in place of the interface, so that an agent whose interface is broken can be repaired (HA-13).
  readonly terminal: Terminal;
  // What runs for the agent at this moment (HA-26).
  readonly runs = new Set<{ end: () => void; gone: Promise<void> }>();
  // How many times in a row the interface has not said whether the agent is at work.
  private silent = 0;
  // What it said when somebody looked at the list last.
  private said: { status?: unknown } | undefined;
  // A copy of the folders of the agent that is right for as long as it sleeps, and how many use each copy.
  private copied: string | undefined;
  private copying: Promise<string> | undefined;
  private wanting = 0;
  private readonly users = new Map<string, number>();
  // Nothing more is started for an agent that is being removed.
  isLeaving = false;

  constructor(agentId: number) {
    super({
      what: 'agent',
      table: 'agents',
      get: getAgent,
      image: ({ id, files }) => ({ files, owner: `agent-${id}` }),
      // An agent may have to install the packages of its interface, also over a slow line.
      readySeconds: 300,
      secrets: (id) => [madeUp('key', id), madeUp('secret', id), madeUp('token', id)],
      container: (agent) => {
        const system = fillSystem(agent);
        const { env, guest } = keptToList(agent);
        return {
          name: `agent-${agent.id}`,
          folders: Object.fromEntries(Object.entries(FOLDERS).map(([name, target]) => [target, `${agentData(agent.id)}/${name}`])),
          readOnly: { [SYSTEM]: system, ...mailFolders(agent.id) },
          env: [`GRIMBOX_SECRET=${madeUp('secret', agent.id)}`, ...env],
          gvisor: true,
          guest,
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

  // The agent may change its folders from now on.
  protected override container(stopped: AbortSignal): ReturnType<ServiceRunner<Agent>['container']> {
    const old = this.copied;
    this.copied = undefined;
    if (old && !this.wanting && !this.users.get(old)) void discard(this.id, old);
    return super.container(stopped);
  }

  // Runs `work` with a copy of the folders of the agent as they are at this moment, which nobody
  // changes (HA-26). An agent that sleeps is copied once. One that is awake is held still
  // meanwhile, so that no file is caught half written and no link is put in the place of a folder.
  async withCopy<T>(work: (copy: string) => Promise<T>): Promise<T> {
    let copy: string;
    this.wanting++;
    try {
      this.copying ??= this.sleeper.undisturbed((running) => this.copy(running)).finally(() => { this.copying = undefined; });
      copy = await this.copying;
      this.users.set(copy, (this.users.get(copy) ?? 0) + 1);
    } finally {
      this.wanting--;
    }
    try {
      return await work(copy);
    } finally {
      const left = this.users.get(copy)! - 1;
      if (left) this.users.set(copy, left);
      else {
        this.users.delete(copy);
        if (copy !== this.copied) void discard(this.id, copy);
      }
    }
  }

  private async copy(running: Running | undefined): Promise<string> {
    if (this.copied) return this.copied;
    const copy = `${runsOf(this.id)}/copy-${nextRun()}`;
    fs.mkdirSync(dataFolder(copy), { recursive: true });
    try {
      await this.held(running, () => copyFolders(this.id, Object.keys(FOLDERS), copy));
    } catch (e) {
      await discard(this.id, copy);
      throw e;
    }
    if (!running) this.copied = copy;
    return copy;
  }

  // Copies only the folder with the tools of the agent into the sub-folder `to` of the hub's data.
  copyTools(to: string): Promise<void> {
    return this.sleeper.undisturbed((running) => this.held(running, () => copyFolders(this.id, ['files/tools'], to)));
  }

  private async held<T>(running: Running | undefined, work: () => Promise<T>): Promise<T> {
    if (!running) return work();
    await docker.pauseContainer(running.id);
    try { return await work(); } finally { await docker.unpauseContainer(running.id); }
  }

  // Runs `work` with the container of the agent, which stays awake for as long as that takes.
  withContainer<T>(work: (id: string) => Promise<T>): Promise<T> {
    return this.sleeper.use((running) => work(running.id));
  }

  // Ends what runs for the agent and waits until nothing is left of it.
  private async endRuns(): Promise<void> {
    for (const { end } of this.runs) end();
    await Promise.all([...this.runs].map(({ gone }) => gone));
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
    if (!running) return;
    // What the agent has made for others since then is shown to the admin (HA-24).
    refreshAgentTools(this.id);
    this.said = await ping(this.id, running.address!, LOOK_MS) ?? this.said;
  }

  get isAtWork(): boolean {
    return this.state === 'running' && this.said?.status === 'HealthyBusy';
  }

  override stop(): Promise<void> {
    this.terminal.end();
    return super.stop();
  }

  override async change(fn: () => void): Promise<void> {
    this.terminal.end();
    await this.endRuns();
    return super.change(fn);
  }

  override async remove(): Promise<void> {
    this.isLeaving = true;
    this.terminal.end();
    await this.endRuns();
    return super.remove();
  }
}

// Copies some of the folders of an agent into the sub-folder `to` of the hub's data, with everything
// in them as it is, links as links.
async function copyFolders(agentId: number, folders: string[], to: string): Promise<void> {
  const data = agentData(agentId);
  const cwd = dataFolder(data);
  const there = folders.filter((folder) => fs.existsSync(path.join(cwd, folder)));
  if (!there.length) return;
  const what = [...there, path.posix.relative(data, to)];
  const run = promisify(execFile);
  // A hub that is not root can neither read all that belongs to others nor make a copy that is theirs.
  const uid = process.getuid!();
  if (uid && (await run('find', [...there, '!', '-uid', String(uid), '-print', '-quit'], { cwd })).stdout) {
    const image = await ensureImage({ files: getAgent(agentId)!.files, owner: `agent-${agentId}` });
    await asRoot(image, data, ['cp', '-a', ...what]);
  } else await run('cp', ['-a', '--reflink=auto', ...what], { cwd });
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

// A page that the hub shows while there is no interface says so to the web interface around it, which has
// nothing to keep then (HA-33).
const STAND_IN = `<script>addEventListener('message', ({ source, data }) => { if (source === parent && typeof data?.hidden === 'boolean') parent.postMessage({ standIn: true }, '*'); });</script>`;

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
    sendHtml(res, status, page('Agent', `<h1>${title}</h1>${more}${STAND_IN}`), {});
  };
  const forPerson = /^(GET|HEAD)$/.test(req.method!) && req.headers.accept?.includes('text/html');
  if (forPerson) {
    const state = await startForPage(agentId);
    if (state === 'starting') return say(200, 'The agent is starting', '<p class="muted">The first time takes a minute or two, because its container has to be built.</p>');
    if (state === 'terminal') return say(200, 'The terminal of the agent is open', '<p class="muted">It takes the place of the interface until it is closed.</p>');
    if (state === 'failed') return say(502, 'The agent could not be started', `<p>Correct it in its settings, or repair it in the terminal there.</p><pre class="code">${esc(getAgent(agentId)?.error)}</pre>`, false);
  }
  try {
    await agentRunners.of(agentId).use((address) => pipe(req, res, address, rest, headersFor(req, agentId, key), { answerHeaders: answerHeaders(req), compress: true }));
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
