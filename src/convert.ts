// Brings over what an earlier version of the hub had (DEP-8): agents, servers and functions become boxes, and what an
// agent had over an endpoint becomes its connections. It is done once, at the first start, which can take minutes, and goes
// on after an interruption. What cannot be said in the new form is allowed less, never more, and told in the log.
import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { dump, load } from 'js-yaml';
import { understand, understandFile } from './box-file.ts';
import { boxData, connectionData } from './places.ts';
import { mailboxData, makeFolder } from './mail.ts';
import { fillFolders } from './boxes.ts';
import { readText } from './box-files.ts';
import { titleOf } from './chats.ts';
import { dataFolder, ensureImage, removeImagesOf, requireGvisor } from './containers.ts';
import { all, db, get, getBox, run, useZone, type FileEntry } from './db.ts';
import { configOf } from './docker.ts';
import { entriesOf, entryNamed, keepState, type Entry } from './entries.ts';
import { getOperation, HUB_SLOT } from './operations/registry.ts';
import { publish } from './publish.ts';
import { connectToHub } from './operations/slots.ts';
import { serverAt } from './runtime.ts';
import { freeName } from './slots.ts';
import { PATTERNS_MAX, readSchema } from './values.ts';

type Entries = Record<string, object>;
type File = { slots?: Entries; webhooks?: Entries; tasks?: Entries };

const say = (what: string) => console.log(`Bringing over: ${what}`);

// A name as the entries of a file have it, which no other has.
function nameFor(text: string, taken: object = {}, max = 36): string {
  const name = text.toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^[^a-z]+|-+$/g, '').slice(0, max) || 'one';
  for (let n = 1; ; n++) {
    const free = n === 1 ? name : `${name}-${n}`;
    if (!Object.hasOwn(taken, free)) return free;
  }
}

const OLD = ['agent_endpoints', 'agent_mailboxes', 'attachments', 'triggers', 'tools', 'connections', 'servers', 'functions', 'endpoints', 'mailboxes', 'agents'].map((name) => `old_${name}`);

export async function convert(): Promise<void> {
  if (!get(`SELECT 1 FROM sqlite_master WHERE name = 'old_agents'`)) return;
  if (OLD.some((table) => get(`SELECT 1 FROM ${table}`))) {
    await requireGvisor();
    say('a copy of the database is kept beside it. To go back, put it in its place and rename the folder boxes to agents.');
    for (const [from, to] of [['agents', 'boxes'], ['connections', 'old-connections']]) if (fs.existsSync(dataFolder(from)) && !fs.existsSync(dataFolder(to))) fs.renameSync(dataFolder(from), dataFolder(to));
    fs.rmSync(dataFolder('boxes/sign-in'), { recursive: true, force: true });
    // What is brought over is not done again. What belonged to it is still needed.
    db.exec('PRAGMA foreign_keys = OFF');
    for (const [table, bringOver] of [['old_agents', convertAgent], ['old_servers', convertServer], ['old_functions', convertFunction]] as const) {
      for (const row of all(`SELECT * FROM ${table} ORDER BY id`)) {
        await bringOver(row);
        run(`DELETE FROM ${table} WHERE id = ?`, row.id);
      }
    }
    convertHub();
    convertMail();
    fs.rmSync(dataFolder('old-connections'), { recursive: true, force: true });
  }
  db.exec(`PRAGMA foreign_keys = OFF; ${OLD.map((table) => `DROP TABLE ${table};`).join(' ')} PRAGMA foreign_keys = ON`);
}

// Makes a box of what was none, with a name that no other has.
function make(wanted: string, about: string, { container = 'own', files = [], env = '[]', sites = null, asks = true, idle_s }: { container?: string; files?: FileEntry[]; env?: string; sites?: string[] | null; asks?: boolean; idle_s: number | null }): number {
  let name = wanted;
  for (let n = 2; get('SELECT 1 FROM boxes WHERE name = ?', name); n++) name = `${wanted} ${n}`;
  const { id } = run('INSERT INTO boxes (name, container, files, env, sites, sites_approval, idle_s) VALUES (?, ?, ?, ?, ?, ?, ?)',
    name, container, JSON.stringify(files), env, sites && JSON.stringify(sites), Number(asks), idle_s ?? 300);
  fillFolders(id);
  fs.writeFileSync(path.join(dataFolder(boxData(id)), 'files', 'CLAUDE.md'), `# What you are for\n\n${about}\n`);
  return id;
}

