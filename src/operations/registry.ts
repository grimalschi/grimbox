// The controller (AD-1): everything with which the admin administers the hub is an operation, defined once with a name, a
// description and a schema of its input. The HTTP API calls operations for the web interface (AD-6); the hub's own slot
// has them as tools for boxes (AD-9).
import { Ajv } from 'ajv';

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

// What operations return in place of a secret value (AD-11).
export { MASK } from '../mask.ts';

// The name of the hub's own slot, whose tools are the operations (AD-9).
export const HUB_SLOT = 'grimbox';

export type Operation = {
  name: string;
  description: string;
  // The properties of the input object, as JSON Schema, and which of them are required.
  input: Record<string, unknown>;
  required?: string[];
  // It only looks. A connection to the hub's own slot begins with these (AD-10).
  reads?: boolean;
  // The input as the journal may keep it: secret values replaced by the mask (AD-11).
  redact?: (input: any) => unknown;
  run: (input: any) => unknown;
};

// `check` says in plain words what is wrong with an input, or nothing.
type Registered = Operation & { schema: Record<string, unknown>; check: (input: unknown) => string | undefined };

const operations = new Map<string, Registered>();
const ajv = new Ajv({ allErrors: true, strict: false });

// A caller could make as many mistakes as there is room for.
const TOLD_MAX = 10;
const inWords = (errors: any[]) => errors.slice(0, TOLD_MAX).map(({ keyword, instancePath, params, message }) => {
  if (keyword === 'required') return `'${params.missingProperty}' is required`;
  if (keyword === 'additionalProperties') return `'${params.additionalProperty}' is not allowed`;
  const where = instancePath ? `'${instancePath.slice(1).replace(/\//g, '.')}'` : 'the input';
  return `${where} ${message}${keyword === 'enum' ? `: ${params.allowedValues.map((value: unknown) => JSON.stringify(value)).join(', ')}` : ''}`;
}).join('; ');

export function operation(op: Operation): void {
  if (operations.has(op.name)) throw new Error(`The operation ${op.name} is defined twice.`);
  const schema = { type: 'object', properties: op.input, required: op.required ?? [], additionalProperties: false };
  const validate = ajv.compile(schema);
  operations.set(op.name, { ...op, schema, check: (input) => (validate(input) ? undefined : inWords(validate.errors!)) });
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
  const wrong = op.check(given);
  if (wrong) throw invalid(`${wrong}.`);
  return (await op.run(given)) ?? { ok: true };
}

// Small pieces of input schemas, to keep the definitions short.
export const id = { type: 'integer', description: 'Identifier' };
export const text = (description: string) => ({ type: 'string', description });
export const flag = (description: string) => ({ type: 'boolean', description });
export const list = (description: string) => ({ type: 'array', items: { type: 'string' }, description });
