// Operations on functions (section 15).
import { all, get, run, getFunction, parseFunction, type Fn, type EnvVar } from '../db.ts';
import { functionRunners, functionData, functionUrl } from '../functions.ts';
import { removeData, removeBuiltImage } from '../containers.ts';
import { operation, invalid, missing, conflict, checkName, checkFiles, IDENT, MASK, id, text, seconds, files } from './registry.ts';

const functionInput = {
  name: text('Lowercase letters, digits, _ and -; the function is reached at /fn/<name>/'),
  kind: { enum: ['image', 'files'], description: 'image: a container image; files: files from which the hub builds an image' },
  image: text('For kind image: the image reference'),
  files: files('For kind files: the files, one of them the Dockerfile'),
  env: {
    type: 'array',
    description: 'Environment variables of the container. The hub adds PORT, the port the function has to listen on.',
    items: {
      type: 'object',
      properties: { name: { type: 'string' }, value: { type: 'string' }, secret: { type: 'boolean' } },
      required: ['name', 'value'],
      additionalProperties: false,
    },
  },
  idle_s: seconds('How long the function keeps running after its last request; null: the default of the hub'),
  stop_s: seconds('How long the function is given to save its state when stopped; null: the default of the hub'),
};

type FunctionInput = Pick<Fn, 'name' | 'kind' | 'image' | 'files' | 'env' | 'idle_s' | 'stop_s'>;

// `stored` supplies the secret values the caller sent back as the mask.
function normalize(b: any, stored: EnvVar[] = []): FunctionInput {
  const kind: Fn['kind'] = b.kind;
  const env: EnvVar[] = (b.env ?? []).map((e: any) => {
    const name = e.name.trim();
    if (!IDENT.test(name)) throw invalid(`'${name}' is not a valid name of an environment variable.`);
    if (name === 'PORT') throw invalid('PORT is set by the hub.');
    const secret = !!e.secret;
    const value = secret && e.value === MASK ? stored.find((s) => s.name === name)?.value ?? '' : e.value;
    return { name, value, secret };
  });
  if (new Set(env.map((e) => e.name)).size !== env.length) throw invalid('Two environment variables have the same name.');
  const f: FunctionInput = {
    name: checkName(String(b.name ?? '').trim(), 'a function'),
    kind,
    image: kind === 'image' ? String(b.image ?? '').trim() : '',
    files: kind === 'files' ? checkFiles(b.files ?? []) : [],
    env,
    idle_s: b.idle_s ?? null,
    stop_s: b.stop_s ?? null,
  };
  if (kind === 'image' && !f.image) throw invalid('Enter the image reference.');
  return f;
}

function existing(functionId: number): Fn {
  const fn = getFunction(functionId);
  if (!fn) throw missing('There is no such function.');
  return fn;
}

function summary(fn: Fn): Record<string, unknown> {
  return {
    id: fn.id,
    name: fn.name,
    kind: fn.kind,
    source: fn.kind === 'image' ? fn.image : `${fn.files.length} file${fn.files.length === 1 ? '' : 's'}`,
    url: functionUrl(fn.name),
    state: functionRunners.state(fn.id),
    error: fn.error,
    approves_for: all<{ name: string }>('SELECT name FROM connections WHERE approval_function_id = ? ORDER BY name COLLATE NOCASE', fn.id).map((c) => c.name),
  };
}

const maskEnv = (env: EnvVar[] | undefined) => env?.map((e) => (e.secret ? { ...e, value: MASK } : e));

// FN-9: a function that cannot be built or started, or does not open its port, keeps its reason.
const tryStart = (functionId: number) => functionRunners.of(functionId).start().catch(() => {});

operation({
  name: 'function_list',
  description: 'Lists the functions: HTTP services of the admin that the hub runs in containers and publishes at /fn/<name>/.',
  input: {},
  run: () => all('SELECT * FROM functions ORDER BY name').map((r) => summary(parseFunction(r))),
});

operation({
  name: 'function_get',
  description: 'Returns one function with everything that defines it (secret values masked), its state, its address and what its container printed last.',
  input: { id },
  required: ['id'],
  run: (b) => {
    const fn = existing(b.id);
    return { ...summary(fn), image: fn.image, files: fn.files, env: maskEnv(fn.env), idle_s: fn.idle_s, stop_s: fn.stop_s, output: functionRunners.of(fn.id).output() };
  },
});

operation({
  name: 'function_create',
  description: 'Creates a function. Its container has to serve HTTP on the port given in the environment variable PORT, and has its own folder at /data. The hub builds or pulls the image and starts the container once to check it; a function that fails is kept with the reason.',
  input: functionInput,
  required: ['name', 'kind'],
  redact: (b) => ({ ...b, env: maskEnv(b.env) }),
  run: async (b) => {
    const f = normalize(b);
    if (get('SELECT 1 FROM functions WHERE name = ?', f.name)) throw conflict('Another function has this name.');
    const created = run('INSERT INTO functions (name, kind, image, files, env, idle_s, stop_s, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      f.name, f.kind, f.image, JSON.stringify(f.files), JSON.stringify(f.env), f.idle_s, f.stop_s, Date.now()).id;
    await tryStart(created);
    return { id: created, error: getFunction(created)!.error };
  },
});

operation({
  name: 'function_update',
  description: 'Changes a function. What is not given stays as it is. Its running container is stopped, and the hub builds and starts it again to check it.',
  input: { id, ...functionInput },
  required: ['id'],
  redact: (b) => ({ ...b, env: maskEnv(b.env) }),
  run: async ({ id: functionId, ...changes }) => {
    const old = existing(functionId);
    const f = normalize({ ...old, ...changes }, old.env);
    if (get('SELECT 1 FROM functions WHERE name = ? AND id != ?', f.name, old.id)) throw conflict('Another function has this name.');
    await functionRunners.of(old.id).stop();
    run('UPDATE functions SET name = ?, kind = ?, image = ?, files = ?, env = ?, idle_s = ?, stop_s = ? WHERE id = ?',
      f.name, f.kind, f.image, JSON.stringify(f.files), JSON.stringify(f.env), f.idle_s, f.stop_s, old.id);
    if (old.kind === 'files' && JSON.stringify(old.files) !== JSON.stringify(f.files)) await removeBuiltImage(`function-${old.id}`, old.files);
    await tryStart(old.id);
    return { error: getFunction(old.id)!.error };
  },
});

operation({
  name: 'function_restart',
  description: 'Stops the container of a function if it runs and starts it again. This is also how to try again after a failure.',
  input: { id },
  required: ['id'],
  run: async (b) => {
    const fn = existing(b.id);
    await functionRunners.of(fn.id).stop();
    await tryStart(fn.id);
    return { error: getFunction(fn.id)!.error };
  },
});

operation({
  name: 'function_remove',
  description: 'Removes a function: stops its container and deletes its data. A function that a connection names as its approval function cannot be removed.',
  input: { id },
  required: ['id'],
  run: async (b) => {
    const fn = existing(b.id);
    const used = all<{ name: string }>('SELECT name FROM connections WHERE approval_function_id = ?', fn.id);
    if (used.length) throw conflict(`The function decides approvals for ${used.map((c) => c.name).join(', ')}. Choose another approval function there first.`);
    await functionRunners.forget(fn.id);
    removeData(functionData(fn.id));
    run('DELETE FROM functions WHERE id = ?', fn.id);
    if (fn.kind === 'files') await removeBuiltImage(`function-${fn.id}`, fn.files);
  },
});