// Writes the file of a box and publishes it, without starting anything. What could not be published is left out.
async function offer(boxId: number, file: File): Promise<void> {
  for (const { entry, reason } of understandFile(dump(file)).wrong) {
    const [section, name] = entry.split('.') as [keyof File, string];
    delete file[section]?.[name];
    say(`${getBox(boxId)!.name}: ${entry} is left out: ${reason}.`);
  }
  if (!Object.values(file).some((entries) => Object.keys(entries).length)) return;
  const folder = path.join(dataFolder(boxData(boxId)), 'files');
  const name = path.join(folder, 'box.yaml');
  fs.rmSync(name, { force: true });
  fs.writeFileSync(name, `# Written by the hub from what an earlier version of it had.\n${dump(file, { lineWidth: 110 })}`);
  fs.chmodSync(name, 0o666);
  await publish(boxId, true).catch((e) => say(`${getBox(boxId)!.name}: ${e.message}`));
}

// ---------- agents ----------

// The Dockerfiles that agents got from the hub, by the beginning of their hashes. Their containers are now the hub's
// own.
const GIVEN: Record<string, 'standard' | 'browser'> = { '66ab73c846c350c1': 'standard', '35df8ec0d4ff0d9d': 'browser', '782e75b73085ce07': 'browser', 'b41bbeb4ab6f0cb9': 'browser' };

