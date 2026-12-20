// The controller (AD-1): everything the admin can do is an operation, defined once with a name, a
// description and a schema of its input. The HTTP API calls operations for the web interface
// (AD-6); the hub's own tools call them for agents (AD-9). Nothing else administers the hub.
import { validatorOf, describeErrors, type Validator } from '../schema.ts';

// Why an operation did not do what was asked: the input is wrong, the thing does not exist, or
// the present state does not allow it.
export class OpError extends Error {
  kind: 'invalid' | 'missing' | 'conflict';
  constructor(kind: OpError['kind'], message: string) {
    super(message);
    this.kind = kind;
  }
}

export const invalid = (message: string) => new OpError('invalid', message);
export const missing = (message: string) => new OpError('missing', message);
export const conflict = (message: string) => new OpError('conflict', message);

// What operations return in place of a secret value or a key (AD-11).
export { MASK } from '../mask.ts';

export type Operation = {
  name: string;
  description: string;
  // The properties of the input object, as JSON Schema, and which of them are required.
  input: Record<string, unknown>;
  required?: string[];
  // The tool that calls this operation is turned off in a new hub (AD-11).
  offByDefault?: boolean;
  // The input as the journal may keep it: secret values replaced by the mask (CON-2).
  redact?: (input: any) => unknown;
  run: (input: any) => unknown;
};

type Registered = Operation & { schema: Record<string, unknown>; validate: Validator };

const operations = new Map<string, Registered>();

export function operation(op: Operation): void {
  if (operations.has(op.name)) throw new Error(`The operation ${op.name} is defined twice.`);
  const schema = { type: 'object', properties: op.input, required: op.required ?? [], additionalProperties: false };
  operations.set(op.name, { ...op, schema, validate: validatorOf(schema) });
}

export function listOperations(): Registered[] {
  return [...operations.values()];
}

export function getOperation(name: string): Registered | undefined {
  return operations.get(name);
}

export async function callOperation(name: string, input: unknown): Promise<unknown> {
  const op = operations.get(name);
  if (!op) throw missing(`There is no operation named ${name}.`);
  const given = input ?? {};
  if (!op.validate(given)) throw invalid(`${describeErrors(op.validate.errors, 'the input')}.`);
  return (await op.run(given)) ?? { ok: true };
}

// Small pieces of input schemas, to keep the definitions short.
export const id = { type: 'integer', description: 'Identifier' };
export const text = (description: string) => ({ type: 'string', description });
export const list = (description: string) => ({ type: 'array', items: { type: 'string' }, description });
// A time the hub waits out with a timer; a timer cannot wait longer than about 24 days.
export const LONGEST_S = 2_000_000;
export const seconds = (description: string) => ({ type: ['integer', 'null'], minimum: 0, maximum: LONGEST_S, description });
export const flag = (description: string) => ({ type: 'boolean', description });
export const nameValues = (description: string) => ({
  type: 'array',
  description,
  items: { type: 'object', properties: { name: { type: 'string' }, value: { type: 'string' } }, required: ['name', 'value'], additionalProperties: false },
});
export const files = (description: string) => ({
  type: 'array',
  description,
  items: { type: 'object', properties: { path: { type: 'string' }, content: { type: 'string' } }, required: ['path', 'content'], additionalProperties: false },
});

// The name of a field or of an environment variable.
export const IDENT = /^[A-Za-z_][A-Za-z0-9_]*$/;

// EP-1: the names of endpoints, connections and functions.
export function checkName(name: string, what: string): string {
  if (!/^[a-z][a-z0-9_-]{0,63}$/.test(name)) {
    throw invalid(`The name of ${what} may have lowercase letters, digits, _ and - (up to 64), and begins with a letter.`);
  }
  return name;
}

// The files of a files server or of a function: relative paths, no two alike, one of them the Dockerfile.
export function checkFiles(given: { path: string; content: string }[]): { path: string; content: string }[] {
  const out = given.map((f) => ({ path: f.path.trim().replace(/^\/+/, ''), content: f.content }));
  if (out.some((f) => !f.path || f.path.split('/').includes('..'))) throw invalid('Every file needs a relative path.');
  if (new Set(out.map((f) => f.path)).size !== out.length) throw invalid('Two files have the same path.');
  if (!out.some((f) => f.path === 'Dockerfile')) throw invalid('One of the files must be the Dockerfile.');
  return out;
}
