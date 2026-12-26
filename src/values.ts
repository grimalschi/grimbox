// Values that boxes describe for others (SL-4): what a tool or a step takes, and what comes
// out. The descriptions come from boxes, which may be mistaken or taken over, so they are checked
// here and not by a library that trusts them: an unknown word makes a description wrong instead of
// being passed over, and nothing can keep the hub busy for long.
import { RE2JS } from 're2js';

// JSON Schema.
export type Schema = { [word: string]: any };

const TYPES = ['object', 'array', 'string', 'number', 'integer', 'boolean', 'null'];
const NUMBERS = ['number', 'integer'];
// The words of a description, with the types to which they belong.
const WORDS: Record<string, string[] | undefined> = {
  type: undefined, enum: undefined, description: undefined, default: undefined,
  properties: ['object'], required: ['object'],
  items: ['array'], minItems: ['array'], maxItems: ['array'],
  pattern: ['string'], format: ['string'], minLength: ['string'], maxLength: ['string'],
  minimum: NUMBERS, maximum: NUMBERS, exclusiveMinimum: NUMBERS, exclusiveMaximum: NUMBERS, multipleOf: NUMBERS,
};
const DATE = /^\d{4}-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\d|3[01])$/;
const FORMATS: Record<string, (text: string) => boolean> = {
  date: (text) => DATE.test(text) && new Date(`${text}T00:00:00Z`).toISOString().startsWith(text),
  'date-time': (text) => DATE.test(text.slice(0, 10)) && /^.{10}T\d\d:\d\d(:\d\d(\.\d+)?)?(Z|[+-]\d\d:\d\d)$/.test(text) && !Number.isNaN(Date.parse(text)),
};
const DEPTH = 8;
// The API of Claude refuses a whole request when a tool in it has a value of another name, so one such
// tool would silence every box that has it: https://github.com/anthropics/claude-code/issues/34771
const NAME = /^[a-zA-Z0-9_-]{1,64}$/;

const isMap = (value: unknown): value is Record<string, any> => !!value && typeof value === 'object' && !Array.isArray(value);
const typeOf = (value: unknown) => (value === null ? 'null' : Array.isArray(value) ? 'array' : typeof value);
const isType = (value: unknown, type: string) => typeOf(value) === type || (type === 'integer' && Number.isInteger(value));
const isPlain = (value: unknown) => value === null || ['string', 'number', 'boolean'].includes(typeof value);

// ---------- patterns ----------

// RE2 takes a time that grows with the length of the text and with the size of the pattern, and not
// faster. So this much is allowed: how long a pattern may be, how large all those may be that are
// looked at together, and how much work one value may be, where a character costs the size of the
// pattern. The whole of it takes the hub a fraction of a second.
const PATTERN_MAX = 1000;
export const PATTERNS_MAX = 10_000;
const WORK_MAX = 4_000_000;

// The parts of a pattern: what is escaped, a class of characters, a counted repetition, a character.
const PARTS = /\\[^]|\[\^?\]?(?:\\[^]|\[:\^?\w+:\]|[^\]\\])*\]|\{(\d+)(?:,(\d*))?\}|[^]/g;

// The size of a pattern with its counted repetitions written out, as RE2 does it: `(ab){20}` is 20
// times as large as `(ab)`. Known before RE2 has the work.
function sizeOf(pattern: string): number {
  const groups = [0];
  let last = 0;
  for (const [part, least, most] of pattern.matchAll(PARTS)) {
    // Between \Q and \E nothing means what it looks like.
    if (part === '\\Q') return Infinity;
    if (part === '(') { groups.push(0); last = 0; continue; }
    if (least !== undefined) {
      const times = Math.max(1, Number(most || least));
      groups[groups.length - 1] += last * (times - 1);
      last *= times;
      continue;
    }
    last = part === ')' && groups.length > 1 ? 1 + groups.pop()! : 1;
    groups[groups.length - 1] += last;
  }
  // A class of Unicode has to be put together from hundreds of ranges.
  return groups.reduce((sum, size) => sum + size) + 100 * (pattern.match(/\\p/gi)?.length ?? 0);
}

// Takes a pattern off what those that are looked at together may still have, and returns why it cannot be used if
// that is so.
export type Left = { patterns: number };
function wrongPattern(pattern: unknown, left: Left): string | undefined {
  if (typeof pattern !== 'string' || pattern.length > PATTERN_MAX) return 'has a pattern that is no text or too long';
  left.patterns -= sizeOf(pattern);
  if (left.patterns < 0) return 'has a pattern that is too large, alone or together with the others; how long a text may be is better said with maxLength';
  try { RE2JS.compile(pattern); } catch (e: any) { return `has a pattern that cannot be used: ${e.message}`; }
  return undefined;
}