const HEADER = /^---\r?\n([^]*?)\r?\n---\r?\n?/;
const filesIn = (boxId: number, folder: string): [string, string][] => {
  const at = path.join(dataFolder(boxData(boxId)), 'files', folder);
  const names = fs.lstatSync(at, { throwIfNoEntry: false })?.isDirectory() ? fs.readdirSync(at) : [];
  return names.filter((name) => name.endsWith('.md') && name !== 'CLAUDE.md').map((name) => [name.slice(0, -3), readText(boxId, `/workspace/${folder}/${name}`) ?? '']);
};
function headerOf(text: string): Record<string, any> {
  try { return (load(HEADER.exec(text)?.[1] ?? '') as Record<string, any>) ?? {}; } catch { return {}; }
}
// Programs that answered a call were spoken with in another way: they got a step as a line of JSON, and printed a line with
// its result or an error. This one does it for them.
const AS_BEFORE = 'as-before.mjs';
const BRIDGE = `// Asks a program in the way of an earlier version of the hub: node programs/${AS_BEFORE} '<command>'
import { spawn } from 'node:child_process';
import readline from 'node:readline';

let given = '';
for await (const part of process.stdin) given += part;
const program = spawn('sh', ['-c', process.argv[2]], { stdio: ['pipe', 'pipe', 'inherit'] });
program.stdin.write(JSON.stringify({ step: 'start', arguments: JSON.parse(given) }) + '\\n');
for await (const line of readline.createInterface({ input: program.stdout })) {
  let said;
  try { said = JSON.parse(line); } catch { /* It is no answer. */ }
  if (said?.result === undefined && said?.error === undefined) { console.error(line); continue; }
  console.log(said.error ?? JSON.stringify(said.result));
  program.kill();
  process.exit(said.error === undefined ? 0 : 1);
}
process.exit(2);
`;
function asBefore(boxId: number, line: string): string {
  const folder = path.join(dataFolder(boxData(boxId)), 'files', 'programs');
  fs.mkdirSync(folder, { recursive: true });
  fs.writeFileSync(path.join(folder, AS_BEFORE), BRIDGE);
  fs.chmodSync(folder, 0o777);
  fs.chmodSync(path.join(folder, AS_BEFORE), 0o666);
  return `node programs/${AS_BEFORE} '${line.replaceAll("'", `'\\''`)}'`;
}

const firstLine = (text: string, or: string) => text.trim().split('\n')[0].slice(0, 100).trim() || or;

async function convertAgent({ id, files }: { id: number; files: string }): Promise<void> {
  const box = getBox(id)!;
  const dockerfile = (JSON.parse(files) as FileEntry[]).find((f) => f.path === 'Dockerfile')?.content ?? '';
  const given = GIVEN[crypto.createHash('sha256').update(dockerfile).digest('hex').slice(0, 16)];
  run('UPDATE boxes SET container = ?, files = ?, error = NULL WHERE id = ?', given ?? 'own', given ? '[]' : files, id);
  await removeImagesOf(`agent-${id}`);
  say(`the agent ${box.name} is a box now${given ? '' : ', with a container of its own'}.`);

  // Its chats, and what the interface knew of them.
  const memory = JSON.parse(readText(id, '~/.config/interface.json') || '{}');
  const folder = path.join(dataFolder(boxData(id)), 'home', '.claude/projects/-workspace');
  const chats = fs.existsSync(folder) ? fs.readdirSync(folder).map((name) => /^([\da-f-]{36})\.jsonl$/.exec(name)?.[1]).filter((chat) => chat !== undefined) : [];
  for (const chat of chats) convertChat(id, chat, Math.round(memory.said?.[chat] ?? fs.statSync(path.join(folder, `${chat}.jsonl`)).mtimeMs));
  for (const chat of memory.unseen ?? []) run('UPDATE chats SET unseen = 1 WHERE id = ?', chat);
  run('UPDATE boxes SET model = ?, effort = ? WHERE id = ?', memory.model ?? '', memory.effort ?? '', id);

  const file: Required<File> = { slots: {}, webhooks: {}, tasks: {} };
  for (const [name, text] of filesIn(id, 'tools')) {
    const { description = name, input, output, run: line, state = 'read', approval, session } = headerOf(text);
    const about = text.replace(HEADER, '').trim();
    file.slots[nameFor(name, file.slots)] = {
      title: firstLine(String(description), name), description: String(description), ...(line ? { run: session ? `cd tools && ${line}` : asBefore(id, `cd tools && ${line}`) } : { claude: about || String(description) }),
      ...(state === 'write' ? {} : { ephemeral: true }), ...(session && { session: true }), ...(input && { input }), ...(output && { output }), ...(approval && { approval: true }),
    };
  }
  const paused: string[] = [];
  for (const [name, text] of filesIn(id, 'tasks')) {
    const { name: title = name, when = '', zone, chat, paused: isPaused } = headerOf(text);
    const mail = /^mail\b[\s,]*(.+)$/.exec(String(when))?.[1].split(/[\s,]+/).filter(Boolean);
    const own = nameFor(name, file.tasks);
    file.tasks[own] = { title: firstLine(String(title), name), ...(mail ? { mail } : { when: String(when) }), ...(zone && { zone: String(zone) }), ...(chat && { chat: String(chat) }), claude: text.replace(HEADER, '').trim() || String(title) };
    if (isPaused === true) paused.push(own);
  }
  for (const trigger of all('SELECT * FROM old_triggers WHERE agent_id = ?', id)) {
    const own = nameFor(trigger.name, file.webhooks);
    file.webhooks[own] = { title: trigger.name.slice(0, 100), claude: trigger.instruction, ...limited('input', JSON.parse(trigger.input)), ...limited('output', JSON.parse(trigger.output)) };
    say(`the trigger ${trigger.name} of ${box.name} is a webhook now, with another address.`);
  }
  await offer(id, file);
  for (const name of paused) keepState('tasks', entryNamed(id, 'tasks', name)?.id ?? 0, { isPaused: true });
  const { zone } = JSON.parse(readText(id, '~/.config/tasks.json') || '{}');
  if (zone) useZone(zone);
}

// Takes over a chat of people that Claude Code has in the home of a box. What it has of others is not marked as one.
function convertChat(boxId: number, id: string, at: number): void {
  let [title, first, isChat] = ['', '', false];
  for (const line of (readText(boxId, `~/.claude/projects/-workspace/${id}.jsonl`, 4 * 1024 * 1024) ?? '').split('\n')) {
    let entry: any;
    try { entry = JSON.parse(line); } catch { continue; }
    if (entry.type === 'custom-title') title = String(entry.customTitle ?? '');
    if (entry.type === 'tag') isChat = entry.tag === 'chat';
    const content = entry.type === 'user' && !entry.isMeta && !entry.parentUuid ? entry.message?.content : undefined;
    if (!first && content) first = typeof content === 'string' ? content : (content.find((b: any) => b.type === 'text')?.text ?? '');
  }
  // One that was copied from another agent is of the first of them.
  if (isChat) run('INSERT OR IGNORE INTO chats (id, box_id, title, created_at, said_at) VALUES (?, ?, ?, ?, ?)', id, boxId, title || titleOf(first), at, at);
}

// A schema of a trigger in the form that a webhook has: as the fields of an object, each text with a limit. One
// that cannot be written so is left out, and Claude judges what came by itself.
function limited(what: 'input' | 'output', schema: any): object {
  const bound = (part: any): any => {
    if (!part || typeof part !== 'object') return part;
    if (Array.isArray(part)) return part.map(bound);
    const its = Object.fromEntries(Object.entries(part).filter(([word]) => !['$schema', 'additionalProperties', 'required', 'title', 'examples'].includes(word)).map(([word, value]) => [word, word === 'properties' ? Object.fromEntries(Object.entries(value as object).map(([name, field]) => [name, bound(field)])) : word === 'items' ? bound(value) : value]));
    return what === 'input' && its.type === 'string' && !its.enum && !its.pattern && !its.format && its.maxLength === undefined ? { ...its, maxLength: 20_000 } : its;
  };
  const fields = bound(schema)?.properties;
  const its = { type: 'object', properties: fields, required: (schema?.required ?? []).filter((name: string) => Object.hasOwn(fields ?? {}, name)) };
  try {
    if (fields && Object.keys(fields).length && readSchema(its, what, { patterns: PATTERNS_MAX }, what === 'input')) return { [what]: its };
  } catch { /* told below */ }
  return what === 'output' ? { output: { answer: { type: 'string' } } } : {};
}

// ---------- servers and the connections to them ----------

// What a server or a function was built from. One that was a finished image is built from that.
const filesOf = ({ kind, image, files }: any): FileEntry[] => (kind === 'image' ? [{ path: 'Dockerfile', content: `FROM ${image}\n` }] : JSON.parse(files));

const PERIODS: Record<number, string> = { 60: 'minute', 3600: 'hour', 86_400: 'day' };
function limitOf({ rate_count: count, rate_period_s: seconds }: any): object {
  if (!count || !seconds) return {};
  return { limit: PERIODS[seconds] ? `${count} per ${PERIODS[seconds]}` : `${Math.max(1, Math.floor((count * 86_400) / seconds))} per day` };
}

// What restricts a tool, as a slot says it. A narrower form that is more than narrower fields cannot be said, so
// a person approves every call instead.
function ruleOf(tool: any, connection: string): object | null {
  const rule: Record<string, unknown> = { ...(tool.approval && { approval: true }), ...limitOf(tool), ...(tool.rule_code?.trim() && { approval: true }) };
  if (tool.rule_code?.trim()) say(`the restriction of ${tool.name} in the connection ${connection} was code, which a slot has none of, so every call is approved now.`);
  if (tool.rule_schema) {
    const [narrow, whole] = [JSON.parse(tool.rule_schema), JSON.parse(tool.definition).inputSchema ?? {}];
    const { properties = {}, ...rest } = narrow;
    const { properties: known = {}, ...others } = whole;
    const fields = Object.entries<any>(properties).filter(([name, field]) => JSON.stringify(field) !== JSON.stringify(known[name]));
    const isMore = JSON.stringify(sorted(rest)) !== JSON.stringify(sorted(others)) || fields.some(([name, field]) => !known[name] || !field || typeof field !== 'object') || Object.keys(known).some((name) => !(name in properties));
    const said = fields.filter(([name, field]) => known[name] && canBeSaid(name, field));
    if (said.length) rule.input = Object.fromEntries(said);
    if (isMore || said.length < fields.length) {
      rule.approval = true;
      say(`the restriction of ${tool.name} in the connection ${connection} has more in it than narrower fields, so every call is approved now.`);
    }
  }
  return Object.keys(rule).length ? rule : null;
}
function canBeSaid(name: string, field: unknown): boolean {
  try { return !!understand('slots', 'x', { title: 'x', mcp: 'x', tools: { x: { input: { [name]: field } } } }); } catch { return false; }
}
const sorted = (value: Record<string, unknown>) => Object.fromEntries(Object.entries(value).map(([name, its]) => [name, name === 'required' && Array.isArray(its) ? its.toSorted() : its]).sort(([a], [b]) => String(a).localeCompare(String(b))));

// A word of a command as a shell reads it, in which the values among it are filled in.
const word = (text: string) => (/^[\w@%+=:,./-]+$/.test(text) ? text : text.includes('${') ? `"${text.replace(/["\\`]|\$(?!\{\w+\})/g, '\\$&')}"` : `'${text.replaceAll("'", `'\\''`)}'`);

async function commandOf(server: any, files: FileEntry[]): Promise<string> {
  const [entrypoint, command, env] = [server.entrypoint, server.command, server.env].map((it) => JSON.parse(it || '[]'));
  const its = await configOf(await ensureImage({ files, owner: `server-${server.id}` }));
  const words = [...entrypoint.length ? entrypoint : its.Entrypoint ?? [], ...command.length ? command : entrypoint.length ? [] : its.Cmd ?? []];
  const folder = its.WorkingDir && its.WorkingDir !== '/' ? `cd ${word(its.WorkingDir)} && ` : '';
  return `${folder}${env.map(({ name, value }: any) => `${name}=${word(value)} `).join('')}exec ${words.map(word).join(' ')}`;
}

async function convertServer(server: any): Promise<void> {
  const [headers, fields, signin] = [server.headers, server.fields, server.signin].map((it) => JSON.parse(it || '[]'));
  const files = filesOf(server);
  const connections = all('SELECT * FROM old_connections WHERE server_id = ? ORDER BY id', server.id);
  const isRemote = server.kind === 'remote';
  let line = server.url;
  if (!isRemote) {
    try { line = await commandOf(server, files); } catch (e: any) {
      line = 'echo The hub did not find the command with which the image starts. >&2; exit 1';
      say(`the image of the server ${server.name} cannot be had: ${e.message}`);
    }
  }
  // One of the connections without a list of sites had everything open.
  const isOpen = !isRemote && connections.some((c) => c.sites === null);
  const sites = connections.length && !isRemote ? isOpen ? null : [...new Set(connections.flatMap((c) => JSON.parse(c.sites)))] : [];
  const id = make(server.name, `You hold the MCP server “${server.name}”. \`box.yaml\` says who can use what of it.${isRemote ? '' : ' Its image is the container you are in.'}`, {
    container: isRemote ? 'standard' : 'own', files: isRemote ? [] : files, sites, asks: connections.some((c) => c.sites_approval) || !connections.length, idle_s: server.idle_s,
  });
  await removeImagesOf(`server-${server.id}`);
  say(`the server ${server.name} is the box ${getBox(id)!.name} now.`);

  // The connections with the same rules share a slot.
  const slots: Entries = {};
  const slotOf = new Map<number, string>();
  for (const c of connections) {
    const vals = valuesOf(c, fields);
    const needs = Object.fromEntries(fields.filter((f: any) => f.required || vals[f.name]).map((f: any) => [f.name, f.description ? { kind: f.secret ? 'secret' : 'text', description: f.description.slice(0, 500) } : f.secret ? 'secret' : 'text']));
    const tools = Object.fromEntries(all('SELECT * FROM old_tools WHERE connection_id = ? AND enabled = 1 AND confirmed = 1 ORDER BY id', c.id).map((tool) => [tool.name, ruleOf(tool, c.name)]));
    if (!Object.keys(tools).length) {
      say(`the connection ${c.name} had no tool turned on, so there is no slot for it. The values that were entered are in the copy of the database.`);
      continue;
    }
    const oauth = JSON.parse(c.oauth || '{}');
    const says = {
      mcp: line, ...(isRemote && headers.length && { headers: Object.fromEntries(headers.map((h: any) => [h.name, h.value])) }),
      ...(Object.keys(needs).length ? { needs } : isRemote && (oauth.tokens || oauth.needed || oauth.client) ? { needs: 'oauth' } : {}), ...(signin.length && { signin: signin.map(word).join(' ') }),
      ...(!isRemote && { ephemeral: true }), tools,
    };
    const same = Object.entries(slots).find(([, { title, ...other }]: any) => JSON.stringify(other) === JSON.stringify(says));
    const own = same?.[0] ?? nameFor(c.name, slots);
    if (!same) slots[own] = { title: server.name.slice(0, 100), ...says };
    slotOf.set(c.id, own);
  }
  await offer(id, { slots });
  for (const c of connections) await convertConnection(c, entriesOf(id, 'slots').find(({ name, says }) => says && name === slotOf.get(c.id)), valuesOf(c, fields), id);
}

