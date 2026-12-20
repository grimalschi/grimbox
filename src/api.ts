// The HTTP API of the hub (AD-6). The web interface uses nothing else.
import fs from 'node:fs';
import crypto from 'node:crypto';
import type http from 'node:http';
import { Ajv } from 'ajv';
import { auth as oauthFlow } from '@modelcontextprotocol/sdk/client/auth.js';
import { config } from './config.ts';
import {
  all, get, run, tx, getSettings, saveSettings, getServer, getConnection, parseServer, parseTool, isAvailable,
  type Server, type Field, type Settings,
} from './db.ts';
import { checkPassword, endSession, isAdmin, newSession, passwordIsSet, setPassword } from './auth.ts';
import { runner, runState, forgetRunner, dataFolder, builtImageName, fieldValues, substitute } from './runtime.ts';
import { toolsOf, confirmTools, enableTools } from './tools.ts';
import { allEndpointTools } from './endpoint.ts';
import { waitingRequests } from './approvals.ts';
import { oauthProvider, setManualClient, clearSignIn } from './oauth-client.ts';
import { periodText } from './calls.ts';
import * as docker from './docker.ts';

export class ApiError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

const bad = (msg: string) => new ApiError(400, msg);
const NAME = /^[A-Za-z0-9_-]{1,64}$/;
const IDENT = /^[A-Za-z_][A-Za-z0-9_]*$/;

type Handler = (p: Record<string, string>, body: any, url: URL, req: http.IncomingMessage, res: http.ServerResponse) => unknown;
const routes: { method: string; pattern: RegExp; keys: string[]; handler: Handler; open?: boolean }[] = [];

function route(method: string, path: string, handler: Handler, open = false): void {
  const keys: string[] = [];
  const pattern = new RegExp('^' + path.replace(/:(\w+)/g, (_, k) => { keys.push(k); return '([^/]+)'; }) + '$');
  routes.push({ method, pattern, keys, handler, open });
}

export async function handleApi(req: http.IncomingMessage, res: http.ServerResponse, url: URL, body: any): Promise<void> {
  for (const r of routes) {
    if (r.method !== req.method) continue;
    const m = r.pattern.exec(url.pathname);
    if (!m) continue;
    const params: Record<string, string> = {};
    r.keys.forEach((k, i) => { params[k] = decodeURIComponent(m[i + 1]); });
    try {
      if (!r.open && !isAdmin(req)) throw new ApiError(401, 'Sign in first.');
      const out = await r.handler(params, body ?? {}, url, req, res);
      res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify(out ?? { ok: true }));
    } catch (e: any) {
      const status = e instanceof ApiError ? e.status : 500;
      if (status === 500) console.error(e);
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: e?.message ?? String(e) }));
    }
    return;
  }
  res.writeHead(404, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({ error: 'Not found.' }));
}

// ---------- password and session (AD-3) ----------

route('GET', '/api/session', (_p, _b, _u, req) => ({ password_set: passwordIsSet(), signed_in: isAdmin(req) }), true);

route('POST', '/api/setup', (_p, b, _u, _req, res) => {
  if (passwordIsSet()) throw new ApiError(409, 'The password is already set.');
  if (typeof b.password !== 'string' || b.password.length < 8) throw bad('The password must have at least 8 characters.');
  setPassword(b.password);
  newSession(res);
}, true);

route('POST', '/api/login', (_p, b, _u, _req, res) => {
  if (!passwordIsSet()) throw new ApiError(409, 'Set a password first.');
  if (typeof b.password !== 'string' || !checkPassword(b.password)) throw new ApiError(401, 'The password is not correct.');
  newSession(res);
}, true);

route('POST', '/api/logout', (_p, _b, _u, req, res) => { endSession(req, res); }, true);

route('GET', '/api/summary', () => ({
  approvals_waiting: get<{ n: number }>(`SELECT COUNT(*) AS n FROM approvals WHERE status = 'waiting'`)!.n,
  tools_to_review: get<{ n: number }>('SELECT COUNT(*) AS n FROM tools WHERE missing = 0 AND (confirmed = 0 OR pending IS NOT NULL)')!.n,
}));

