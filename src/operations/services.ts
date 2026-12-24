// What the operations on functions and on hosted agents have in common: both are HTTP services in
// containers, defined and stored in the same way.
import { run, type EnvVar, type Service, type Sites } from '../db.ts';
import { invalid, checkFiles, IDENT, MASK, seconds } from './registry.ts';
import { approverInput, sitesInput, sitesOf } from './sites.ts';

export const serviceInput = (what: string) => ({
  env: {
    type: 'array',
    description: 'Environment variables of the container. The hub adds PORT, the port the container has to listen on.',
    items: {
      type: 'object',
      properties: { name: { type: 'string' }, value: { type: 'string' }, secret: { type: 'boolean' } },
      required: ['name', 'value'],
      additionalProperties: false,
    },
  },
  idle_s: seconds(`How long the ${what} keeps running after its last use; null: the default of the hub`),
  stop_s: seconds(`How long the ${what} is given to save its state when stopped; null: the default of the hub`),
  ...sitesInput,
  ...approverInput,
});

type Definition = Pick<Service, 'name' | 'files' | 'env' | 'idle_s' | 'stop_s' | keyof Sites>;

// Checks what defines a service, which has no files when none are given. `named` checks its name;
// `reserved` are the variables the hub sets itself; `stored` supplies the secret values the caller
// sent back as the mask.
export function definition(b: any, named: (name: string) => string, reserved: string[], stored: EnvVar[] = []): Definition {
  const name = named(String(b.name ?? '').trim());
  const env: EnvVar[] = (b.env ?? []).map((e: any) => {
    const variable = e.name.trim();
    if (!IDENT.test(variable)) throw invalid(`'${variable}' is not a valid name of an environment variable.`);
    if (reserved.includes(variable)) throw invalid(`${variable} is set by the hub.`);
    const secret = !!e.secret;
    if (e.value !== MASK) return { name: variable, value: e.value, secret };
    // The mask stands for the value the hub has under this name, for as long as it stays a secret.
    const kept = stored.find((s) => s.name === variable && s.secret);
    if (!kept || !secret) throw invalid(`Enter the value of ${variable}. The hub keeps a masked value only as a secret and under its old name.`);
    return kept;
  });
  if (new Set(env.map((e) => e.name)).size !== env.length) throw invalid('Two environment variables have the same name.');
  return { name, files: b.files ? checkFiles(b.files) : [], env, idle_s: b.idle_s ?? null, stop_s: b.stop_s ?? null, ...sitesOf(b) };
}

// Whether a container can go on through a change of what defines it. Which sites it reaches and who is
// asked for others the hub looks up each time, unless the list comes or goes (RUN-11).
export function goesOn(old: Service, now: Definition): boolean {
  const lookedUp = Object.keys({ ...sitesInput, ...approverInput });
  return !old.error && !old.sites === !now.sites
    && Object.entries(now).every(([name, value]) => lookedUp.includes(name) || JSON.stringify(value) === JSON.stringify(old[name as keyof Service]));
}

// The columns of a definition and what they hold.
const columns = (d: Definition): [string, any][] => Object.entries(d).map(([name, value]) => [name, Array.isArray(value) ? JSON.stringify(value) : typeof value === 'boolean' ? Number(value) : value]);

export function insert(table: 'functions' | 'agents', d: Definition): number {
  const all = [...columns(d), ['created_at', Date.now()] as const];
  return run(`INSERT INTO ${table} (${all.map(([name]) => name)}) VALUES (${all.map(() => '?')})`, ...all.map(([, value]) => value)).id;
}

export function update(table: 'functions' | 'agents', id: number, d: Definition): void {
  const all = columns(d);
  run(`UPDATE ${table} SET ${all.map(([name]) => `${name} = ?`)} WHERE id = ?`, ...all.map(([, value]) => value), id);
}

export const maskEnv = (env: EnvVar[] | undefined) => env?.map((e) => (e.secret ? { ...e, value: MASK } : e));

// The input of an operation as the journal may keep it.
export const redactEnv = (b: any) => ({ ...b, env: maskEnv(b.env) });
