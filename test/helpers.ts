// Shared test helpers: start a real hub process, talk to its API, connect a real MCP client.
import { spawn, execFileSync, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const PASSWORD = 'test-password';

// Ports 4580-4599 are for tests; files run one at a time.
let nextPort = 4580;
export function port(): number {
  return nextPort++;
}

export function exampleFiles(dir: string): { path: string; content: string }[] {
  const base = path.join(ROOT, 'test', 'fixtures', dir);
  return fs.readdirSync(base).map((f) => ({ path: f, content: fs.readFileSync(path.join(base, f), 'utf8') }));
}

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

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

export async function startHub(name: string, opts: { port?: number; dataDir?: string; prefix?: string } = {}) {
  const p = opts.port ?? port();
  const dataDir = opts.dataDir ?? path.join(ROOT, '.test-data', `${name}-${Date.now()}`);
  const prefix = opts.prefix ?? `${process.env.GRIMBOX_DOCKER_PREFIX ?? 'grimbox-test-'}${name}-`;
  const url = `http://localhost:${p}`;
  let child: ChildProcess;
  let output = '';

  async function launch(): Promise<void> {
    child = spawn(process.execPath, [path.join(ROOT, 'src/main.ts')], {
      env: {
        ...process.env,
        GRIMBOX_PORT: String(p),
        GRIMBOX_HOST: '127.0.0.1',
        GRIMBOX_PUBLIC_URL: url,
        GRIMBOX_DATA: dataDir,
        GRIMBOX_DOCKER_PREFIX: prefix,
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    child.stdout!.on('data', (d) => { output += d; });
    child.stderr!.on('data', (d) => { output += d; });
    await waitFor('the hub to listen', () => output.includes('grimbox listening'), 20_000);
  }
  await launch();

  let cookie = '';
  async function request(method: string, p: string, body?: unknown): Promise<any> {
    const res = await fetch(url + p, {
      method,
      headers: { 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const setCookie = res.headers.get('set-cookie');
    if (setCookie) cookie = setCookie.split(';')[0];
    const data = await res.json();
    if (!res.ok) {
      const e: any = new Error(`${method} ${p}: ${res.status} ${data.error}`);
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
    api: {
      get: (p: string) => request('GET', p),
      post: (p: string, b: unknown = {}) => request('POST', p, b),
      put: (p: string, b: unknown) => request('PUT', p, b),
      del: (p: string) => request('DELETE', p),
    },
    async setup(): Promise<void> {
      const s = await request('GET', '/api/session');
      if (!s.password_set) await request('POST', '/api/setup', { password: PASSWORD });
      else await request('POST', '/api/login', { password: PASSWORD });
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
    async start(): Promise<void> {
      output = '';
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
      fs.rmSync(dataDir, { recursive: true, force: true });
    },
  };
  return hub;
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

// Creates a files server from test/fixtures/<dir>, a connection, confirms and enables all tools,
// attaches it to a new endpoint and issues a key.
export async function setupNotes(hub: Hub, opts: { endpoint?: string; values?: Record<string, string>; idle_s?: number; connection?: string; evalCode?: boolean } = {}) {
  const server = await hub.api.post('/api/servers', {
    name: `Notes ${Date.now()}`,
    kind: 'files',
    files: exampleFiles('notes'),
    fields: [{ name: 'NOTES_TOKEN', description: 'Token', secret: true, required: false }],
    idle_s: opts.idle_s ?? null,
    stop_s: 5,
  });
  const conn = await hub.api.post('/api/connections', { name: opts.connection ?? 'notes', server_id: server.id, values: opts.values ?? {} });
  const detail = await hub.api.get(`/api/connections/${conn.id}`);
  if (detail.error) throw new Error(`Connection failed: ${detail.error}`);
  await hub.api.post(`/api/connections/${conn.id}/tools/confirm`, {});
  await hub.api.post(`/api/connections/${conn.id}/tools/enable`, { enabled: true });
  const ep = await hub.api.post('/api/endpoints', { name: opts.endpoint ?? 'main' });
  if (opts.evalCode) await hub.api.put(`/api/endpoints/${ep.id}`, { eval_code: true });
  await hub.api.post(`/api/endpoints/${ep.id}/attachments`, { connection_id: conn.id });
  const key = await hub.api.post(`/api/endpoints/${ep.id}/keys`, { label: 'test agent' });
  return { serverId: server.id, connectionId: conn.id, endpointId: ep.id, key: key.key, endpointUrl: `${hub.url}/mcp/${opts.endpoint ?? 'main'}` };
}

export async function toolId(hub: Hub, connectionId: number, name: string): Promise<number> {
  const d = await hub.api.get(`/api/connections/${connectionId}`);
  return d.tools.find((t: any) => t.name === name).id;
}
