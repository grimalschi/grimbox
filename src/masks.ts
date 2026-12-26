// Masks (AP-10): a call as it is made, in which `{"$eval": "name"}` stands in place of each value that can differ, at any
// depth. The hub compares JSON with JSON and does not know what the values mean to a server. So a value takes a whole
// place and is never put into a text, where it could change what the rest of it says, as in a query.
import { isDeepStrictEqual } from 'node:util';
import { fit, readSchema, type Schema } from './values.ts';

type Values = Record<string, unknown>;
// `values` says for each name what can stand there.
type Mask = { arguments: Values; values: Record<string, Schema> };

const NAME = /^[A-Za-z_]\w{0,63}$/;
const NAMES_MAX = 50;
const DEPTH_MAX = 20;
const SIZE_MAX = 20_000;
// What nobody can judge at a glance has no place in a mask.
const NOT_HERE = ['pattern', 'default', 'description'];

const isMap = (value: unknown): value is Values => !!value && typeof value === 'object' && !Array.isArray(value);
const wrong = (reason: string): never => { throw new Error(reason); };
const inside = (value: unknown): unknown[] => (value && typeof value === 'object' ? Object.values(value) : []);
// Whether this is the place of a value.
const isPlace = (part: unknown): part is Values => isMap(part) && Object.hasOwn(part, '$eval');

function depthOf(value: unknown): number {
  let depth = 0;
  for (let level = inside(value); level.length && depth <= DEPTH_MAX; depth++) level = level.flatMap(inside);
  return depth;
}

const oddWord = (schema: Schema): string | undefined =>
  NOT_HERE.find((word) => word in schema) ?? [...Object.values<Schema>(schema.properties ?? {}), ...(schema.items ? [schema.items] : [])].map(oddWord).find(Boolean);

// Reads what a box has sent as a mask. Fails with what is wrong with it, in words for Claude.
export function readMask(form: unknown, described: unknown = {}): Mask {
  if (!isMap(form) || isPlace(form)) return wrong('arguments has to be the call as you make it, with its fields');
  if (!isMap(described)) return wrong('values has to say for each name what can stand there');
  if (Object.keys(described).length > NAMES_MAX || depthOf(form) > DEPTH_MAX || JSON.stringify([form, described]).length > SIZE_MAX) wrong(`there can be up to ${NAMES_MAX} names, ${DEPTH_MAX} levels and ${SIZE_MAX} characters`);
  const values = Object.fromEntries(Object.entries(described).map(([name, its]) => {
    if (!NAME.test(name)) wrong(`${JSON.stringify(name)} is no name for a value`);
    const schema = readSchema(its, name, undefined, true);
    const odd = oddWord(schema);
    if (odd) wrong(`${name} has the word ${odd}, which cannot stand here: say what is possible with an enum, a minimum and maximum, a format or a maxLength`);
    return [name, schema];
  }));
  const used = new Set<string>();
  const look = (part: unknown): void => {
    if (typeof part === 'string') {
      const within = [...part.matchAll(/\$\{\s*(\w+)\s*\}/g)].map(([, name]) => name).find((name) => Object.hasOwn(values, name));
      if (within) wrong(`${within} stands inside a text. A value takes a whole place, as {"$eval": "${within}"}; of texts that differ inside list those you need in an enum`);
    } else if (isPlace(part)) {
      const name = part.$eval;
      if (Object.keys(part).length > 1) wrong('$eval stands alone in its place');
      if (typeof name !== 'string' || !Object.hasOwn(values, name)) return wrong(`${JSON.stringify(name)} is not described in values`);
      used.add(name);
    } else inside(part).forEach(look);
  };
  look(form);
  const unused = Object.keys(values).find((name) => !used.has(name));
  if (unused) wrong(`${unused} is described in values and stands nowhere in arguments`);
  return { arguments: form, values };
}

// Whether a call has the form of a mask: everything in it is the same, but for the values, which have to be such as are
// described, and the same wherever their name stands.
export function hasForm({ arguments: form, values }: Mask, call: unknown): boolean {
  const found = new Map<unknown, unknown>();
  const isAlike = (part: unknown, its: unknown): boolean => {
    if (isPlace(part)) {
      const name = part.$eval as string;
      if (found.has(name)) return isDeepStrictEqual(found.get(name), its);
      try { fit(values[name], its, name); } catch { return false; }
      found.set(name, its);
      return true;
    }
    if (Array.isArray(part)) return Array.isArray(its) && its.length === part.length && part.every((one, i) => isAlike(one, its[i]));
    if (isMap(part)) return isMap(its) && Object.keys(its).length === Object.keys(part).length && Object.keys(part).every((name) => Object.hasOwn(its, name) && isAlike(part[name], its[name]));
    return part === its;
  };
  return isAlike(form, call);
}

// ---------- in words ----------

const number = (n: number) => (Number.isSafeInteger(n) ? n.toLocaleString('en') : String(n));

function rangeOf({ minimum, maximum, exclusiveMinimum, exclusiveMaximum, multipleOf }: Schema, what: string): string {
  const least = minimum !== undefined ? `from ${number(minimum)}` : exclusiveMinimum !== undefined ? `above ${number(exclusiveMinimum)}` : '';
  const most = maximum !== undefined ? `up to ${number(maximum)}` : exclusiveMaximum !== undefined ? `below ${number(exclusiveMaximum)}` : '';
  // Without a lower end it goes below zero, which is easily overlooked.
  const ends = [least, most, most && !least && 'also below zero'].filter(Boolean).join(', ');
  return `${ends ? `a ${what} ${ends}` : `any ${what}`}${multipleOf !== undefined ? `, a multiple of ${number(multipleOf)}` : ''}`;
}

const lengthOf = (least: number | undefined, most: number | undefined, what: string) =>
  [least && `at least ${number(least)}`, most !== undefined && `up to ${number(most)}`].filter(Boolean).map((part) => `${part} ${what}`).join(' and ');

// What can stand in a place, as a person reads it.
export function inWords(schema: Schema): string {
  // A text stands in quotes, so that one of a list cannot pass for two.
  if (schema.enum) return `one of ${schema.enum.map((one: unknown) => JSON.stringify(one)).join(', ')}`;
  return [schema.type].flat().map((type: string) => {
    if (type === 'integer') return rangeOf(schema, 'whole number');
    if (type === 'number') return rangeOf(schema, 'number');
    if (type === 'boolean') return 'true or false';
    if (type === 'null') return 'nothing';
    if (type === 'array') return `a list${schema.minItems || schema.maxItems !== undefined ? ` of ${lengthOf(schema.minItems, schema.maxItems, 'items')}` : ' of any length'}, each ${inWords(schema.items)}`;
    if (type === 'object') return `fields: ${Object.entries<Schema>(schema.properties).map(([name, field]) => `${name}, ${inWords(field)}`).join('; ') || 'none'}`;
    return schema.format ? `any ${schema.format === 'date' ? 'date' : 'date with a time'}` : `any text, ${lengthOf(schema.minLength, schema.maxLength, 'characters')}`;
  }).join(', or ');
}