const compiled = new WeakMap<Schema, { size: number; re: RE2JS }>();
function patternOf(schema: Schema): { size: number; re: RE2JS } {
  let pattern = compiled.get(schema);
  if (!pattern) {
    pattern = { size: sizeOf(schema.pattern), re: RE2JS.compile(schema.pattern) };
    compiled.set(schema, pattern);
  }
  return pattern;
}

// ---------- descriptions ----------

// Reads a description, in which an object can be written as its fields alone, and returns it as full
// JSON Schema: with what has to be given, which is all that has no default unless `required` says
// otherwise, and that nothing else can be. Fails with what is wrong, in plain words. `left` is how large the patterns may still be,
// for several descriptions that are looked at together. Of what a caller gives, `isGiven`, every
// text has to have a limit: whoever can write what they like can try to talk a box into something.
export function readSchema(described: unknown, at: string, left: Left = { patterns: PATTERNS_MAX }, isGiven = false, depth = 0): Schema {
  const wrong = (reason: string): never => { throw new Error(`${at} ${reason}`); };
  if (!isMap(described) || (depth && !Object.keys(described).length)) return wrong('has to be described, with a type or an enum');
  if (depth > DEPTH) wrong('goes too deep');
  const fieldsOf = (fields: unknown, required?: unknown): Schema => {
    if (!isMap(fields)) return wrong('has properties that are not described');
    const odd = Object.keys(fields).find((name) => !NAME.test(name));
    if (odd !== undefined) wrong(`has a field named ${JSON.stringify(odd)}; a name has up to 64 letters of the Latin alphabet, digits, _ and -`);
    const properties = Object.fromEntries(Object.entries(fields).map(([name, field]) => [name, readSchema(field, name, left, isGiven, depth + 1)]));
    if (required !== undefined && !(Array.isArray(required) && required.every((name) => Object.hasOwn(properties, name)))) wrong('says in required what is none of its fields');
    return { properties, required: (required as string[] | undefined ?? Object.keys(properties)).filter((name) => !('default' in properties[name])), additionalProperties: false };
  };
  // One value alone is often written like this.
  if ('const' in described && isPlain(described.const)) {
    const { const: only, ...rest } = described;
    return readSchema({ ...rest, enum: [only] }, at, left, isGiven, depth);
  }
  // A field can be called `type` too, but then it is described itself.
  const { type, enum: values } = described;
  if (typeof type !== 'string' && !Array.isArray(type) && !Array.isArray(values)) return { type: 'object', ...fieldsOf(described) };

  const types: unknown[] = [type ?? []].flat();
  const strange = types.find((one) => !TYPES.includes(one as string));
  if (strange !== undefined) wrong(`has the type ${JSON.stringify(strange)}, which is not known`);
  if (!types.length && !values) wrong('has no type');
  for (const [word, value] of Object.entries(described)) {
    if (!Object.hasOwn(WORDS, word)) wrong(`has the word ${JSON.stringify(word)}, which is not known`);
    const belongs = WORDS[word];
    if (belongs && !belongs.some((one) => types.includes(one))) wrong(`has ${word}, which is for the type ${belongs[0]}`);
    if (/^(?:min|max|exclusive|multiple)/.test(word) && !(Number.isFinite(value) && (word !== 'multipleOf' || value > 0))) wrong(`has a ${word} that is not a number`);
    if (/(?:Length|Items)$/.test(word) && !(Number.isInteger(value) && value >= 0)) wrong(`has a ${word} that is no whole number`);
  }
  if (!['string', 'undefined'].includes(typeof described.description)) wrong('has a description that is no text');
  if (types.includes('array') && described.items === undefined) wrong('has to say with items what is in it');
  const { format, pattern, items, properties, required, default: absent } = described;
  if (values !== undefined && !(Array.isArray(values) && values.length && values.every(isPlain))) wrong('has an enum that is no list of texts, numbers, true, false or null');
  if (format !== undefined && !Object.hasOwn(FORMATS, format)) wrong(`has the format ${JSON.stringify(format)}; known are ${Object.keys(FORMATS).join(' and ')}, a pattern can say others`);
  if (isGiven && types.includes('string') && !values && format === undefined && pattern === undefined && described.maxLength === undefined) wrong('is a text without a limit: it needs an enum, a pattern, a format or a maxLength');
  const isWrong = pattern === undefined ? undefined : wrongPattern(pattern, left);
  if (isWrong) wrong(isWrong);
  const schema: Schema = { ...described, ...(types.includes('object') && fieldsOf(properties ?? {}, required)), ...(items !== undefined && { items: readSchema(items, `each of ${at}`, left, isGiven, depth + 1) }) };
  if (absent !== undefined) try { schema.default = fit(schema, absent, 'its default'); } catch (e: any) { wrong(`cannot be left out like that: ${e.message}`); }
  return schema;
}

