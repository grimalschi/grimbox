// Shared test helpers: start a real hub process, call its operations, connect a real MCP client.
import crypto from 'node:crypto';
import { spawn, execFileSync, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, type Browser, type Page } from 'playwright';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { dump } from 'js-yaml';
import nodemailer from 'nodemailer';
import { WebSocket } from 'ws';
import type { Item } from '../src/chat-item.ts';
import { buildImage } from '../src/docker.ts';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const PASSWORD = 'test-password';

// Files run beside each other, and those of several worktrees too. Each names what it starts after itself, with the prefix
// of its worktree (dev/worktree.ts), and takes ports that are free. The ones for connections that go out are above these.
const own = path.join(ROOT, '.env.test');
if (fs.existsSync(own)) process.loadEnvFile(own);
export async function port(): Promise<number> {
  for (;;) {
    const one = crypto.randomInt(20_000, 32_000);
    const isFree = await new Promise<boolean>((resolve) => {
      const server = net.createServer().once('error', () => resolve(false)).listen(one, '0.0.0.0', () => server.close(() => resolve(true)));
    });
    if (isFree) return one;
  }
}

// The files of test/fixtures/<dir>, as the files of a container.
export function exampleFiles(dir: string): { path: string; content: string }[] {
  const base = path.join(ROOT, 'test', 'fixtures', dir);
  return fs.readdirSync(base).map((f) => ({ path: f, content: fs.readFileSync(path.join(base, f), 'utf8') }));
}

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// The hub serves the web interface as it was built, so a test that opens it builds it from the present source first.
let built = !!process.env.GRIMBOX_TEST_BUILT;
export function buildInterface(): void {
  if (built) return;
  execFileSync(process.execPath, [path.join(ROOT, 'node_modules/vite/bin/vite.js'), 'build', '--config', path.join(ROOT, 'web/vite.config.ts'), '--logLevel', 'error'], { stdio: 'inherit' });
  built = true;
}

export async function waitFor<T>(what: string, fn: () => Promise<T | undefined | false> | T | undefined | false, timeoutMs = 30_000): Promise<T> {
  const until = Date.now() + timeoutMs;
  for (;;) {
    const v = await fn();
    if (v) return v as T;
    if (Date.now() > until) throw new Error(`Timed out waiting for ${what}`);
    await sleep(200);
  }
}

export function docker(...args: string[]): string {
  return execFileSync('docker', args, { encoding: 'utf8' }).trim();
}

export type Hub = Awaited<ReturnType<typeof startHub>>;

// The address of the machine as containers on Docker's default network see it. A hub that listens
// there can be called back by the containers it runs.
export function dockerHostAddress(): string {
  return docker('network', 'inspect', 'bridge', '--format', '{{(index .IPAM.Config 0).Gateway}}');
}

// The images that a hub builds are gone with it, and Docker would build them anew for the next file. So they are kept here
// under names of their own, built from the same files in the same way.
const keeping = new Map<string, Promise<void>>();
export function keepImage(name: 'lent' | 'standard' | 'browser' | 'small'): Promise<void> {
  const file = (...at: string[]) => ({ path: at.at(-1)!, content: fs.readFileSync(path.join(ROOT, 'box', ...at), 'utf8') });
  const files = name === 'small' ? SMALL : name === 'lent' ? fs.readdirSync(path.join(ROOT, 'box/lent')).map((it) => file('lent', it)) : [file('Dockerfile')];
  if (!keeping.has(name)) keeping.set(name, buildImage(files, `grimbox-test-${name}`, name === 'standard' || name === 'browser' ? name : undefined));
  return keeping.get(name)!;
}

