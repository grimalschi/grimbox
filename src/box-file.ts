// What a box has and what it offers, as it says it in one file (OF-1): `box.yaml` in its folder. Here the file
// is read and understood. What does not fit is explained in plain words, for the box to correct.
import { CORE_SCHEMA, load, mergeTag } from 'js-yaml';
import { PATTERNS_MAX, readNarrower, readSchema, type Left, type Schema } from './values.ts';
import { readWhen } from './when.ts';

export const BOX_FILE = 'box.yaml';
export const FILE_MAX = 256 * 1024;
const ENTRIES_MAX = 50;
const TITLE_MAX = 100;
const DESCRIPTION_MAX = 4000;
const COMMAND_MAX = 4000;
const TEXT_MAX = 50_000;

export const SECTIONS = ['slots', 'webhooks', 'pages', 'tasks'] as const;
export type Section = (typeof SECTIONS)[number];

// ---------- what an entry can say ----------

// A value that the admin enters (MS-3). An address has the port at which it is used when none is entered.
export type Need = { kind: 'text' | 'secret' | 'address'; port?: number; description: string };
export type Needs = Record<string, Need>;
export type Limit = { count: number; seconds: number };
// What restricts a tool for everybody who comes through a slot (SL-2). Without a limit the one of the hub holds. `input`
// are the fields that are narrower than the server has them.
export type Restriction = { approval: boolean; limit?: Limit; input?: Record<string, Schema> };

// An MCP server behind a slot (MS-1): one that a command starts, or a remote one at an address.
export type Behind = {
  command?: string;
  url?: string;
  headers: Record<string, string>;
  needs: Needs;
  // It wants whoever uses it to sign in: at a remote server with OAuth (CN-9), or with this command (CN-8).
  hasOAuth: boolean;
  signin?: string;
  tools: Record<string, Restriction>;
};

// Whoever answers by itself: Claude, who is told `text`, or the program that `run` starts (SL-4, SL-5). It works
// in a copy of the box that is thrown away afterwards, or in the box itself (SL-3).
export type Answering = {
  name: string;
  description: string;
  input: Schema;
  output?: Schema;
  session: boolean;
  ephemeral: boolean;
  approval: boolean;
  limit?: Limit;
  run?: string;
  text: string;
  // It is for no box: it gives advice about calls that wait for approval (SL-7).
  isAdvice?: boolean;
};

type About = { name: string; title: string; description: string };
// One of the two is behind a slot.
export type Slot = About & { ephemeral: boolean; server?: Behind; asks?: Answering };
// A webhook answers with Claude or with a program (section 10). `input` is what the body has to be.
export type Webhook = About & { ephemeral: boolean; limit?: Limit; input?: Schema; output?: Schema; run?: string; text: string };
// What is done at a time or when an email has come to one of these mailboxes (section 11).
export type Task = About & { when?: string; zone?: string; mail?: string[]; chat?: string; run?: string; text: string };
// A page for people, which a program serves (section 13). The box opens with the one that is first.
export type Page = About & { run: string; isFirst: boolean };
export type Says = { slots: Slot; webhooks: Webhook; pages: Page; tasks: Task };

// ---------- parts of an entry ----------

type Fields = Record<string, any>;
const isMap = (value: unknown): value is Fields => !!value && typeof value === 'object' && !Array.isArray(value);
const wrong = (reason: string): never => { throw new Error(reason); };

const NAME = /^[a-z][a-z0-9_-]{0,39}$/;
const VARIABLE = /^[A-Za-z_][A-Za-z0-9_]{0,99}$/;
const TOOL = /^[\w./-]{1,128}$/;
const PLACEHOLDER = /\$\{(\w+)\}/g;
const PERIODS: Record<string, number> = { minute: 60, hour: 3600, day: 86_400 };