// ---------- servers (section 5) ----------

function strList(v: unknown, what: string): string[] {
  if (v === undefined || v === null) return [];
  if (!Array.isArray(v) || !v.every((x) => typeof x === 'string')) throw bad(`${what} must be a list of texts.`);
  return v;
}

function nameValues(v: unknown, what: string, nameRule?: RegExp): { name: string; value: string }[] {
  if (v === undefined || v === null) return [];
  if (!Array.isArray(v)) throw bad(`${what} must be a list.`);
  const out = v.map((x: any) => ({ name: String(x?.name ?? '').trim(), value: String(x?.value ?? '') }));
  for (const x of out) {
    if (!x.name) throw bad(`Every item of ${what} needs a name.`);
    if (nameRule && !nameRule.test(x.name)) throw bad(`'${x.name}' is not a valid name in ${what}.`);
  }
  return out;
}

function seconds(v: unknown, what: string): number | null {
  if (v === undefined || v === null || v === '') return null;
  const n = Number(v);
  if (!Number.isInteger(n) || n < 0) throw bad(`${what} must be a whole number of seconds.`);
  return n;
}

function normalizeServer(b: any): Omit<Server, 'id' | 'created_at'> {
  const kind = b.kind;
  if (!['image', 'files', 'remote'].includes(kind)) throw bad('Choose the kind of server.');
  const name = String(b.name ?? '').trim();
  if (!name) throw bad('The server needs a name.');
  const fields: Field[] = (Array.isArray(b.fields) ? b.fields : []).map((f: any) => {
    const field: Field = {
      name: String(f?.name ?? '').trim(),
      description: String(f?.description ?? ''),
      secret: !!f?.secret,
      required: !!f?.required,
    };
    if (f?.default !== undefined && f.default !== null && f.default !== '') field.default = String(f.default);
    if (!IDENT.test(field.name)) throw bad(`'${field.name}' is not a valid field name (letters, digits and _, not starting with a digit).`);
    return field;
  });
  if (new Set(fields.map((f) => f.name)).size !== fields.length) throw bad('Two fields have the same name.');
  const s: Omit<Server, 'id' | 'created_at'> = {
    name, kind,
    image: kind === 'image' ? String(b.image ?? '').trim() : '',
    files: [],
    url: kind === 'remote' ? String(b.url ?? '').trim() : '',
    headers: kind === 'remote' ? nameValues(b.headers, 'the headers') : [],
    entrypoint: kind === 'remote' ? [] : strList(b.entrypoint, 'The entry point'),
    command: kind === 'remote' ? [] : strList(b.command, 'The command'),
    env: kind === 'remote' ? [] : nameValues(b.env, 'the environment', IDENT),
    fields,
    signin: kind === 'remote' ? [] : strList(b.signin, 'The sign-in command'),
    idle_s: seconds(b.idle_s, 'The idle time'),
    stop_s: seconds(b.stop_s, 'The stop time'),
  };
  if (kind === 'image' && !s.image) throw bad('Enter the image reference, for example mcp/time.');
  if (kind === 'files') {
    if (!Array.isArray(b.files)) throw bad('A files server needs a list of files.');
    s.files = b.files.map((f: any) => ({ path: String(f?.path ?? '').trim().replace(/^\/+/, ''), content: String(f?.content ?? '') }));
    if (s.files.some((f) => !f.path || f.path.split('/').includes('..'))) throw bad('Every file needs a relative path.');
    if (new Set(s.files.map((f) => f.path)).size !== s.files.length) throw bad('Two files have the same path.');
    if (!s.files.some((f) => f.path === 'Dockerfile')) throw bad('One of the files must be the Dockerfile.');
  }
  if (kind === 'remote') {
    try {
      const u = new URL(substitute(s.url, {}));
      if (!/^https?:$/.test(u.protocol)) throw new Error();
    } catch { throw bad('Enter the address of the remote server, starting with http:// or https://.'); }
  }
  return s;
}

