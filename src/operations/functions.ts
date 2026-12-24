// Operations on functions (section 15).
import { all, get, run, getFunction, parseService, type EnvVar, type Fn } from '../db.ts';
import { functionRunners, functionData, functionUrl } from '../functions.ts';
import { removeBuiltImage } from '../containers.ts';
import { listChanged } from '../sites.ts';
import { operation, invalid, missing, conflict, checkName, files, id, text } from './registry.ts';
import { serviceInput, definition, goesOn, insert, update, maskEnv, redactEnv } from './services.ts';
import { approvesFor, sitesOf } from './sites.ts';

const functionInput = {
  name: text('Lowercase letters, digits, _ and -; the function is reached at /fn/<name>/'),
  kind: { enum: ['image', 'files'], description: 'image: a container image; files: files from which the hub builds an image' },
  image: text('For kind image: the image reference'),
  files: files('For kind files: the files, one of them the Dockerfile'),
  ...serviceInput('function'),
};

const named = (name: string) => checkName(name, 'a function');
const RESERVED = ['PORT'];

function define(b: any, stored?: EnvVar[]) {
  const { kind } = b;
  const image = kind === 'image' ? String(b.image ?? '').trim() : '';
  if (kind === 'image' && !image) throw invalid('Enter the image reference.');
  return { ...definition({ ...b, files: kind === 'files' ? b.files ?? [] : undefined }, named, RESERVED, stored), kind, image };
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
    source: fn.kind === 'files' ? `${fn.files.length} file${fn.files.length === 1 ? '' : 's'}` : fn.image,
    url: functionUrl(fn.name),
    state: functionRunners.state(fn.id),
    error: fn.error,
    approves_for: approvesFor(fn.id),
  };
}

// FN-9: a function that cannot be built or started, or does not open its port, keeps its reason.
const tryStart = (functionId: number) => functionRunners.of(functionId).start().catch(() => {});

operation({
  name: 'function_list',
  description: 'Lists the functions: HTTP services of the admin that the hub runs in containers and publishes at /fn/<name>/.',
  input: {},
  run: () => all('SELECT * FROM functions ORDER BY name').map((r) => summary(parseService<Fn>(r))),
});

operation({
  name: 'function_get',
  description: 'Returns one function with everything that defines it (secret values masked), its state, its address and what its container printed last.',
  input: { id },
  required: ['id'],
  run: (b) => {
    const fn = existing(b.id);
    const { image, files, env, idle_s, stop_s, sites, sites_approval, approval_function_id } = fn;
    return { ...summary(fn), image, files, env: maskEnv(env), idle_s, stop_s, sites, sites_approval, approval_function_id, output: functionRunners.of(fn.id).output() };
  },
});

operation({
  name: 'function_create',
  description: 'Creates a function. Its container has to serve HTTP on the port given in the environment variable PORT, and has its own folder at /data. The hub builds or pulls the image and starts the container once to check it; a function that fails is kept with the reason.',
  input: functionInput,
  required: ['name', 'kind'],
  redact: redactEnv,
  run: async (b) => {
    const f = define(b);
    if (get('SELECT 1 FROM functions WHERE name = ?', f.name)) throw conflict('Another function has this name.');
    const created = insert('functions', f);
    await tryStart(created);
    return { id: created, error: getFunction(created)!.error };
  },
});

operation({
  name: 'function_update',
  description: 'Changes a function. What is not given stays as it is. Its running container is stopped, and the hub builds and starts it again to check it, unless nothing but its list of sites and who is asked for approval changes.',
  input: { id, ...functionInput },
  required: ['id'],
  redact: redactEnv,
  run: async ({ id: functionId, ...changes }) => {
    const old = existing(functionId);
    const f = define({ ...old, ...changes }, old.env);
    if (get('SELECT 1 FROM functions WHERE name = ? AND id != ?', f.name, old.id)) throw conflict('Another function has this name.');
    sitesOf(f, old.id);
    if (goesOn(old, f)) {
      update('functions', old.id, f);
      listChanged('function', old.id);
      return { error: null };
    }
    await functionRunners.of(old.id).change(() => update('functions', old.id, f));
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
  description: 'Removes a function: stops its container and deletes its data. A function that is the approval function of something cannot be removed.',
  input: { id },
  required: ['id'],
  run: async (b) => {
    const fn = existing(b.id);
    const used = approvesFor(fn.id);
    if (used.length) throw conflict(`The function decides approvals for ${used.join(', ')}. Choose another approval function there first.`);
    await functionRunners.remove(fn.id, functionData(fn.id), async () => {
      run('DELETE FROM functions WHERE id = ?', fn.id);
      if (fn.kind === 'files') await removeBuiltImage(`function-${fn.id}`, fn.files);
    });
  },
});