function only(fields: Fields, known: string[], where = ''): void {
  const strange = Object.keys(fields).find((field) => !known.includes(field));
  if (strange !== undefined) wrong(`${where}${strange} is not known here; known are ${known.join(', ')}`);
}

function textOf(value: unknown, field: string, max: number): string {
  if (typeof value !== 'string' || !value.trim()) return wrong(`${field} is a text`);
  if (value.length > max) wrong(`${field} is longer than ${max} characters`);
  return value.trim();
}

function flagOf(fields: Fields, field: string): boolean {
  const value = fields[field] ?? false;
  return typeof value === 'boolean' ? value : wrong(`${field} is true or false`);
}

// How a limit is written, and written again. More calls than these are none.
export const LIMIT_MAX = 999_999;
export function readLimit(value: unknown): Limit {
  const [, count, period] = /^([1-9]\d{0,5}) per (minute|hour|day)$/.exec(String(value)) ?? wrong('limit is written like 10 per hour, with minute, hour or day');
  return { count: Number(count), seconds: PERIODS[period] };
}
export const limitText = ({ count, seconds }: Limit) => `${count} per ${Object.keys(PERIODS).find((period) => PERIODS[period] === seconds)}`;
const limitOf = ({ limit }: Fields): { limit?: Limit } => (limit === undefined ? {} : { limit: readLimit(limit) });

// What restricts the fields of a tool: a fixed value, or what is narrower than the server has it.
function narrowerOf(input: unknown, left: Left): Restriction['input'] {
  if (!isMap(input) || !Object.keys(input).length || !Object.values(input).every(isMap)) return wrong('input names fields of the tool, each with what it is restricted to, such as { amount: { maximum: 500 } }');
  return Object.fromEntries(Object.entries<Fields>(input).map(([name, field]) => {
    if (!('const' in field)) return [name, readNarrower(field, name, left)];
    only(field, ['const', 'description'], `${name}: beside const `);
    return [name, field];
  }));
}

function restrictionOf(rule: unknown, tool: string, left: Left): Restriction {
  if (rule === null) return { approval: false };
  if (!isMap(rule)) return wrong(`beside ${tool} stands what restricts it, such as { approval: true }, or nothing`);
  only(rule, ['approval', 'limit', 'input'], `${tool}: `);
  try {
    return { approval: flagOf(rule, 'approval'), ...limitOf(rule), ...(rule.input !== undefined && { input: narrowerOf(rule.input, left) }) };
  } catch (e: any) { return wrong(`${tool}: ${e.message}`); }
}

function needsOf(given: unknown): Needs {
  if (given === undefined) return {};
  if (!isMap(given)) return wrong('needs names values, each with its kind: text, secret, or address:<port> for an address');
  return Object.fromEntries(Object.entries(given).map(([name, need]) => {
    if (!VARIABLE.test(name)) wrong(`needs: ${name} is no name of a variable`);
    const { kind, description = '', ...more } = isMap(need) ? need : { kind: need };
    only(more, [], `needs: ${name}: `);
    const [, port] = /^address:([1-9]\d{0,4})$/.exec(String(kind)) ?? [];
    if (kind !== 'text' && kind !== 'secret' && !(Number(port) < 65_536)) wrong(`needs: ${name} is text, secret or an address with its usual port, such as address:3306. What the address is the admin enters`);
    if (typeof description !== 'string' || description.length > 500) wrong(`needs: the description of ${name} is a text of up to 500 characters`);
    return [name, port ? { kind: 'address', port: Number(port), description } : { kind, description }];
  }));
}

// What is asked for or answered, as the fields of an object. `left` is what the patterns of all entries still
// have together.
function takesOf(input: unknown, left: Left): Schema {
  const takes = readSchema(input, 'input', left, true);
  return takes.type === 'object' ? takes : wrong('input has to name the values that are asked for');
}
const givesOf = ({ output }: Fields, left: Left) => (output === undefined ? {} : { output: readSchema(output, 'output', left) });