function serverSummary(s: Server): any {
  const used = all<{ id: number; name: string }>('SELECT id, name FROM connections WHERE server_id = ? ORDER BY name', s.id);
  const source = s.kind === 'image' ? s.image : s.kind === 'remote' ? s.url : `${s.files.length} file${s.files.length === 1 ? '' : 's'}`;
  return { ...s, source, connections: used };
}

route('GET', '/api/servers', () => all('SELECT * FROM servers ORDER BY name').map((r) => serverSummary(parseServer(r))));

route('GET', '/api/servers/:id', (p) => {
  const s = getServer(Number(p.id));
  if (!s) throw new ApiError(404, 'No such server.');
  return serverSummary(s);
});

function saveServerRow(s: Omit<Server, 'id' | 'created_at'>, id?: number): number {
  const vals = [s.name, s.kind, s.image, JSON.stringify(s.files), s.url, JSON.stringify(s.headers), JSON.stringify(s.entrypoint),
    JSON.stringify(s.command), JSON.stringify(s.env), JSON.stringify(s.fields), JSON.stringify(s.signin), s.idle_s, s.stop_s];
  if (get('SELECT 1 FROM servers WHERE name = ? AND id IS NOT ?', s.name, id ?? null)) throw bad('Another server has this name.');
  if (id === undefined) {
    return run(`INSERT INTO servers (name, kind, image, files, url, headers, entrypoint, command, env, fields, signin, idle_s, stop_s, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, ...vals, Date.now()).id;
  }
  run(`UPDATE servers SET name = ?, kind = ?, image = ?, files = ?, url = ?, headers = ?, entrypoint = ?, command = ?, env = ?, fields = ?,
    signin = ?, idle_s = ?, stop_s = ? WHERE id = ?`, ...vals, id);
  return id;
}

route('POST', '/api/servers', (_p, b) => ({ id: saveServerRow(normalizeServer(b)) }));

route('PUT', '/api/servers/:id', async (p, b) => {
  const old = getServer(Number(p.id));
  if (!old) throw new ApiError(404, 'No such server.');
  const s = normalizeServer(b);
  saveServerRow(s, old.id);
  // Running connections pick up the change at their next start.
  for (const c of all<{ id: number }>('SELECT id FROM connections WHERE server_id = ?', old.id)) await runner(c.id).stop();
  if (old.kind === 'files' && builtImageName(old) !== builtImageName(getServer(old.id)!)) await docker.removeImage(builtImageName(old)).catch(() => {});
});

route('DELETE', '/api/servers/:id', async (p) => {
  const s = getServer(Number(p.id));
  if (!s) throw new ApiError(404, 'No such server.');
  const used = all<{ name: string }>('SELECT name FROM connections WHERE server_id = ?', s.id);
  if (used.length) throw new ApiError(409, `The server is used by ${used.map((c) => c.name).join(', ')}. Remove those connections first.`);
  run('DELETE FROM servers WHERE id = ?', s.id);
  if (s.kind === 'files') await docker.removeImage(builtImageName(s)).catch(() => {});
});

// SRV-4: a Dockerfile that installs and starts a package.
route('POST', '/api/servers/package', (_p, b) => {
  const spec = String(b.package ?? '').trim();
  if (!/^[@A-Za-z0-9._/=<>~^+-]+$/.test(spec)) throw bad('Enter a package name, for example @modelcontextprotocol/server-everything.');
  if (b.manager === 'npm') {
    const name = spec.replace(/(.)@.*$/, '$1');
    return { files: [{ path: 'Dockerfile', content:
`FROM node:22-alpine
WORKDIR /app
RUN npm init -y >/dev/null && npm install --omit=dev ${spec}
ENTRYPOINT ["npx", "--no-install", "${name}"]
` }] };
  }
  if (b.manager === 'pypi') {
    const name = spec.split(/[=<>~\[ ]/)[0];
    return { files: [{ path: 'Dockerfile', content:
`FROM python:3.12-slim
RUN pip install --no-cache-dir ${spec}
ENTRYPOINT ["${name}"]
` }] };
  }
  throw bad('Choose npm or PyPI.');
});

// ---------- connections (section 6) ----------

function connectionSummary(c: any): any {
  const server = getServer(c.server_id)!;
  const tools = toolsOf(c.id);
  return {
    id: c.id,
    name: c.name,
    server: { id: server.id, name: server.name, kind: server.kind, source: server.kind === 'image' ? server.image : server.kind === 'remote' ? server.url : `${server.files.length} files` },
    state: runState(c.id),
    error: c.error,
    signin_needed: !!(typeof c.oauth === 'string' ? JSON.parse(c.oauth) : c.oauth)?.authorization_url,
    tools_total: tools.filter((t) => !t.missing).length,
    tools_available: tools.filter(isAvailable).length,
    tools_to_review: tools.filter((t) => !t.missing && (!t.confirmed || t.pending)).length,
    rules: tools.filter((t) => t.rule_schema || t.rule_code || t.rate_count || t.approval).length,
    endpoints: all('SELECT e.id, e.name FROM attachments a JOIN endpoints e ON e.id = a.endpoint_id WHERE a.connection_id = ? ORDER BY e.name', c.id),
  };
}

route('GET', '/api/connections', () => all('SELECT * FROM connections ORDER BY name').map(connectionSummary));

function cleanValues(server: Server, v: any): Record<string, string> {
  const out: Record<string, string> = {};
  for (const f of server.fields) {
    const x = v?.[f.name];
    if (x !== undefined && x !== null && x !== '') out[f.name] = String(x);
  }
  return out;
}

async function tryStart(id: number): Promise<void> {
  try { await runner(id).start(); } catch { /* the reason is stored with the connection (CON-3) */ }
}

route('POST', '/api/connections', async (_p, b) => {
  const name = String(b.name ?? '').trim();
  if (!NAME.test(name)) throw bad('The connection name may have letters, digits, _ and - (up to 64).');
  if (get('SELECT 1 FROM connections WHERE name = ?', name)) throw bad('Another connection has this name.');
  const server = getServer(Number(b.server_id));
  if (!server) throw bad('Choose a server.');
  const id = run('INSERT INTO connections (name, server_id, vals, created_at) VALUES (?, ?, ?, ?)',
    name, server.id, JSON.stringify(cleanValues(server, b.values)), Date.now()).id;
  await tryStart(id);
  return { id };
});

function connectionDetail(id: number): any {
  const c = getConnection(id);
  if (!c) throw new ApiError(404, 'No such connection.');
  const server = getServer(c.server_id)!;
  return {
    ...connectionSummary({ ...c }),
    values: c.vals,
    fields: server.fields,
    server: { ...connectionSummary({ ...c }).server, signin: server.signin.length > 0 },
    tools: toolsOf(id).map((t) => ({ ...t, available: isAvailable(t) })),
    oauth: server.kind === 'remote' ? {
      needed: !!c.oauth.authorization_url,
      signed_in: !!c.oauth.tokens,
      client_id: c.oauth.client?.manual ? c.oauth.client.client_id : '',
      client_secret: c.oauth.client?.manual ? c.oauth.client.client_secret ?? '' : '',
      registered: !!c.oauth.client && !c.oauth.client.manual,
    } : null,
    data_folder: dataFolder(id),
  };
}

route('GET', '/api/connections/:id', (p) => connectionDetail(Number(p.id)));

// CON-4: changing values stops the running server.
route('PUT', '/api/connections/:id', async (p, b) => {
  const c = getConnection(Number(p.id));
  if (!c) throw new ApiError(404, 'No such connection.');
  const server = getServer(c.server_id)!;
  const name = b.name === undefined ? c.name : String(b.name).trim();
  if (!NAME.test(name)) throw bad('The connection name may have letters, digits, _ and - (up to 64).');
  if (get('SELECT 1 FROM connections WHERE name = ? AND id != ?', name, c.id)) throw bad('Another connection has this name.');
  const vals = b.values === undefined ? c.vals : cleanValues(server, b.values);
  run('UPDATE connections SET name = ?, vals = ? WHERE id = ?', name, JSON.stringify(vals), c.id);
  if (JSON.stringify(vals) !== JSON.stringify(c.vals)) await runner(c.id).stop();
});

// CON-3: try again after correcting values; also reads the tools again.
route('POST', '/api/connections/:id/start', async (p) => {
  const id = Number(p.id);
  if (!getConnection(id)) throw new ApiError(404, 'No such connection.');
  await runner(id).stop();
  await tryStart(id);
  return connectionDetail(id);
});

route('DELETE', '/api/connections/:id', async (p) => {
  const id = Number(p.id);
  if (!getConnection(id)) throw new ApiError(404, 'No such connection.');
  await forgetRunner(id);
  run('DELETE FROM connections WHERE id = ?', id);
  fs.rmSync(dataFolder(id), { recursive: true, force: true });
});

route('POST', '/api/connections/:id/tools/confirm', (p, b) => {
  confirmTools(Number(p.id), Array.isArray(b.names) ? b.names : 'all');
});

route('POST', '/api/connections/:id/tools/enable', (p, b) => {
  const id = Number(p.id);
  const names = Array.isArray(b.names) ? b.names : 'all';
  if (b.enabled) {
    const unconfirmed = toolsOf(id).filter((t) => (names === 'all' || names.includes(t.name)) && !t.confirmed && !t.missing);
    if (names !== 'all' && unconfirmed.length) throw bad(`Confirm ${unconfirmed.map((t) => t.name).join(', ')} first.`);
  }
  enableTools(id, names, !!b.enabled);
});

const ajv = new Ajv({ strict: false });

route('PUT', '/api/tools/:id/rules', (p, b) => {
  const row = get('SELECT * FROM tools WHERE id = ?', Number(p.id));
  if (!row) throw new ApiError(404, 'No such tool.');
  let schema = b.rule_schema ?? null;
  if (typeof schema === 'string') {
    if (!schema.trim()) schema = null;
    else try { schema = JSON.parse(schema); } catch { throw bad('The narrowed schema is not valid JSON.'); }
  }
  if (schema !== null) {
    if (typeof schema !== 'object' || Array.isArray(schema)) throw bad('The narrowed schema must be a JSON object.');
    try { ajv.compile(schema); } catch (e: any) { throw bad(`The narrowed schema is not a valid JSON Schema: ${e.message}`); }
  }
  const code = typeof b.rule_code === 'string' && b.rule_code.trim() ? b.rule_code : null;
  let count: number | null = null;
  let period: number | null = null;
  if (b.rate_count !== null && b.rate_count !== undefined && b.rate_count !== '') {
    count = Number(b.rate_count);
    period = Number(b.rate_period_s);
    if (!Number.isInteger(count) || count < 1) throw bad('The rate limit must be a whole number of calls, at least 1.');
    if (!Number.isInteger(period) || period < 1) throw bad('Choose the period of the rate limit.');
  }
  run('UPDATE tools SET rule_schema = ?, rule_code = ?, rate_count = ?, rate_period_s = ?, approval = ? WHERE id = ?',
    schema === null ? null : JSON.stringify(schema), code, count, period, b.approval ? 1 : 0, row.id);
  return parseTool(get('SELECT * FROM tools WHERE id = ?', row.id));
});

// ---------- OAuth to remote servers (section 14) ----------

function remoteUrl(connectionId: number): string {
  const c = getConnection(connectionId);
  if (!c) throw new ApiError(404, 'No such connection.');
  const s = getServer(c.server_id)!;
  if (s.kind !== 'remote') throw bad('Only remote servers use OAuth.');
  return substitute(s.url, fieldValues(s, c));
}

route('POST', '/api/connections/:id/oauth/start', async (p) => {
  const id = Number(p.id);
  const serverUrl = remoteUrl(id);
  await runner(id).stop();
  clearSignIn(id);
  try {
    const result = await oauthFlow(oauthProvider(id), { serverUrl });
    if (result === 'AUTHORIZED') return { authorization_url: null };
  } catch (e: any) {
    throw bad(`Could not start the sign-in: ${e.message}. If the server does not allow automatic registration, enter a client ID.`);
  }
  return { authorization_url: getConnection(id)!.oauth.authorization_url };
});

route('PUT', '/api/connections/:id/oauth/client', (p, b) => {
  const id = Number(p.id);
  remoteUrl(id);
  setManualClient(id, String(b.client_id ?? '').trim(), String(b.client_secret ?? '').trim());
});

// ---------- endpoints (section 9) ----------

// EP-3: every name the endpoint would offer, with the given prefixes; throws on a clash.
function checkNames(endpointId: number, change: { connectionId: number; prefix: string | null }, evalOn: boolean): void {
  const rows = all<{ connection_id: number; prefix: string }>('SELECT connection_id, prefix FROM attachments WHERE endpoint_id = ?', endpointId);
  const prefixes = new Map(rows.map((r) => [r.connection_id, r.prefix]));
  if (change.prefix === null) prefixes.delete(change.connectionId); else prefixes.set(change.connectionId, change.prefix);
  const owner = new Map<string, string>();
  if (evalOn) owner.set('eval_code', 'the eval_code tool');
  for (const [cid, prefix] of prefixes) {
    const conn = getConnection(cid)!;
    for (const t of toolsOf(cid)) {
      const n = prefix + t.name;
      if (owner.has(n)) throw new ApiError(409, `Two tools would be named ${n}: one of ${conn.name} and one of ${owner.get(n)}. Choose another prefix.`);
      owner.set(n, conn.name);
    }
  }
}

function endpointSummary(e: any): any {
  const exposed = allEndpointTools(e.id);
  return {
    ...e,
    enabled: !!e.enabled,
    eval_code: !!e.eval_code,
    url: `${config.publicUrl}/mcp/${e.name}`,
    connections: get<{ n: number }>('SELECT COUNT(*) AS n FROM attachments WHERE endpoint_id = ?', e.id)!.n,
    tools: exposed.filter((x) => isAvailable(x.tool)).length,
    keys: get<{ n: number }>('SELECT COUNT(*) AS n FROM keys WHERE endpoint_id = ?', e.id)!.n,
  };
}

route('GET', '/api/endpoints', () => all('SELECT * FROM endpoints ORDER BY name').map(endpointSummary));

route('POST', '/api/endpoints', (_p, b) => {
  const name = String(b.name ?? '').trim();
  if (!NAME.test(name)) throw bad('The endpoint name may have letters, digits, _ and - (up to 64). It becomes part of the address.');
  if (get('SELECT 1 FROM endpoints WHERE name = ?', name)) throw bad('Another endpoint has this name.');
  return { id: run('INSERT INTO endpoints (name, created_at) VALUES (?, ?)', name, Date.now()).id };
});

function endpointRow(id: number): any {
  const e = get('SELECT * FROM endpoints WHERE id = ?', id);
  if (!e) throw new ApiError(404, 'No such endpoint.');
  return e;
}

route('GET', '/api/endpoints/:id', (p) => {
  const e = endpointRow(Number(p.id));
  const exposed = allEndpointTools(e.id);
  const attachments = all(
    `SELECT a.connection_id, a.prefix, c.name, s.name AS server_name, s.kind AS server_kind
     FROM attachments a JOIN connections c ON c.id = a.connection_id JOIN servers s ON s.id = c.server_id
     WHERE a.endpoint_id = ? ORDER BY a.position`, e.id).map((a) => {
    const tools = toolsOf(a.connection_id);
    const avail = tools.filter(isAvailable);
    const rules = tools.filter((t) => isAvailable(t)).flatMap((t) => {
      const r: string[] = [];
      if (t.approval) r.push('approval');
      if (t.rule_schema) r.push('schema');
      if (t.rule_code) r.push('code');
      if (t.rate_count) r.push(`${t.rate_count}/${periodText(t.rate_period_s!)}`);
      return r.length ? [`${a.prefix}${t.name}: ${r.join(', ')}`] : [];
    });
    return { ...a, tools_total: tools.filter((t) => !t.missing).length, tools_available: avail.length, rules };
  });
  const seen = new Map<string, string>();
  const clashes: string[] = [];
  for (const x of exposed.filter((x) => isAvailable(x.tool))) {
    if (seen.has(x.name)) clashes.push(`${x.name} (${seen.get(x.name)} and ${x.connection})`);
    else seen.set(x.name, x.connection);
  }
  return {
    ...endpointSummary(e),
    attachments,
    clashes,
    keys: all('SELECT id, label, key, created_at, last_used_at FROM keys WHERE endpoint_id = ? ORDER BY id', e.id),
    offered: exposed.filter((x) => isAvailable(x.tool)).map((x) => ({ name: x.name, connection: x.connection, description: x.tool.definition.description ?? '' })),
  };
});

route('PUT', '/api/endpoints/:id', (p, b) => {
  const e = endpointRow(Number(p.id));
  const name = b.name === undefined ? e.name : String(b.name).trim();
  if (!NAME.test(name)) throw bad('The endpoint name may have letters, digits, _ and - (up to 64).');
  if (get('SELECT 1 FROM endpoints WHERE name = ? AND id != ?', name, e.id)) throw bad('Another endpoint has this name.');
  const enabled = b.enabled === undefined ? !!e.enabled : !!b.enabled;
  const evalOn = b.eval_code === undefined ? !!e.eval_code : !!b.eval_code;
  if (evalOn && !e.eval_code) {
    const clash = allEndpointTools(e.id).find((x) => x.name === 'eval_code');
    if (clash) throw new ApiError(409, `The tool ${clash.name} of ${clash.connection} already has the name eval_code. Change its prefix first.`);
  }
  run('UPDATE endpoints SET name = ?, enabled = ?, eval_code = ? WHERE id = ?', name, enabled ? 1 : 0, evalOn ? 1 : 0, e.id);
});

route('DELETE', '/api/endpoints/:id', (p) => {
  run('DELETE FROM endpoints WHERE id = ?', endpointRow(Number(p.id)).id);
});

route('POST', '/api/endpoints/:id/attachments', (p, b) => {
  const e = endpointRow(Number(p.id));
  const c = getConnection(Number(b.connection_id));
  if (!c) throw bad('Choose a connection.');
  if (get('SELECT 1 FROM attachments WHERE endpoint_id = ? AND connection_id = ?', e.id, c.id)) throw bad('The connection is already attached.');
  const prefix = b.prefix === undefined || b.prefix === null ? `${c.name}_` : String(b.prefix);
  checkNames(e.id, { connectionId: c.id, prefix }, !!e.eval_code);
  const pos = get<{ n: number }>('SELECT COALESCE(MAX(position), 0) + 1 AS n FROM attachments WHERE endpoint_id = ?', e.id)!.n;
  run('INSERT INTO attachments (endpoint_id, connection_id, prefix, position) VALUES (?, ?, ?, ?)', e.id, c.id, prefix, pos);
});

route('PUT', '/api/endpoints/:id/attachments/:cid', (p, b) => {
  const e = endpointRow(Number(p.id));
  const cid = Number(p.cid);
  if (!get('SELECT 1 FROM attachments WHERE endpoint_id = ? AND connection_id = ?', e.id, cid)) throw new ApiError(404, 'Not attached.');
  const prefix = String(b.prefix ?? '');
  checkNames(e.id, { connectionId: cid, prefix }, !!e.eval_code);
  run('UPDATE attachments SET prefix = ? WHERE endpoint_id = ? AND connection_id = ?', prefix, e.id, cid);
});

route('DELETE', '/api/endpoints/:id/attachments/:cid', (p) => {
  run('DELETE FROM attachments WHERE endpoint_id = ? AND connection_id = ?', Number(p.id), Number(p.cid));
});

route('POST', '/api/endpoints/:id/keys', (p, b) => {
  const e = endpointRow(Number(p.id));
  const label = String(b.label ?? '').trim();
  if (!label) throw bad('Give the key a label, for example the name of the agent that will use it.');
  const key = `gbk_${crypto.randomBytes(24).toString('base64url')}`;
  const id = run('INSERT INTO keys (endpoint_id, label, key, created_at) VALUES (?, ?, ?, ?)', e.id, label, key, Date.now()).id;
  return { id, key };
});

route('DELETE', '/api/keys/:id', (p) => {
  run('DELETE FROM keys WHERE id = ?', Number(p.id));
});

// ---------- approvals, journal, settings ----------

route('GET', '/api/approvals', () => waitingRequests());

route('GET', '/api/journal', (_p, _b, url) => {
  const where: string[] = ['j.parent_id IS NULL'];
  const args: any[] = [];
  const q = url.searchParams.get('q')?.trim();
  if (q) {
    where.push(`(j.tool LIKE ? OR j.connection LIKE ? OR j.key_label LIKE ? OR j.arguments LIKE ? OR j.reason LIKE ? OR j.code LIKE ?
      OR EXISTS (SELECT 1 FROM journal c WHERE c.parent_id = j.id AND (c.tool LIKE ? OR c.connection LIKE ? OR c.arguments LIKE ?)))`);
    args.push(...Array(9).fill(`%${q}%`));
  }
  const endpoint = url.searchParams.get('endpoint');
  if (endpoint) { where.push('j.endpoint = ?'); args.push(endpoint); }
  const outcome = url.searchParams.get('outcome');
  if (outcome === 'not ok') where.push(`j.outcome NOT IN ('ok', 'running')`);
  else if (outcome === 'approval') where.push('j.approval IS NOT NULL');
  else if (outcome) { where.push('j.outcome = ?'); args.push(outcome); }
  const before = Number(url.searchParams.get('before') ?? 0);
  if (before) { where.push('j.id < ?'); args.push(before); }
  const limit = Math.min(200, Number(url.searchParams.get('limit') ?? 50));
  const rows = all(`SELECT j.*, (SELECT COUNT(*) FROM journal c WHERE c.parent_id = j.id) AS calls FROM journal j
    WHERE ${where.join(' AND ')} ORDER BY j.id DESC LIMIT ?`, ...args, limit);
  return rows.map((r) => ({ ...r, arguments: JSON.parse(r.arguments) }));
});

route('GET', '/api/journal/:id', (p) => {
  const row = get('SELECT * FROM journal WHERE id = ?', Number(p.id));
  if (!row) throw new ApiError(404, 'No such entry.');
  const children = all('SELECT * FROM journal WHERE parent_id = ? ORDER BY id', row.id).map((r) => ({ ...r, arguments: JSON.parse(r.arguments) }));
  const approval = get('SELECT status, code_error, created_at, ended_at FROM approvals WHERE journal_id = ?', row.id);
  return { ...row, arguments: JSON.parse(row.arguments), children, approval_detail: approval ?? null };
});

route('GET', '/api/settings', () => getSettings());

route('PUT', '/api/settings', (_p, b) => {
  const cur = getSettings();
  const num = (v: unknown, what: string, min: number) => {
    if (v === undefined) return undefined;
    const n = Number(v);
    if (!Number.isInteger(n) || n < min) throw bad(`${what} must be a whole number, at least ${min}.`);
    return n;
  };
  const s: Settings = {
    approval_code: typeof b.approval_code === 'string' ? b.approval_code : cur.approval_code,
    approval_wait_s: num(b.approval_wait_s, 'The waiting time', 1) ?? cur.approval_wait_s,
    idle_s: num(b.idle_s, 'The idle time', 1) ?? cur.idle_s,
    stop_s: num(b.stop_s, 'The stop time', 0) ?? cur.stop_s,
    journal_days: num(b.journal_days, 'The retention', 1) ?? cur.journal_days,
  };
  saveSettings(s);
  return s;
});

// J-5: entries older than the retention are removed.
export function pruneJournal(): void {
  const cutoff = Date.now() - getSettings().journal_days * 86400_000;
  tx(() => {
    run('DELETE FROM approvals WHERE created_at < ?', cutoff);
    run('DELETE FROM journal WHERE at < ?', cutoff);
  });
}
