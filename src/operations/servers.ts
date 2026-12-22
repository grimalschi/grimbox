// Operations on servers (section 5).
import { all, get, run, getServer, parseServer, type Server, type Field } from '../db.ts';
import { runners, substitute } from '../runtime.ts';
import { removeBuiltImage } from '../containers.ts';
import { operation, invalid, missing, conflict, checkFiles, IDENT, id, text, list, seconds, nameValues, files } from './registry.ts';

const serverInput = {
  name: text('The name the admin sees'),
  kind: { enum: ['image', 'files', 'remote'], description: 'image: a container image; files: files from which the hub builds an image; remote: the address of a remote server' },
  image: text('For kind image: the image reference, for example mcp/time'),
  files: files('For kind files: the files, one of them the Dockerfile'),
  url: text('For kind remote: the address of the server; ${field} is replaced by the value of a field'),
  headers: nameValues('For kind remote: request headers; ${field} is replaced by the value of a field'),
  entrypoint: list('Replaces the entry point of the image, one item per element'),
  command: list('The command passed to the image, one item per element'),
  env: nameValues('Environment variables; ${field} is replaced by the value of a field'),
  fields: {
    type: 'array',
    description: 'The values a connection has to supply. A field no placeholder names becomes an environment variable of the same name.',
    items: {
      type: 'object',
      properties: {
        name: { type: 'string' },
        description: { type: 'string' },
        secret: { type: 'boolean' },
        required: { type: 'boolean' },
        default: { type: 'string' },
      },
      required: ['name'],
      additionalProperties: false,
    },
  },
  signin: list('The command with which a person signs in, the whole command line (SI-3)'),
  idle_s: seconds('How long the server keeps running after its last call; null: the default of the hub'),
  stop_s: seconds('How long the server is given to save its state when stopped; null: the default of the hub'),
};

type ServerInput = Omit<Server, 'id' | 'created_at'>;

function normalize(b: any): ServerInput {
  const kind: Server['kind'] = b.kind;
  const name = String(b.name ?? '').trim();
  if (!name) throw invalid('The server needs a name.');
  const fields: Field[] = (b.fields ?? []).map((f: any) => {
    const field: Field = { name: f.name.trim(), description: f.description ?? '', secret: !!f.secret, required: !!f.required };
    if (f.default !== undefined && f.default !== '') field.default = f.default;
    if (!IDENT.test(field.name)) throw invalid(`'${field.name}' is not a valid field name (letters, digits and _, not starting with a digit).`);
    return field;
  });
  if (new Set(fields.map((f) => f.name)).size !== fields.length) throw invalid('Two fields have the same name.');
  const named = (items: { name: string; value: string }[], what: string, rule?: RegExp) => items.map((x) => {
    const n = x.name.trim();
    if (!n) throw invalid(`Every item of ${what} needs a name.`);
    if (rule && !rule.test(n)) throw invalid(`'${n}' is not a valid name in ${what}.`);
    return { name: n, value: x.value };
  });
  const remote = kind === 'remote';
  const s: ServerInput = {
    name, kind,
    image: kind === 'image' ? String(b.image ?? '').trim() : '',
    files: kind === 'files' ? checkFiles(b.files ?? []) : [],
    url: remote ? String(b.url ?? '').trim() : '',
    headers: remote ? named(b.headers ?? [], 'the headers') : [],
    entrypoint: remote ? [] : b.entrypoint ?? [],
    command: remote ? [] : b.command ?? [],
    env: remote ? [] : named(b.env ?? [], 'the environment', IDENT),
    fields,
    signin: remote ? [] : b.signin ?? [],
    idle_s: b.idle_s ?? null,
    stop_s: b.stop_s ?? null,
  };
  if (kind === 'image' && !s.image) throw invalid('Enter the image reference, for example mcp/time.');
  if (remote) {
    try {
      const u = new URL(substitute(s.url, {}));
      if (!/^https?:$/.test(u.protocol)) throw new Error();
    } catch { throw invalid('Enter the address of the remote server, starting with http:// or https://.'); }
  }
  return s;
}