const valuesOf = (c: any, fields: any[]): Record<string, string> => {
  const vals = JSON.parse(c.vals || '{}');
  return Object.fromEntries(fields.map((f) => [f.name, vals[f.name] || f.default || '']).filter(([, value]) => value));
};

// Every agent that had a connection over one of its endpoints is connected to the slot. One that no agent had, because
// an application outside used it, is kept for the box itself, with its values.
async function convertConnection(c: any, slot: Entry<'slots'> | undefined, vals: Record<string, string>, boxId: number): Promise<void> {
  if (!slot) return;
  const users = all<{ id: number }>('SELECT DISTINCT e.agent_id AS id FROM old_attachments a JOIN old_agent_endpoints e ON e.endpoint_id = a.endpoint_id WHERE a.connection_id = ?', c.id).map(({ id }) => id);
  if (!users.length) {
    say(`no agent used the connection ${c.name}, so only its own box is connected.`);
    users.push(boxId);
  }
  const tools = all('SELECT definition FROM old_tools WHERE connection_id = ? AND missing = 0 ORDER BY id', c.id).map(({ definition }) => JSON.parse(definition));
  for (const [n, user] of users.entries()) {
    const { id } = run('INSERT INTO connections (box_id, name, slot_id, address, vals, oauth, tools) VALUES (?, ?, ?, ?, ?, ?, ?)',
      user, freeName(user, c.name), slot.id, serverAt(slot.says!.server!), JSON.stringify(vals), n ? '{}' : c.oauth || '{}', JSON.stringify(tools));
    const data = dataFolder(`old-connections/${c.id}`);
    if (!fs.existsSync(data)) continue;
    fs.mkdirSync(path.dirname(dataFolder(connectionData(id))), { recursive: true });
    await promisify(execFile)('cp', ['-a', data, dataFolder(connectionData(id))]).catch((e) => say(`the data of the connection ${c.name} could not be copied: ${e.message}`));
  }
}