// Which of the words that say who does it an entry has: exactly one of them.
function doneBy<K extends string>(fields: Fields, words: K[], none: string): K {
  const there = words.filter((word) => fields[word] !== undefined);
  if (there.length !== 1) wrong(there.length ? `it has ${there.join(' and ')}, of which there can be one` : none);
  return there[0];
}

// ---------- slots (section 7) ----------

function serverOf(fields: Fields, left: Left): Behind {
  const { mcp, headers = {}, needs, signin, tools } = fields;
  const line = textOf(mcp, 'mcp', COMMAND_MAX);
  const isRemote = /^https?:\/\//.test(line);
  if (!isRemote && fields.headers !== undefined) wrong('headers are for a remote server');
  if (!isMap(headers) || !Object.values(headers).every((value) => typeof value === 'string')) wrong('headers are texts, each by its name');
  if (needs === 'oauth' && !isRemote) wrong('needs: oauth is for a remote server');
  if (isRemote && signin !== undefined) wrong('signin is a command for a server that a command starts; for a remote one it is needs: oauth');
  const wanted = needs === 'oauth' ? {} : needsOf(needs);
  if (isRemote) {
    if (Object.values(wanted).some(({ kind }) => kind === 'address')) wrong('a remote server is reached at its own address, so it needs no other');
    for (const [, name] of [line, ...Object.values(headers)].join('\n').matchAll(PLACEHOLDER)) if (!wanted[name]) wrong(`\${${name}} is used, but it is not among needs`);
  }
  if (!isMap(tools) || !Object.keys(tools).length) return wrong('tools names what others can use of the server, with nothing or a restriction beside each');
  const odd = Object.keys(tools).find((name) => !TOOL.test(name));
  if (odd !== undefined) wrong(`${JSON.stringify(odd)} is no name of a tool`);
  return {
    ...(isRemote ? { url: line } : { command: line }), headers, needs: wanted, hasOAuth: needs === 'oauth', ...(signin !== undefined && { signin: textOf(signin, 'signin', COMMAND_MAX) }),
    tools: Object.fromEntries(Object.entries(tools).map(([name, rule]) => [name, restrictionOf(rule, name, left)])),
  };
}

// The one tool of a slot in which Claude answers, or a program.
const ASK = 'ask';
const QUESTION = { question: { type: 'string', maxLength: 8000 } };

function answeringOf(fields: Fields, description: string, left: Left): Answering {
  const session = flagOf(fields, 'session');
  return {
    name: ASK, description, input: takesOf(fields.input ?? (session ? {} : QUESTION), left), ...givesOf(fields, left),
    session, ephemeral: flagOf(fields, 'ephemeral'), approval: flagOf(fields, 'approval'), ...limitOf(fields), ...doerOf(fields),
  };
}

// Who does it: a program or Claude.
const doerOf = ({ run, claude }: Fields) => ({ ...(run !== undefined && { run: textOf(run, 'run', COMMAND_MAX) }), text: claude === undefined ? '' : textOf(claude, 'claude', TEXT_MAX) });

// What is said about a call that waits for approval, in place of what a box could say of its answers (SL-7).
export type Verdict = 'approve' | 'reject' | 'unsure';
export type Said = { verdict: Verdict; why: string; details?: string };
const ADVICE = readSchema({
  type: 'object', required: ['verdict', 'why'],
  properties: {
    verdict: { enum: ['approve', 'reject', 'unsure'], description: 'What you would do in the place of whoever decides; unsure when you could not find it out' },
    why: { type: 'string', maxLength: 200, description: 'The reason in one short sentence. It is read first, and often nothing else' },
    details: { type: 'string', maxLength: 10_000, description: 'What you have looked at and what you have found, for whoever wants to know more: plain text in short lines, no Markdown. Left out when there is no more to say' },
  },
}, 'output');

