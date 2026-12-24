// Shared test helpers: start a real hub process, call its operations, connect a real MCP client.
import { spawn, execFileSync, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import nodemailer from 'nodemailer';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const PASSWORD = 'test-password';

// Files run one at a time, each from port 4580 on. Tests that run beside others are given another
// range, another GRIMBOX_DOCKER_PREFIX, and a web interface that is built already. A worktree has a range
// and a prefix of its own (dev/worktree.ts).
const own = path.join(ROOT, '.env.test');
if (fs.existsSync(own)) process.loadEnvFile(own);
let nextPort = Number(process.env.GRIMBOX_TEST_PORT ?? 4580);
export function port(): number {
  return nextPort++;
}

// The files of test/fixtures/<dir>, as the files of a files server or of a function.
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

// With `network` the hub runs in a container on this Docker network and keeps its data in a volume, as
// Docker Compose runs it, but from the present source and with the runtime of the test.
export async function startHub(name: string, opts: { port?: number; dataDir?: string; prefix?: string; password?: string; host?: string; network?: string; env?: Record<string, string> } = {}) {
  const p = opts.port ?? port();
  const dataDir = opts.dataDir ?? path.join(ROOT, '.test-data', `${name}-${Date.now()}`);
  const prefix = opts.prefix ?? `${process.env.GRIMBOX_DOCKER_PREFIX ?? 'grimbox-test-'}${name}-`;
  const url = `http://${opts.host ?? 'localhost'}:${p}`;
  let child: ChildProcess;
  let output = '';
  let password = opts.password ?? PASSWORD;

  async function launch(): Promise<void> {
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
    await waitFor('the hub to listen', () => output.includes('grimbox listening'), 20_000);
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
    // An abrupt end: nothing is cleaned up.
    async kill(): Promise<void> {
      const exited = new Promise((r) => child.once('exit', r));
      child.kill('SIGKILL');
      await exited;
    },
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

// Keeps an image that the hub has built, so that the next run finds its layers.
export function keepImage(image: string, as: string): void {
  const [kept, before] = [`grimbox-test-cache:${as}`, docker('images', '-q', `grimbox-test-cache:${as}`)];
  docker('tag', image, kept);
  // One that something still uses stays.
  if (before && before !== docker('images', '-q', kept)) try { docker('rmi', before); } catch {}
}

// Gives a template the packages of its interface, as the image of the hub has them.
export function installPackages(template: string): void {
  const folder = `agent/templates/${template}/interface`;
  if (fs.existsSync(path.join(ROOT, folder, 'node_modules'))) return;
  docker('run', '--rm', '--user', `${process.getuid!()}`, '-e', 'HOME=/tmp', '-v', `${path.join(ROOT, 'agent')}:/agent`, '-w', `/${folder}`,
    'oven/bun:1-slim', 'bun', 'install', '--frozen-lockfile', '--config=/agent/files/interface/bunfig.toml');
}

// Keeps the packages of an interface with its template, where the agents of the next run find them.
// They are left alone while they are the right ones, because another test may be copying them.
export function keepPackages(folder: string, template: string): void {
  const kept = path.join(ROOT, 'agent/templates', template, 'interface/node_modules');
  const [mark, lock] = [path.join(kept, '.kept'), fs.readFileSync(path.join(folder, 'interface/bun.lock'), 'utf8')];
  if (fs.existsSync(mark) && fs.readFileSync(mark, 'utf8') === lock) return;
  fs.rmSync(kept, { recursive: true, force: true });
  fs.cpSync(path.join(folder, 'interface/node_modules'), kept, { recursive: true, verbatimSymlinks: true });
  fs.writeFileSync(mark, lock);
}

export async function mcpClient(endpointUrl: string, key: string): Promise<Client> {
  const client = new Client({ name: 'test-agent', version: '1.0.0' });
  await client.connect(new StreamableHTTPClientTransport(new URL(endpointUrl), {
    requestInit: { headers: { Authorization: `Bearer ${key}` } },
  }));
  return client;
}

export function textOf(result: any): string {
  return (result.content ?? []).map((c: any) => c.text ?? '').join('\n');
}

// Creates a files server from test/fixtures/notes, a connection, confirms and enables all tools,
// attaches it to a new endpoint and issues a key.
export async function setupNotes(hub: Hub, opts: { endpoint?: string; values?: Record<string, string>; idle_s?: number; connection?: string; evalCode?: boolean } = {}) {
  const server = await hub.op('server_create', {
    name: `Notes ${Date.now()}`,
    kind: 'files',
    files: exampleFiles('notes'),
    fields: [{ name: 'NOTES_TOKEN', description: 'Token', secret: true, required: false }],
    idle_s: opts.idle_s ?? null,
    stop_s: 5,
  });
  const conn = await hub.op('connection_create', { name: opts.connection ?? 'notes', server_id: server.id, values: opts.values ?? {} });
  if (conn.error) throw new Error(`Connection failed: ${conn.error}`);
  await confirmTools(hub, conn.id);
  await hub.op('tool_enable', { connection_id: conn.id });
  const ep = await hub.op('endpoint_create', { name: opts.endpoint ?? 'main' });
  if (opts.evalCode) await hub.op('endpoint_update', { id: ep.id, eval_code: true });
  await hub.op('endpoint_attach', { endpoint_id: ep.id, connection_id: conn.id });
  const key = await hub.op('key_issue', { endpoint_id: ep.id, label: 'test agent' });
  return { serverId: server.id, connectionId: conn.id, endpointId: ep.id, key: key.key, endpointUrl: `${hub.url}/mcp/${opts.endpoint ?? 'main'}` };
}

// Confirms the definitions of a connection's tools as the admin does: after looking at them (TL-7).
export async function confirmTools(hub: Hub, connectionId: number, names?: string[]): Promise<void> {
  const { review } = await hub.op('connection_get', { id: connectionId });
  await hub.op('tool_confirm', { connection_id: connectionId, review, ...(names ? { names } : {}) });
}

// The two addresses that decide a waiting approval request; the hub hands them out like secrets (AD-11).
export async function approvalAddresses(hub: Hub, id: number): Promise<{ approve_url: string; reject_url: string }> {
  const address = async (name: string) => (await hub.op('secret_show', { kind: 'approval_address', id, name })).value;
  return { approve_url: await address('approve'), reject_url: await address('reject') };
}

// Sends an email as the server of a service does, encrypted, and returns what the hub answers.
export function sendEmail(mailPort: number, email: Parameters<ReturnType<typeof nodemailer.createTransport>['sendMail']>[0], options: object = {}): Promise<string> {
  return nodemailer.createTransport({ host: '127.0.0.1', port: mailPort, requireTLS: true, tls: { rejectUnauthorized: false }, ...options })
    .sendMail(email).then(({ response }) => response, (e) => e.response ?? e.message);
}

// Sets rules on one tool of a connection; what is not given stays as it is.
export function setRules(hub: Hub, connectionId: number, name: string, rules: Record<string, unknown>): Promise<unknown> {
  return hub.op('tool_rules_set', { connection_id: connectionId, name, ...rules });
}

// Creates a function from test/fixtures/function.
export async function setupFunction(hub: Hub, name: string, env: { name: string; value: string; secret?: boolean }[] = [], more: Record<string, unknown> = {}) {
  const fn = await hub.op('function_create', { name, kind: 'files', files: exampleFiles('function'), env: [{ name: 'NAME', value: name }, ...env], stop_s: 3, ...more });
  if (fn.error) throw new Error(`Function failed: ${fn.error}`);
  return fn.id as number;
}