// ---------- functions ----------

// There are none any more. What one was is kept as a box, for Claude in it to make a webhook of.
async function convertFunction(fn: any): Promise<void> {
  const id = make(fn.name, `You come from the function “${fn.name}” of an earlier version of the hub: an HTTP server that answered at \`/fn/${fn.name}/\`. The hub has no functions any more, so nobody calls it now. Its image is the container you are in, and what it kept in \`/data\` is in the folder \`data\`. Services outside reach you again when you offer a webhook in \`box.yaml\`.`, {
    files: filesOf(fn), env: fn.env, sites: fn.sites && JSON.parse(fn.sites), asks: !!fn.sites_approval, idle_s: fn.idle_s,
  });
  const data = dataFolder(`functions/${fn.id}`);
  if (fs.existsSync(data)) await promisify(execFile)('cp', ['-a', data, path.join(dataFolder(boxData(id)), 'files', 'data')]).catch((e) => say(`the data of the function ${fn.name} could not be copied: ${e.message}`));
  await removeImagesOf(`function-${fn.id}`);
  say(`the function ${fn.name} is the box ${getBox(id)!.name} now. It answers no more at its address.`);
}

// ---------- the hub itself ----------

// An agent that had operations of the hub as tools still has those that there are under the same names.
function convertHub(): void {
  const old = get<{ id: number }>('SELECT id FROM old_connections WHERE server_id IS NULL AND agent_id IS NULL');
  if (!old) return;
  const operations = all('SELECT * FROM old_tools WHERE connection_id = ? AND enabled = 1', old.id)
    .map(({ name, approval, rule_schema, rule_code }) => ({ name: name.replace(/^agent_/, 'box_'), approval: !!(approval || rule_schema || rule_code) })).filter(({ name }) => getOperation(name));
  for (const { id } of all<{ id: number }>('SELECT DISTINCT e.agent_id AS id FROM old_attachments a JOIN old_agent_endpoints e ON e.endpoint_id = a.endpoint_id WHERE a.connection_id = ?', old.id)) connectToHub(id, freeName(id, HUB_SLOT), operations);
}

// ---------- mail ----------

// A mailbox belongs to one box now: the first agent that could read it has it.
function convertMail(): void {
  for (const { id, name, address } of all('SELECT * FROM old_mailboxes')) {
    const from = dataFolder(`mail/${id}`);
    const mailbox = get<{ box_id: number; name: string }>('SELECT box_id, name FROM mailboxes WHERE id = ?', id);
    if (!mailbox) {
      say(`no agent could read the mailbox ${name}, so ${address} takes no emails any more. What came to it is in ${from}.`);
      continue;
    }
    const to = dataFolder(mailboxData(mailbox));
    if (fs.existsSync(from)) fs.renameSync(from, path.join(dataFolder(makeFolder(path.posix.dirname(mailboxData(mailbox)))), name)); else makeFolder(mailboxData(mailbox));
    const others = all<{ name: string }>('SELECT b.name FROM old_agent_mailboxes a JOIN boxes b ON b.id = a.agent_id WHERE a.mailbox_id = ? AND a.agent_id != ?', id, mailbox.box_id).map((box) => box.name);
    say(`the mailbox ${name} belongs to ${getBox(mailbox.box_id)!.name} now${others.length ? `, and not to ${others.join(', ')} any more` : ''}. It is in ${to}.`);
  }
}