function adviserOf(about: About, fields: Fields): Slot {
  if (fields.for !== 'approvals') wrong('for is approvals, for a slot that gives advice about them; a slot for other boxes does not have it');
  const word = doneBy(fields, ['run', 'claude'], 'it does not say who gives the advice: claude for you, or run for a program');
  only(fields, ['title', 'description', 'for', 'ephemeral', word]);
  if (fields.ephemeral !== undefined && fields.ephemeral !== true) wrong('advice is always given in a copy of the box, so ephemeral cannot be false');
  return { ...about, ephemeral: true, asks: { name: 'advise', description: about.description || about.title, input: takesOf({}, { patterns: 0 }), output: ADVICE, session: false, ephemeral: true, approval: false, isAdvice: true, ...doerOf(fields) } };
}

const ANSWERING = ['session', 'input', 'output', 'approval', 'limit'];
const BEHIND: Record<string, string[]> = { mcp: ['headers', 'needs', 'signin', 'tools'], claude: ANSWERING, run: ANSWERING };

function slotOf(about: About, fields: Fields, left: Left): Slot {
  if (fields.for !== undefined) return adviserOf(about, fields);
  const word = doneBy(fields, ['mcp', 'claude', 'run'], 'it does not say what is behind it: mcp for an MCP server, or claude for you');
  only(fields, ['title', 'description', 'ephemeral', word, ...BEHIND[word]]);
  if (word !== 'mcp') {
    const asks = answeringOf(fields, about.description || about.title, left);
    return { ...about, ephemeral: asks.ephemeral, asks };
  }
  const server = serverOf(fields, left);
  if (server.url && fields.ephemeral !== undefined) wrong('ephemeral is for what runs in this box, and the server is a remote one');
  // In the box itself Claude could read the values, and what a sign-in leaves, so a server that has some works in a
  // copy (CN-3).
  const hasSecrets = Object.keys(server.needs).length > 0 || !!server.signin;
  if (hasSecrets && fields.ephemeral === false) wrong('a server with needs always works in a copy, because in the box itself you could read the values');
  return { ...about, ephemeral: !server.url && (hasSecrets || flagOf(fields, 'ephemeral')), server };
}

// ---------- webhooks and tasks (sections 10 and 11) ----------

function webhookOf(about: About, fields: Fields, left: Left): Webhook {
  const word = doneBy(fields, ['run', 'claude'], 'it does not say who answers: run for a program, or claude for you');
  only(fields, ['title', 'description', 'ephemeral', 'limit', 'input', word, ...(word === 'claude' ? ['output'] : [])]);
  return { ...about, ephemeral: flagOf(fields, 'ephemeral'), ...limitOf(fields), ...(fields.input !== undefined && { input: takesOf(fields.input, left) }), ...givesOf(fields, left), ...doerOf(fields) };
}

function pageOf(about: About, fields: Fields): Page {
  only(fields, ['title', 'description', 'run', 'first']);
  if (fields.first !== undefined && typeof fields.first !== 'boolean') wrong('first is true or false');
  return { ...about, run: textOf(fields.run, 'run', COMMAND_MAX), isFirst: fields.first === true };
}

function taskOf(about: About, fields: Fields): Task {
  const word = doneBy(fields, ['run', 'claude'], 'it does not say who does it: claude with what you are told, or run for a program');
  only(fields, ['title', 'description', 'when', 'zone', 'mail', word, ...(word === 'claude' ? ['chat'] : [])]);
  const time = doneBy(fields, ['when', 'mail'], 'it does not say when: when with a time or a cron expression, or mail with a mailbox');
  const mail = [fields.mail ?? []].flat();
  if (mail.some((name) => typeof name !== 'string')) wrong('mail is the name of a mailbox, or a list of such names');
  const zone = fields.zone === undefined ? undefined : textOf(fields.zone, 'zone', 100);
  const when = time === 'when' ? textOf(fields.when, 'when', 200) : undefined;
  if (when) readWhen(when, zone ?? 'UTC');
  return { ...about, ...(when ? { when } : { mail }), ...(zone && { zone }), ...(fields.chat !== undefined && { chat: textOf(fields.chat, 'chat', 100) }), ...doerOf(fields) };
}

