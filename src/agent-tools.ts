// The tools that hosted agents have for others (HA-24, HA-25). An agent declares each of them in a
// file of its folder `tools`. The hub reads the files itself, so that no program of the agent has a
// say in what it is told; to the rest of the hub an agent with tools is a connection like any other.
import fs from 'node:fs';
import path from 'node:path';
import { load } from 'js-yaml';
import { agentData } from './agents.ts';
import { dataFolder } from './containers.ts';
import { all, get, run, getAgent, isAvailable, type Tool, type ToolDef } from './db.ts';
import { refreshTools, toolsOf } from './tools.ts';
import { PATTERNS_MAX, readSchema, type Schema } from './values.ts';

export const STATES = ['none', 'read', 'write'] as const;

// A tool as its file declares it.
export type Declared = {
  name: string;
  description: string;
  input: Schema;
  output?: Schema;
  // Can go on after its first answer (HA-27).
  session: boolean;
  // What it has of the agent (HA-26).
  state: (typeof STATES)[number];
  // Every call needs approval, whatever the admin has set.
  approval: boolean;
  // The program that does it. Without one Claude Code does it, which is told `text`.
  run?: string;
  text: string;
};
// Why a file is no tool.
export type Misunderstood = { file: string; reason: string };

// While the hub reads the files it does nothing else, so there are few and they are short.
const FILES_MAX = 20;
const SIZE_MAX = 16 * 1024;
// How many files of any kind may lie in the folder.
const ENTRIES_MAX = 1000;
export const DESCRIPTION_MAX = 4000;
const NAME = /^[a-z][a-z0-9_]{0,59}$/;
const FIELDS = ['description', 'input', 'output', 'run', 'state', 'approval', 'session'];

// ---------- reading ----------

// Reads a short file that an agent can write. The hub sees what no agent may, and it does nothing
// else meanwhile: so it follows no link, waits for nothing, and stops where the file gets too long,
// also when that happens while it reads.
export function readShort(file: string, max = SIZE_MAX): string {
  const { O_RDONLY, O_NOFOLLOW, O_NONBLOCK } = fs.constants;
  const fd = fs.openSync(file, O_RDONLY | O_NOFOLLOW | O_NONBLOCK);
  try {
    if (!fs.fstatSync(fd).isFile()) throw new Error('it is no file');
    const read = Buffer.alloc(max + 1);
    let size = 0;
    for (let more = 1; more && size <= max; size += more) more = fs.readSync(fd, read, size, read.length - size, null);
    if (size > max) throw new Error(`it is longer than ${max / 1024} KB`);
    return read.toString('utf8', 0, size);
  } finally {
    fs.closeSync(fd);
  }
}

// The files in the folder `tools`, which is no link either.
function filesOf(agentId: number): { file: string; text?: string; reason?: string }[] {
  const { O_RDONLY, O_DIRECTORY, O_NOFOLLOW } = fs.constants;
  const folder = path.join(dataFolder(agentData(agentId)), 'files', 'tools');
  let dir: number;
  try {
    dir = fs.openSync(folder, O_RDONLY | O_DIRECTORY | O_NOFOLLOW);
  } catch (e: any) {
    return e.code === 'ENOENT' ? [] : [{ file: 'tools', reason: 'it has to be a folder, and no link to one' }];
  }
  const at = `/proc/self/fd/${dir}`;
  try {
    const files: string[] = [];
    const entries = fs.opendirSync(at);
    try {
      for (let seen = 1, entry; (entry = entries.readSync()); seen++) {
        if (seen > ENTRIES_MAX) return [{ file: 'tools', reason: `it has more than ${ENTRIES_MAX} files` }];
        if (entry.name.endsWith('.md') && entry.name !== 'CLAUDE.md') files.push(entry.name);
      }
    } finally {
      entries.closeSync();
    }
    return files.sort().map((file, i) => {
      if (i >= FILES_MAX) return { file, reason: `an agent has at most ${FILES_MAX} tools` };
      try {
        return { file, text: readShort(`${at}/${file}`) };
      } catch (e: any) {
        return { file, reason: e.code === 'ELOOP' ? 'it is a link' : e.code ? `it cannot be read (${e.code})` : e.message };
      }
    });
  } finally {
    fs.closeSync(dir);
  }
}