// Reads what makes the description of somebody else narrower (SL-2), who says of which type it is. What is said here
// belongs to one type as well, which is enough to see whether it is right.
export function readNarrower(described: Record<string, any>, at: string, left: Left): Schema {
  if (!Object.keys(described).some((word) => word !== 'description')) throw new Error(`${at} is not restricted by anything`);
  if ('type' in described || 'enum' in described) return readSchema(described, at, left);
  const guessed = Object.keys(described).map((word) => WORDS[word]?.[0]).find((type) => type !== undefined) ?? 'string';
  // What is in a list need not be said again either.
  const { type, items, ...narrower } = readSchema({ type: guessed, ...(guessed === 'array' && { items: { type: 'null' } }), ...described }, at, left);
  return { ...narrower, ...('items' in described && { items }) };
}

// ---------- values ----------

// Returns a value with the defaults in it where something was left out. Fails with why it does not
// fit, in plain words.
export function fit(schema: Schema, value: unknown, at = 'it', left = { work: WORK_MAX }): unknown {
  const wrong = (reason: string): never => { throw new Error(`${at} ${reason}`); };
  const spend = (work: number) => { if ((left.work -= work) < 0) wrong('is too long to be checked'); };
  spend(1 + (schema.enum?.length ?? 0));
  const types: string[] = [schema.type ?? []].flat();
  if (types.length && !types.some((type) => isType(value, type))) wrong(`has to be ${types.join(' or ')}`);
  if (schema.enum && !schema.enum.includes(value)) wrong(`has to be one of ${JSON.stringify(schema.enum)}`);
  if (typeof value === 'number') {
    // One like 1e999 is read as endless and sent on as null.
    if (!Number.isFinite(value)) wrong('is too large or too small a number');
    if (value < schema.minimum) wrong(`has to be at least ${schema.minimum}`);
    if (value > schema.maximum) wrong(`has to be at most ${schema.maximum}`);
    if (value <= schema.exclusiveMinimum) wrong(`has to be more than ${schema.exclusiveMinimum}`);
    if (value >= schema.exclusiveMaximum) wrong(`has to be less than ${schema.exclusiveMaximum}`);
    const times = value / schema.multipleOf;
    if (Math.abs(times - Math.round(times)) > 1e-9 * Math.max(1, Math.abs(times))) wrong(`has to be a multiple of ${schema.multipleOf}`);
  }
  if (typeof value === 'string') {
    if (value.length < schema.minLength) wrong(`has to have at least ${schema.minLength} characters`);
    if (value.length > schema.maxLength) wrong(`may have at most ${schema.maxLength} characters`);
    if (schema.pattern) {
      const { size, re } = patternOf(schema);
      spend(size * value.length);
      if (!re.matcher(value).find()) wrong(`has to match ${schema.pattern}`);
    }
    if (schema.format && !FORMATS[schema.format](value)) wrong(`has to be a ${schema.format}`);
  }
  if (Array.isArray(value)) {
    if (value.length < schema.minItems) wrong(`has to have at least ${schema.minItems} items`);
    if (value.length > schema.maxItems) wrong(`may have at most ${schema.maxItems} items`);
    return schema.items ? value.map((item) => fit(schema.items, item, `each of ${at}`, left)) : value;
  }
  if (!isMap(value) || !schema.properties) return value;
  const strange = Object.keys(value).find((name) => !Object.hasOwn(schema.properties, name));
  if (strange !== undefined) throw new Error(`${strange} is not asked for`);
  const { required = Object.keys(schema.properties) } = schema;
  return Object.fromEntries(Object.entries<Schema>(schema.properties).flatMap(([name, field]) => {
    if (Object.hasOwn(value, name) && value[name] !== undefined) return [[name, fit(field, value[name], name, left)]];
    if ('default' in field) {
      spend(1 + JSON.stringify(field.default).length);
      return [[name, field.default]];
    }
    if (required.includes(name)) throw new Error(`${name} is missing`);
    return [];
  }));
}