const READ: { [S in Section]: (about: About, fields: Fields, left: Left) => Says[S] } = { slots: slotOf, webhooks: webhookOf, pages: pageOf, tasks: taskOf };

// What one entry says.
export function understand<S extends Section>(section: S, name: string, entry: unknown, left: Left = { patterns: PATTERNS_MAX }): Says[S] {
  if (!NAME.test(name)) wrong('a name has lowercase letters, digits, _ and -, up to 40, and begins with a letter');
  if (!isMap(entry)) return wrong('it says nothing');
  const about = { name, title: textOf(entry.title, 'title', TITLE_MAX), description: entry.description === undefined ? '' : textOf(entry.description, 'description', DESCRIPTION_MAX) };
  return READ[section](about, entry, left);
}

// ---------- the file ----------

// What is wrong in it: with an entry, such as `slots.payments`, with a section, or with all of it.
type Misread = { entry: string; reason: string };
// Its entries, each as it was written.
export type BoxFile = { [S in Section]: Record<string, unknown> } & { wrong: Misread[] };

// With `&db` and `<<: *db` a part can be said once for several entries. Then a small file could stand for one without end.
const YAML = { schema: CORE_SCHEMA.withTags([mergeTag]), maxAliases: 100 };
const WEIGHT_MAX = 2_000_000;
function weigh(value: unknown, left = { weight: WEIGHT_MAX }): void {
  if ((left.weight -= typeof value === 'string' ? value.length : 1) < 0) throw new Error();
  if (value && typeof value === 'object') for (const part of Object.values(value)) weigh(part, left);
}

const nothing = (...misread: Misread[]): BoxFile => ({ slots: {}, webhooks: {}, pages: {}, tasks: {}, wrong: misread });

export function understandFile(text: string): BoxFile {
  let file: unknown;
  try { file = load(text, YAML); } catch (e: any) { return nothing({ entry: BOX_FILE, reason: `it is not YAML: ${String(e.message).split('\n')[0]}` }); }
  try { weigh(file); } catch { return nothing({ entry: BOX_FILE, reason: 'it says too much, once all that it repeats is written out' }); }
  if (file === undefined || file === null) return nothing();
  if (!isMap(file)) return nothing({ entry: BOX_FILE, reason: 'it has no sections' });
  const read = nothing(...Object.keys(file).filter((section) => !SECTIONS.includes(section as Section)).map((section) => ({ entry: section, reason: `this section is not known; known are ${SECTIONS.join(', ')}` })));
  const left = { patterns: PATTERNS_MAX };
  for (const section of SECTIONS) {
    const given = file[section] ?? {};
    if (!isMap(given)) {
      read.wrong.push({ entry: section, reason: 'it has to name entries' });
      continue;
    }
    for (const [i, [name, entry]] of Object.entries(given).entries()) {
      try {
        if (i >= ENTRIES_MAX) wrong(`there can be at most ${ENTRIES_MAX} of these`);
        understand(section, name, entry, left);
        read[section][name] = entry;
      } catch (e: any) {
        read.wrong.push({ entry: `${section}.${name}`, reason: e.message });
      }
    }
  }
  // Two slots of one server need the same, and what one of them leaves out is mostly forgotten.
  for (const [name, entry] of Object.entries(read.slots) as [string, Fields][]) {
    const other = entry.mcp !== undefined && entry.needs === undefined && Object.entries(read.slots as Record<string, Fields>).find(([, it]) => it.mcp === entry.mcp && it.needs !== undefined);
    if (!other) continue;
    read.wrong.push({ entry: `slots.${name}`, reason: `it has the same server as ${other[0]}, but does not say what the server needs` });
    delete read.slots[name];
  }
  return read;
}