function save(s: ServerInput, existing?: number): number {
  if (get('SELECT 1 FROM servers WHERE name = ? AND id IS NOT ?', s.name, existing ?? null)) throw conflict('Another server has this name.');
  const vals = [s.name, s.kind, s.image, JSON.stringify(s.files), s.url, JSON.stringify(s.headers), JSON.stringify(s.entrypoint),
    JSON.stringify(s.command), JSON.stringify(s.env), JSON.stringify(s.fields), JSON.stringify(s.signin), s.idle_s, s.stop_s];
  if (existing === undefined) {
    return run(`INSERT INTO servers (name, kind, image, files, url, headers, entrypoint, command, env, fields, signin, idle_s, stop_s, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, ...vals, Date.now()).id;
  }
  run(`UPDATE servers SET name = ?, kind = ?, image = ?, files = ?, url = ?, headers = ?, entrypoint = ?, command = ?, env = ?, fields = ?,
    signin = ?, idle_s = ?, stop_s = ? WHERE id = ?`, ...vals, existing);
  return existing;
}

export function serverSource(s: Server): string {
  return s.kind === 'image' ? s.image : s.kind === 'remote' ? s.url : `${s.files.length} file${s.files.length === 1 ? '' : 's'}`;
}

function view(s: Server): unknown {
  return { ...s, source: serverSource(s), connections: all('SELECT id, name FROM connections WHERE server_id = ? ORDER BY name COLLATE NOCASE', s.id) };
}

function existing(serverId: number): Server {
  const s = getServer(serverId);
  if (!s) throw missing('There is no such server.');
  return s;
}

operation({
  name: 'server_list',
  description: 'Lists the servers: the ways to reach MCP servers.',
  input: {},
  run: () => all('SELECT * FROM servers ORDER BY name').map((r) => view(parseServer(r))),
});

operation({
  name: 'server_get',
  description: 'Returns one server with everything that defines it and the connections that use it.',
  input: { id },
  required: ['id'],
  run: (b) => view(existing(b.id)),
});

operation({
  name: 'server_create',
  description: 'Adds a server. A server is only the way to reach an MCP server; values and secrets belong to connections.',
  input: serverInput,
  required: ['name', 'kind'],
  run: (b) => ({ id: save(normalize(b)) }),
});

operation({
  name: 'server_update',
  description: 'Changes a server. What is not given stays as it is. The running servers of its connections are stopped and start with the new definition at the next call.',
  input: { id, ...serverInput },
  required: ['id'],
  run: async ({ id: serverId, ...changes }) => {
    const old = existing(serverId);
    const s = normalize({ ...old, ...changes });
    save(s, old.id);
    for (const c of all<{ id: number }>('SELECT id FROM connections WHERE server_id = ?', old.id)) await runners.of(c.id).stop();
    if (old.kind === 'files' && JSON.stringify(old.files) !== JSON.stringify(s.files)) await removeBuiltImage(`server-${old.id}`, old.files);
  },
});

operation({
  name: 'server_remove',
  description: 'Removes a server. A server that a connection uses cannot be removed.',
  input: { id },
  required: ['id'],
  run: async (b) => {
    const s = existing(b.id);
    const used = all<{ name: string }>('SELECT name FROM connections WHERE server_id = ?', s.id);
    if (used.length) throw conflict(`The server is used by ${used.map((c) => c.name).join(', ')}. Remove those connections first.`);
    run('DELETE FROM servers WHERE id = ?', s.id);
    if (s.kind === 'files') await removeBuiltImage(`server-${s.id}`, s.files);
  },
});

// SRV-4: a Dockerfile that installs and starts a package.
operation({
  name: 'server_files_from_package',
  description: 'Produces the files of a files server from the name of an npm or PyPI package: a Dockerfile that installs and starts it. Nothing is saved.',
  input: { manager: { enum: ['npm', 'pypi'] }, package: text('The package, optionally with a version') },
  required: ['manager', 'package'],
  run: (b) => {
    const spec = b.package.trim();
    // The name goes into the Dockerfile as it is: nothing a shell would read as more than a package.
    if (!/^[@A-Za-z0-9._/=~^+-]+$/.test(spec)) throw invalid('Enter a package name, for example @modelcontextprotocol/server-everything or mcp-server-time==1.0.');
    if (b.manager === 'npm') {
      const name = spec.replace(/(.)@.*$/, '$1');
      return { files: [{ path: 'Dockerfile', content:
`FROM node:22-alpine
WORKDIR /app
RUN npm init -y >/dev/null && npm install --omit=dev ${spec}
ENTRYPOINT ["npx", "--no-install", "${name}"]
` }] };
    }
    const name = spec.split(/[=~^]/)[0];
    return { files: [{ path: 'Dockerfile', content:
`FROM python:3.12-slim
RUN pip install --no-cache-dir ${spec}
ENTRYPOINT ["${name}"]
` }] };
  },
});