// What one file declares; it fails with what is wrong. `left` is what the patterns of all files still
// have together.
function understand(name: string, content: string, left: { patterns: number }): Declared {
  const wrong = (reason: string): never => { throw new Error(reason); };
  if (!NAME.test(name)) wrong('the name of a tool has lowercase letters, digits and _, up to 60, and begins with a letter');
  const [, header, text = ''] = /^---\r?\n([^]*?)\r?\n---[ \t]*(?:\r?\n([^]*))?$/.exec(content) ?? [];
  if (header === undefined) wrong('it does not begin with a header between two lines ---');
  let h: any;
  try { h = load(header, { maxAliases: 0 }); } catch (e: any) { wrong(`its header is not YAML: ${String(e.message).split('\n')[0]}`); }
  if (!h || typeof h !== 'object' || Array.isArray(h)) wrong('its header has no fields');
  const strange = Object.keys(h).find((field) => !FIELDS.includes(field));
  if (strange !== undefined) wrong(`the field ${strange} is not known`);
  const { description, input = {}, output, run, state = 'read', approval = false, session = false } = h;
  if (typeof description !== 'string' || !description.trim()) wrong('it needs a description');
  if (description.length > DESCRIPTION_MAX) wrong(`its description is longer than ${DESCRIPTION_MAX} characters`);
  for (const [field, value] of Object.entries({ approval, session })) if (typeof value !== 'boolean') wrong(`${field} is true or false`);
  if (!STATES.includes(state)) wrong(`state is one of ${STATES.join(', ')}`);
  if (run !== undefined && (typeof run !== 'string' || !run.trim())) wrong('run is a command');
  if (!run && !text.trim()) wrong('it has neither a command in run nor a text below the header for Claude');
  const takes = readSchema(input, 'input', left, true);
  if (takes.type !== 'object') wrong('input has to name the values that the tool takes');
  return {
    name, description: description.trim(), input: takes, ...(output !== undefined && { output: readSchema(output, 'output', left) }),
    ...(run && { run: run.trim() }), state, approval, session, text: text.trim(),
  };
}

// What an agent declares at this moment.
export function readTools(agentId: number): { tools: Declared[]; misunderstood: Misunderstood[] } {
  const tools: Declared[] = [];
  const misunderstood: Misunderstood[] = [];
  const left = { patterns: PATTERNS_MAX };
  for (const { file, text, reason } of filesOf(agentId)) {
    try {
      if (text === undefined) throw new Error(reason);
      tools.push(understand(file.slice(0, -'.md'.length), text, left));
    } catch (e: any) {
      misunderstood.push({ file, reason: e.message });
    }
  }
  return { tools, misunderstood };
}

// ---------- as tools of a connection ----------

export function definitionOf({ name, description, input, output, run, state, approval, session }: Declared): ToolDef {
  return { name, description, inputSchema: input, ...(output && { outputSchema: output }), agent: { ...(run && { run }), state, approval, session } };
}

export const connectionOfAgent = (agentId: number) => get<{ id: number; name: string }>('SELECT id, name FROM connections WHERE agent_id = ?', agentId);

// The name of an agent as a connection, which begins the names of its tools (EP-3).
function connectionName(agentId: number): string {
  const name = getAgent(agentId)!.name.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 40) || `agent_${agentId}`;
  for (let n = 1; ; n++) {
    const free = n === 1 ? name : `${name}_${n}`;
    if (!get('SELECT 1 FROM connections WHERE name = ?', free)) return free;
  }
}

// Reads what an agent declares and keeps it as the tools of its connection, which it gets with its
// first tool. What is new or has changed is off until the admin confirms it (TL-4, TL-5).
export function refreshAgentTools(agentId: number): ReturnType<typeof readTools> {
  const read = readTools(agentId);
  let connection = connectionOfAgent(agentId)?.id;
  if (connection === undefined && read.tools.length) {
    connection = run('INSERT INTO connections (name, server_id, agent_id, created_at) VALUES (?, NULL, ?, ?)', connectionName(agentId), agentId, Date.now()).id;
  }
  if (connection !== undefined) refreshTools(connection, read.tools.map(definitionOf));
  return read;
}

// The tools that an agent has, on or not, for those who may try them (HA-30).
export function toolsToTry(agentId: number): Tool[] {
  refreshAgentTools(agentId);
  const connection = connectionOfAgent(agentId);
  return connection ? toolsOf(connection.id).filter((t) => !t.missing) : [];
}

// What `hub check` tells an agent about its files.
export function checkTools(agentId: number): string {
  const { tools, misunderstood } = refreshAgentTools(agentId);
  if (!tools.length && !misunderstood.length) return 'There is no tool in /workspace/tools.\n';
  const connection = connectionOfAgent(agentId);
  const kept = new Map(connection && toolsOf(connection.id).map((t) => [t.name, t]));
  const on = connection ? all<{ name: string }>('SELECT e.name FROM attachments a JOIN endpoints e ON e.id = a.endpoint_id WHERE a.connection_id = ? ORDER BY e.name', connection.id).map((e) => e.name) : [];
  return [
    ...tools.map((t) => {
      const has = kept.get(t.name)!;
      const who = !isAvailable(has) ? `off until the admin turns it on in the hub, under Connections, ${connection!.name}` : on.length ? `on, for whoever has the endpoint ${on.join(' or ')}` : 'on, but in no endpoint yet';
      return `${t.name}: understood, a ${t.session ? 'session' : 'tool'} that ${t.run ? `runs ${t.run}` : 'Claude does'}, state ${t.state}${t.approval ? ', with approval' : ''}; ${who}.`;
    }),
    ...misunderstood.map(({ file, reason }) => `${file}: NOT understood, ${reason}.`),
  ].join('\n') + '\n';
}