// With `network` the hub runs in a container on this Docker network and keeps its data in a volume, as
// Docker Compose runs it, but from the present source and with the runtime of the test.
export async function startHub(name: string, opts: { port?: number; dataDir?: string; prefix?: string; password?: string; host?: string; network?: string; env?: Record<string, string>; brokenOffAt?: string } = {}) {
  const p = opts.port ?? await port();
  const dataDir = opts.dataDir ?? path.join(ROOT, '.test-data', `${name}-${Date.now()}`);
  const prefix = opts.prefix ?? `${process.env.GRIMBOX_DOCKER_PREFIX ?? 'grimbox-test-'}${name}-`;
  const url = `http://${opts.host ?? 'localhost'}:${p}`;
  await Promise.all((['lent', 'standard', 'small'] as const).map(keepImage));
  let child: ChildProcess;
  let output = '';
  let password = opts.password ?? PASSWORD;

  async function launch(until = 'grimbox listening'): Promise<void> {
    const main = path.join(ROOT, 'src/main.ts');
    const env: Record<string, string> = {
      GRIMBOX_ADMIN_PASSWORD: password,
      GRIMBOX_PORT: String(p),
      GRIMBOX_HOST: opts.network ? '0.0.0.0' : opts.host ?? '127.0.0.1',
      GRIMBOX_PUBLIC_URL: url,
      GRIMBOX_DATA: opts.network ? '/data' : dataDir,
      GRIMBOX_DOCKER_PREFIX: prefix,
      ...opts.env,
    };
    const inContainer = () => ['run', '--rm', '--name', `${prefix}hub`, '--network', opts.network!, '-p', `127.0.0.1:${p}:${p}`,
      '-v', `${ROOT}:${ROOT}:ro`, '-v', `${process.execPath}:/runtime:ro`, '-v', `${prefix}data:/data`, '-v', '/var/run/docker.sock:/var/run/docker.sock',
      ...Object.entries(env).flatMap(([k, v]) => ['-e', `${k}=${v}`]), 'node:24-slim', '/runtime', main];
    child = opts.network
      ? spawn('docker', inContainer(), { stdio: ['ignore', 'pipe', 'pipe'] })
      : spawn(process.execPath, [main], { env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
    child.stdout!.on('data', (d) => { output += d; });
    child.stderr!.on('data', (d) => { output += d; });
    await waitFor(`the hub to say “${until}”`, () => output.includes(until), 20_000);
  }
  // An abrupt end: nothing is cleaned up.
  async function kill(): Promise<void> {
    const exited = new Promise((r) => child.once('exit', r));
    child.kill('SIGKILL');
    await exited;
  }
  // The first start can be broken off as soon as the hub says something.
  if (opts.brokenOffAt) {
    await launch(opts.brokenOffAt);
    await kill();
  }
  await launch();

  let cookie = '';
  // One request to the HTTP API (AD-6): the name of an operation and its input.
  async function post(name: string, input: unknown = {}): Promise<any> {
    const res = await fetch(`${url}/api/${name}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}) },
      body: JSON.stringify(input),
    });
    const setCookie = res.headers.get('set-cookie');
    if (setCookie) cookie = setCookie.split(';')[0];
    const data = await res.json();
    if (!res.ok) {
      const e: any = new Error(`${name}: ${res.status} ${data.error}`);
      e.status = res.status;
      throw e;
    }
    return data;
  }

  const hub = {
    url,
    port: p,
    dataDir,
    prefix,
    output: () => output,
    cookie: () => cookie,
    // Calls an operation as the web interface does.
    op: post,
    // Opens the admin's session.
    async signIn(given = password): Promise<void> {
      await post('login', { password: given });
    },
    signOut(): void {
      cookie = '';
    },
    // Graceful stop, as `docker stop` or Ctrl-C would do.
    async stop(): Promise<void> {
      if (child.exitCode !== null) return;
      const exited = new Promise((r) => child.once('exit', r));
      child.kill('SIGTERM');
      await exited;
    },
    kill,
    // Starts the hub again, with another admin password if one is given.
    async start(newPassword?: string): Promise<void> {
      output = '';
      if (newPassword) password = newPassword;
      await launch();
    },
    containers(): string[] {
      const out = docker('ps', '-a', '--filter', `label=grimbox.hub=${prefix}`, '--format', '{{.Names}}');
      return out ? out.split('\n') : [];
    },
    // Removes everything this hub created: containers, built images, data.
    async cleanup(): Promise<void> {
      await hub.stop();
      for (const c of hub.containers()) docker('rm', '-f', c);
      const images = docker('images', '--format', '{{.Repository}}:{{.Tag}}', '--filter', `reference=${prefix}*`);
      for (const i of images.split('\n').filter(Boolean)) docker('rmi', '-f', i);
      for (const v of docker('volume', 'ls', '--filter', `label=grimbox.hub=${prefix}`, '--format', '{{.Name}}').split('\n').filter(Boolean)) docker('volume', 'rm', '-f', v);
      if (opts.network) {
        docker('volume', 'rm', '-f', `${prefix}data`);
        for (const n of docker('network', 'ls', '--filter', `label=grimbox.hub=${prefix}`, '--format', '{{.Name}}').split('\n').filter(Boolean)) docker('network', 'rm', n);
      }
      fs.rmSync(dataDir, { recursive: true, force: true });
    },
  };
  return hub;
}

// A Docker network in the place of the internet, and on it one stand-in for all its sites: those with
// these names. What they present themselves with is in `certificate`, a file that a program can be told to trust.
export function madeUpInternet(name: string, sites: string[], env: string[] = []) {
  const prefix = `${process.env.GRIMBOX_DOCKER_PREFIX ?? 'grimbox-test-'}${name}-`;
  const [network, site, folder] = [`${prefix}internet`, `${prefix}site`, path.join(ROOT, '.test-data', `${prefix}${Date.now()}`)];
  fs.mkdirSync(folder, { recursive: true });
  const certificate = path.join(folder, 'cert.pem');
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '30', '-subj', '/CN=sites', '-addext', `subjectAltName=${sites.map((s) => `DNS:${s}`)}`, '-keyout', path.join(folder, 'key.pem'), '-out', certificate], { stdio: 'ignore' });
  fs.chmodSync(path.join(folder, 'key.pem'), 0o644);
  // Addresses that are kept for examples: they are nowhere, and count as ones of the internet all the
  // same. A test that runs beside this one has taken others.
  const isTaken = (subnet: string) => { try { docker('network', 'create', '--subnet', subnet, network); return false; } catch { return true; } };
  const subnets = ['192.0.2', '198.51.100', '203.0.113'].flatMap((net) => [0, 64, 128, 192].map((from) => `${net}.${from}/26`));
  while (isTaken(subnets.shift()!)) if (!subnets.length) throw new Error('There is no free network for the made-up internet.');
  docker('run', '-d', '--name', site, '--network', network, ...sites.flatMap((s) => ['--network-alias', s]), ...env.flatMap((e) => ['-e', e]),
    '-v', `${folder}:/certificate:ro`, '-v', `${path.join(ROOT, 'test/fixtures/site')}:/site:ro`, 'node:24-alpine', 'node', '/site/server.mjs');
  const remove = () => {
    docker('rm', '-f', site);
    docker('network', 'rm', network);
    fs.rmSync(folder, { recursive: true, force: true });
  };
  return { network, site, certificate, remove };
}

// ---------- a browser ----------

// Chromium drops what it is loading when a network comes or goes on the machine. Tests that run beside this one make
// networks all the time, so a page is loaded once more then.
const steady = (page: Page): Page => {
  for (const way of ['goto', 'reload'] as const) {
    const load = page[way].bind(page) as (...args: any[]) => Promise<any>;
    page[way] = (...args: any[]) => load(...args).catch(async (e) => {
      if (!/ERR_NETWORK_CHANGED/.test(e.message)) throw e;
      // First its own page comes, which says that there was an error.
      await sleep(500);
      return load(...args);
    });
  }
  return page;
};
export async function startBrowser(): Promise<Browser> {
  const browser = await chromium.launch();
  const [newPage, newContext] = [browser.newPage.bind(browser), browser.newContext.bind(browser)];
  browser.newPage = async (options) => steady(await newPage(options));
  browser.newContext = async (options) => {
    const context = await newContext(options);
    const open = context.newPage.bind(context);
    context.newPage = async () => steady(await open());
    return context;
  };
  return browser;
}

// ---------- boxes ----------

// A small container for boxes, which starts sooner than those of the hub.
export const SMALL = [{ path: 'Dockerfile', content: 'FROM node:24-alpine\nRUN apk add --no-cache git\n' }];

// Runs a command in the container of a box, and says whether it failed and what it printed. It goes on while this
// process serves others.
export function inBox(hub: Hub, id: number, command: string[], input = ''): Promise<{ failed: boolean; out: string; err: string }> {
  const child = spawn('docker', ['exec', '-i', '--user', '1000', `${hub.prefix}box-${id}`, ...command], { stdio: ['pipe', 'pipe', 'pipe'] });
  const said = { out: '', err: '' };
  child.stdout.on('data', (d) => { said.out += d; });
  child.stderr.on('data', (d) => { said.err += d; });
  child.stdin.on('error', () => {}).end(input);
  return new Promise((resolve) => child.on('close', (code) => resolve({ failed: code !== 0, out: said.out.trim(), err: said.err.trim() })));
}

// Puts files into the folder of a box that runs.
export async function put(hub: Hub, id: number, files: Record<string, string>): Promise<void> {
  for (const [name, content] of Object.entries(files)) {
    const { failed, err } = await inBox(hub, id, ['sh', '-c', 'mkdir -p "$(dirname "$0")" && cat > "$0"', `/workspace/${name}`], content);
    if (failed) throw new Error(err);
  }
}

// Waits until a box runs, or says why it does not.
export async function isUp(hub: Hub, id: number, timeoutMs = 240_000): Promise<void> {
  await waitFor(`box ${id} to run`, async () => {
    const { state, error } = await hub.op('box_get', { id });
    if (error) throw new Error(`The box could not be started: ${error}`);
    return state === 'running';
  }, timeoutMs);
}

// Wakes a box, which stays awake from then on.
export async function awake(hub: Hub, id: number): Promise<void> {
  await hub.op('box_update', { id, idle_s: 300 });
  if ((await hub.op('box_get', { id })).state !== 'running') await hub.op('box_restart', { id });
  await isUp(hub, id);
}

// Makes what a box offers take effect, as Claude in it would, and returns what the box is told.
export async function publish(hub: Hub, id: number, offers: object | string): Promise<string> {
  await put(hub, id, { 'box.yaml': typeof offers === 'string' ? offers : dump(offers, { noRefs: true }) });
  const { out, err } = await inBox(hub, id, ['hub', 'publish']);
  return out + err;
}

// Makes a box with these files in its folder, and publishes what it offers. An idle time holds from then on.
export async function makeBox(hub: Hub, name: string, { files = {}, offers, idle_s, ...more }: { files?: Record<string, string>; offers?: object | string; idle_s?: number; [field: string]: unknown } = {}): Promise<number> {
  const { id } = await hub.op('box_create', { name, container: 'own', files: SMALL, sites: null, ...more });
  await isUp(hub, id);
  await put(hub, id, files);
  const said = offers && await publish(hub, id, offers);
  if (said && /^NOTHING/.test(said)) throw new Error(said);
  if (idle_s) await hub.op('box_update', { id, idle_s });
  return id;
}

// The variables with which Claude Code in a box asks a stand-in in place of the model.
export const askingModel = ({ url }: { url: string }) => Object.entries({ ANTHROPIC_BASE_URL: url, ANTHROPIC_AUTH_TOKEN: 'any' }).map(([name, value]) => ({ name, value }));

// Talks with Claude in a box as the web interface does, in a new chat or in the one that is given.
export async function openChat(hub: Hub, box: number, chat: string = crypto.randomUUID()) {
  const socket = new WebSocket(`${hub.url.replace('http', 'ws')}/api/live`, { headers: { Cookie: hub.cookie() } });
  const heard: any[] = [];
  socket.on('message', (data) => { heard.push(JSON.parse(String(data))); });
  await new Promise<void>((resolve, reject) => { socket.once('open', resolve); socket.once('error', reject); });
  const send = (order: object) => socket.send(JSON.stringify({ box, ...order }));
  let turn = 0;
  // All that stands in the chat, as it is now.
  const items = async (): Promise<Item[]> => {
    send({ open: chat, turn: ++turn });
    return (await waitFor('the chat', () => heard.findLast((m) => m.chat?.id === chat && m.turn === turn))).chat.items;
  };
  return {
    id: chat, heard, items, send,
    // Says something, and returns what was done and said since then once Claude has ended its work.
    say: async (text: string): Promise<Item[]> => {
      const from = heard.length;
      const said = crypto.randomUUID();
      send({ to: chat, say: { id: said, text }, turn });
      await waitFor('Claude to end its work', () => {
        const states = heard.slice(from).filter((m) => m.id === chat && m.state).map((m) => m.state);
        return states.includes('working') && states.at(-1) === 'idle';
      }, 120_000);
      const all = await items();
      return all.slice(all.findIndex((item) => item.id === said) + 1);
    },
    close: () => socket.close(),
  };
}

// The slot of a box by its name, and connecting another box to it.
export const slotOf = async (hub: Hub, box: number, name: string) => (await hub.op('box_get', { id: box })).slots.find((s: any) => s.name === name);
export async function connect(hub: Hub, box: number, slot: { id: number }, values: Record<string, string> = {}, name?: string): Promise<{ id: number; name: string; error: string | null }> {
  return hub.op('slot_connect', { box_id: box, slot_id: slot.id, values, ...(name && { name }) });
}

// One of the connections of a box as Claude Code in it finds it: an MCP server at an address of the hub, with what
// proves which box it is. The box has to have been started once.
export function serverOf(hub: Hub, box: number, connection: string): { url: string; headers: Record<string, string> } {
  return JSON.parse(fs.readFileSync(path.join(hub.dataDir, 'boxes', String(box), 'system', 'managed-mcp.json'), 'utf8')).mcpServers[connection];
}
export async function clientOf(hub: Hub, box: number, connection: string): Promise<Client> {
  const { url, headers } = serverOf(hub, box, connection);
  const client = new Client({ name: 'test-box', version: '1.0.0' });
  await client.connect(new StreamableHTTPClientTransport(new URL(url), { requestInit: { headers } }));
  return client;
}

export function textOf(result: any): string {
  return (result.content ?? []).map((c: any) => c.text ?? '').join('\n');
}
// What a call returns, or why it was refused.
export async function call(client: Client, name: string, args: object = {}): Promise<any> {
  const r = await client.callTool({ name, arguments: args as Record<string, unknown> });
  return r.isError ? { refused: textOf(r) } : r.structuredContent ?? textOf(r);
}

// A box with the MCP server of test/fixtures/notes, a slot that shows all of its tools, and another box that is
// connected to it. `rules` are what restricts the tools, and can be changed with `restrict`.
const NOTES = ['add_note', 'list_notes', 'send_message', 'set_limit', 'token_status', 'fail', 'count_notes'];
type Rules = Record<string, object | null>;
const notesOffer = (rules: Rules, more: object) => ({ slots: { notes: { title: 'Notes', mcp: 'node programs/server.mjs', ephemeral: true, tools: { ...Object.fromEntries(NOTES.map((name) => [name, null])), ...rules }, ...more } } });
export async function setupNotes(hub: Hub, opts: { user?: string; values?: Record<string, string>; idle_s?: number; rules?: Rules; more?: object } = {}) {
  const { user = 'User' } = opts;
  const [{ content }] = exampleFiles('notes').filter(({ path }) => path === 'server.mjs');
  const more = { ...(opts.values && { needs: Object.fromEntries(Object.keys(opts.values).map((name) => [name, 'secret'])) }), ...opts.more };
  const [boxId, userId] = await Promise.all([
    makeBox(hub, `Notes of ${user}`, { files: { 'programs/server.mjs': content }, offers: notesOffer(opts.rules ?? {}, more), ...(opts.idle_s && { idle_s: opts.idle_s }) }), makeBox(hub, user),
  ]);
  const slot = await slotOf(hub, boxId, 'notes');
  const { id: connectionId, error } = await connect(hub, userId, slot, opts.values);
  if (error) throw new Error(`The connection does not work: ${error}`);
  return {
    boxId, userId, slotId: slot.id as number, connectionId, client: () => clientOf(hub, userId, 'notes'),
    restrict: (rules: Rules, others: object = {}) => publish(hub, boxId, notesOffer(rules, { ...more, ...others })),
  };
}

// The first thing that waits for the admin, and deciding about it.
export const waiting = (hub: Hub): Promise<any> => waitFor('something to decide', async () => (await hub.op('approval_list'))[0]);
export async function decide(hub: Hub, decision: 'approve' | 'always' | 'reject'): Promise<any> {
  const { id, request } = await waiting(hub);
  await hub.op('approval_decide', { id, decision });
  return request;
}

// Sends an email as the server of a service does, encrypted, and returns what the hub answers.
export function sendEmail(mailPort: number, email: Parameters<ReturnType<typeof nodemailer.createTransport>['sendMail']>[0], options: object = {}): Promise<string> {
  return nodemailer.createTransport({ host: '127.0.0.1', port: mailPort, requireTLS: true, tls: { rejectUnauthorized: false }, ...options })
    .sendMail(email).then(({ response }) => response, (e) => e.response ?? e.message);
}
