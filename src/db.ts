// Stored state: one SQLite file in the hub's data folder.
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import { config } from './config.ts';

fs.mkdirSync(config.dataDir, { recursive: true });
export const db = new DatabaseSync(path.join(config.dataDir, 'grimbox.db'));
db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');

// The layout of the stored state, as steps in the order they were made. A hub that starts on
// older data runs the steps that data has not seen (DEP-7). A step that was released is never
// changed afterwards: what the layout needs next is added as a new step. The first step says
// IF NOT EXISTS because data written before the steps were counted already has its tables.
const STEPS: string[] = [`
CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS servers (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL UNIQUE,
  kind TEXT NOT NULL CHECK (kind IN ('image', 'files', 'remote')),
  image TEXT NOT NULL DEFAULT '',
  files TEXT NOT NULL DEFAULT '[]',
  url TEXT NOT NULL DEFAULT '',
  headers TEXT NOT NULL DEFAULT '[]',
  entrypoint TEXT NOT NULL DEFAULT '[]',
  command TEXT NOT NULL DEFAULT '[]',
  env TEXT NOT NULL DEFAULT '[]',
  fields TEXT NOT NULL DEFAULT '[]',
  signin TEXT NOT NULL DEFAULT '[]',
  idle_s INTEGER,
  stop_s INTEGER,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS functions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL UNIQUE,
  kind TEXT NOT NULL CHECK (kind IN ('image', 'files')),
  image TEXT NOT NULL DEFAULT '',
  files TEXT NOT NULL DEFAULT '[]',
  env TEXT NOT NULL DEFAULT '[]',
  idle_s INTEGER,
  stop_s INTEGER,
  error TEXT,
  output TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL
);
-- A connection without a server is the hub itself (AD-9). Identifiers are never used again,
-- so a new connection cannot inherit the data folder of a removed one.
CREATE TABLE IF NOT EXISTS connections (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL UNIQUE,
  server_id INTEGER REFERENCES servers(id),
  vals TEXT NOT NULL DEFAULT '{}',
  error TEXT,
  oauth TEXT NOT NULL DEFAULT '{}',
  approval_function_id INTEGER REFERENCES functions(id),
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS tools (
  id INTEGER PRIMARY KEY,
  connection_id INTEGER NOT NULL REFERENCES connections(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  definition TEXT NOT NULL,
  pending TEXT,
  confirmed INTEGER NOT NULL DEFAULT 0,
  enabled INTEGER NOT NULL DEFAULT 0,
  missing INTEGER NOT NULL DEFAULT 0,
  rule_schema TEXT,
  rule_code TEXT,
  rate_count INTEGER,
  rate_period_s INTEGER,
  approval INTEGER NOT NULL DEFAULT 0,
  UNIQUE (connection_id, name)
);
CREATE TABLE IF NOT EXISTS rate_hits (
  tool_id INTEGER NOT NULL REFERENCES tools(id) ON DELETE CASCADE,
  at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS rate_hits_tool ON rate_hits (tool_id, at);
CREATE TABLE IF NOT EXISTS endpoints (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL UNIQUE,
  enabled INTEGER NOT NULL DEFAULT 1,
  eval_code INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS attachments (
  endpoint_id INTEGER NOT NULL REFERENCES endpoints(id) ON DELETE CASCADE,
  connection_id INTEGER NOT NULL REFERENCES connections(id) ON DELETE CASCADE,
  prefix TEXT NOT NULL,
  position INTEGER NOT NULL,
  PRIMARY KEY (endpoint_id, connection_id)
);
CREATE TABLE IF NOT EXISTS keys (
  id INTEGER PRIMARY KEY,
  endpoint_id INTEGER NOT NULL REFERENCES endpoints(id) ON DELETE CASCADE,
  label TEXT NOT NULL,
  key TEXT NOT NULL UNIQUE,
  created_at INTEGER NOT NULL,
  last_used_at INTEGER
);
CREATE TABLE IF NOT EXISTS oauth_clients (
  client_id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  redirect_uris TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
-- Access an application obtained to one endpoint through OAuth (EP-5).
CREATE TABLE IF NOT EXISTS oauth_grants (
  id INTEGER PRIMARY KEY,
  endpoint_id INTEGER NOT NULL REFERENCES endpoints(id) ON DELETE CASCADE,
  client_id TEXT NOT NULL REFERENCES oauth_clients(client_id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL,
  last_used_at INTEGER,
  UNIQUE (endpoint_id, client_id)
);
CREATE TABLE IF NOT EXISTS oauth_tokens (
  token TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('access', 'refresh')),
  grant_id INTEGER NOT NULL REFERENCES oauth_grants(id) ON DELETE CASCADE,
  expires_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS journal (
  id INTEGER PRIMARY KEY,
  at INTEGER NOT NULL,
  parent_id INTEGER REFERENCES journal(id) ON DELETE CASCADE,
  endpoint TEXT NOT NULL,
  key_label TEXT NOT NULL,
  connection TEXT,
  tool TEXT NOT NULL,
  arguments TEXT NOT NULL,
  code TEXT,
  outcome TEXT NOT NULL,
  reason TEXT,
  approval TEXT,
  duration_ms INTEGER
);
CREATE INDEX IF NOT EXISTS journal_at ON journal (at);
CREATE TABLE IF NOT EXISTS approvals (
  id INTEGER PRIMARY KEY,
  journal_id INTEGER REFERENCES journal(id) ON DELETE SET NULL,
  approve_token TEXT NOT NULL UNIQUE,
  reject_token TEXT NOT NULL UNIQUE,
  request TEXT NOT NULL,
  status TEXT NOT NULL,
  function TEXT,
  function_error TEXT,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  ended_at INTEGER
);
`, `
CREATE TABLE agents (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL UNIQUE,
  files TEXT NOT NULL,
  env TEXT NOT NULL DEFAULT '[]',
  idle_s INTEGER,
  stop_s INTEGER,
  error TEXT,
  output TEXT NOT NULL DEFAULT '',
  unread INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);
-- The endpoints whose tools an agent has (HA-15).
CREATE TABLE agent_endpoints (
  agent_id INTEGER NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  endpoint_id INTEGER NOT NULL REFERENCES endpoints(id) ON DELETE CASCADE,
  PRIMARY KEY (agent_id, endpoint_id)
);
`, `
-- Whether the approval function still has to be told that the request has ended (FN-11).
ALTER TABLE approvals ADD COLUMN untold INTEGER NOT NULL DEFAULT 0;
`, `
-- What an agent has told of its schedule (HA-19).
ALTER TABLE agents ADD COLUMN schedule TEXT NOT NULL DEFAULT '[]';
`, `
-- An address that puts a request to an agent and returns its answer (HA-21).
CREATE TABLE triggers (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  agent_id INTEGER NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  instruction TEXT NOT NULL,
  input TEXT NOT NULL,
  output TEXT NOT NULL,
  key TEXT NOT NULL,
  called_at INTEGER,
  error TEXT,
  UNIQUE (agent_id, name)
);
-- What the approval function says about a request (AP-4).
ALTER TABLE approvals ADD COLUMN message TEXT;
`, `
-- Addresses at which the hub takes emails (ML-1). An identifier is never used again, because it names a folder.
CREATE TABLE mailboxes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL UNIQUE,
  address TEXT NOT NULL UNIQUE,
  created_at INTEGER NOT NULL
);
-- What came. The identifiers grow, so that an agent knows what is new to it (ML-7).
CREATE TABLE emails (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  mailbox_id INTEGER NOT NULL REFERENCES mailboxes(id) ON DELETE CASCADE,
  at INTEGER NOT NULL,
  sender TEXT NOT NULL,
  subject TEXT NOT NULL,
  confirmed TEXT,
  attachments TEXT NOT NULL,
  folder TEXT NOT NULL DEFAULT '',
  hash TEXT NOT NULL,
  UNIQUE (mailbox_id, hash)
);
-- The mailboxes that an agent can read (ML-6).
CREATE TABLE agent_mailboxes (
  agent_id INTEGER NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  mailbox_id INTEGER NOT NULL REFERENCES mailboxes(id) ON DELETE CASCADE,
  PRIMARY KEY (agent_id, mailbox_id)
);
`, `
-- An agent that has tools for others is a connection too (HA-24).
ALTER TABLE connections ADD COLUMN agent_id INTEGER REFERENCES agents(id) ON DELETE CASCADE;
CREATE UNIQUE INDEX connections_agent ON connections (agent_id);
-- What a step of a session was and how it ended, for a caller that did not hear it (HA-28).
CREATE TABLE agent_sessions (
  id TEXT PRIMARY KEY,
  tool_id INTEGER NOT NULL REFERENCES tools(id) ON DELETE CASCADE,
  owner TEXT NOT NULL,
  n INTEGER NOT NULL,
  asked TEXT NOT NULL,
  answer TEXT,
  ended_at INTEGER
);
-- What whoever did a call for an agent did and printed.
ALTER TABLE journal ADD COLUMN work TEXT;
`, `
-- The sites a container reaches, NULL for everything (RUN-11), whether approval is asked for when it
-- wants another one, and which function is told of that (AP-13).
ALTER TABLE agents ADD COLUMN sites TEXT;
ALTER TABLE agents ADD COLUMN sites_approval INTEGER NOT NULL DEFAULT 1;
ALTER TABLE agents ADD COLUMN approval_function_id INTEGER REFERENCES functions(id);
ALTER TABLE functions ADD COLUMN sites TEXT;
ALTER TABLE functions ADD COLUMN sites_approval INTEGER NOT NULL DEFAULT 1;
ALTER TABLE functions ADD COLUMN approval_function_id INTEGER REFERENCES functions(id);
ALTER TABLE connections ADD COLUMN sites TEXT;
ALTER TABLE connections ADD COLUMN sites_approval INTEGER NOT NULL DEFAULT 1;
`, `
-- The folders in which the admin keeps the agents, and what stands where in them (HA-32). What nobody
-- has moved has no position.
CREATE TABLE folders (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  folder_id INTEGER REFERENCES folders(id),
  position INTEGER
);
ALTER TABLE agents ADD COLUMN folder_id INTEGER REFERENCES folders(id);
ALTER TABLE agents ADD COLUMN position INTEGER;
`];

// How many steps the data has seen is kept in the file itself.
const seen = (db.prepare('PRAGMA user_version').get() as { user_version: number }).user_version;
if (seen > STEPS.length) {
  console.error(`The data in ${config.dataDir} was written by a newer version of grimbox than this one. Start that version, or give this one another data folder.`);
  process.exit(1);
}
for (let step = seen; step < STEPS.length; step++) {
  tx(() => {
    db.exec(STEPS[step]);
    db.exec(`PRAGMA user_version = ${step + 1}`);
  });
}

export function all<T = any>(sql: string, ...params: any[]): T[] {
  return db.prepare(sql).all(...params) as T[];
}
export function get<T = any>(sql: string, ...params: any[]): T | undefined {
  return db.prepare(sql).get(...params) as T | undefined;
}
export function run(sql: string, ...params: any[]): { changes: number; id: number } {
  const r = db.prepare(sql).run(...params);
  return { changes: Number(r.changes), id: Number(r.lastInsertRowid) };
}
export function tx<T>(fn: () => T): T {
  db.exec('BEGIN');
  try {
    const r = fn();
    db.exec('COMMIT');
    return r;
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
}

// ---------- settings (AD-5) ----------

export type Settings = {
  approval_wait_s: number;
  idle_s: number;
  stop_s: number;
  journal_days: number;
};

export const DEFAULT_SETTINGS: Settings = {
  approval_wait_s: 15 * 60,
  idle_s: 5 * 60,
  stop_s: 10,
  journal_days: 90,
};

export function getSettings(): Settings {
  const s: any = { ...DEFAULT_SETTINGS };
  for (const row of all<{ key: string; value: string }>('SELECT key, value FROM settings')) {
    if (row.key in s) s[row.key] = JSON.parse(row.value);
  }
  return s;
}

export function saveSettings(s: Settings): void {
  tx(() => {
    for (const [k, v] of Object.entries(s)) {
      run('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value', k, JSON.stringify(v));
    }
  });
}

// ---------- typed rows ----------

export type Field = { name: string; description: string; secret: boolean; required: boolean; default?: string };
export type NameValue = { name: string; value: string };
export type FileEntry = { path: string; content: string };

export type Server = {
  id: number;
  name: string;
  kind: 'image' | 'files' | 'remote';
  image: string;
  files: FileEntry[];
  url: string;
  headers: NameValue[];
  entrypoint: string[];
  command: string[];
  env: NameValue[];
  fields: Field[];
  signin: string[];
  idle_s: number | null;
  stop_s: number | null;
  created_at: number;
};

const SERVER_JSON = ['files', 'headers', 'entrypoint', 'command', 'env', 'fields', 'signin'];

export function parseServer(row: any): Server {
  for (const k of SERVER_JSON) row[k] = JSON.parse(row[k]);
  return row;
}

export function getServer(id: number): Server | undefined {
  const row = get('SELECT * FROM servers WHERE id = ?', id);
  return row ? parseServer(row) : undefined;
}

export type OAuthState = {
  client?: any;          // client information (registered, or entered by the admin)
  tokens?: any;          // tokens obtained from the authorization server
  verifier?: string;     // PKCE code verifier of the sign-in the admin started
  state?: string;        // OAuth state of the sign-in the admin started
  discovery?: any;       // cached discovery result
  needed?: boolean;      // the remote server asked for sign-in and has not got it yet
};

// The sites a container reaches (RUN-11): these, or everything when there is no list. Whether approval
// is asked for when it wants another one, and the function that is told of it (AP-13).
export type Sites = { sites: string[] | null; sites_approval: boolean; approval_function_id: number | null };

function parseSites(row: any): void {
  row.sites = row.sites && JSON.parse(row.sites);
  row.sites_approval = !!row.sites_approval;
}

export type Connection = Sites & {
  id: number;
  name: string;
  server_id: number | null;
  agent_id: number | null;    // with neither a server nor an agent it is the hub itself (AD-9)
  vals: Record<string, string>;
  error: string | null;
  oauth: OAuthState;
  created_at: number;
};

export function parseConnection(row: any): Connection {
  row.vals = JSON.parse(row.vals);
  row.oauth = JSON.parse(row.oauth);
  parseSites(row);
  return row;
}

export function getConnection(id: number): Connection | undefined {
  const row = get('SELECT * FROM connections WHERE id = ?', id);
  return row ? parseConnection(row) : undefined;
}

export type EnvVar = { name: string; value: string; secret: boolean };

// What functions and hosted agents have in common: both are HTTP services in containers.
export type Service = Sites & {
  id: number;
  name: string;
  files: FileEntry[];
  env: EnvVar[];
  idle_s: number | null;
  stop_s: number | null;
  error: string | null;
  output: string;
  created_at: number;
};
// A function can also be a finished image, and has no files then.
export type Fn = Service & { kind: 'image' | 'files'; image: string };
// What an agent will do later: `when` in words, and `next` as a point in time (HA-19), or `mail`, the
// mailboxes whose emails it waits for, and `after`, the last one it knows of (ML-7). With neither it is paused.
export type Planned = { name: string; when: string; next?: string; mail?: string[]; after?: number };
// `unread` is how many chats of an agent hold something that nobody has seen (HA-8).
export type Agent = Service & { unread: number; schedule: Planned[] };

export function parseService<S extends Service>(row: any): S {
  row.files = JSON.parse(row.files);
  row.env = JSON.parse(row.env);
  parseSites(row);
  return row;
}

export function getFunction(id: number): Fn | undefined {
  const row = get('SELECT * FROM functions WHERE id = ?', id);
  return row ? parseService<Fn>(row) : undefined;
}

export function parseAgent(row: any): Agent {
  row.schedule = JSON.parse(row.schedule);
  return parseService<Agent>(row);
}

export function getAgent(id: number): Agent | undefined {
  const row = get('SELECT * FROM agents WHERE id = ?', id);
  return row ? parseAgent(row) : undefined;
}

export type ToolDef = {
  name: string;
  title?: string;
  description?: string;
  inputSchema: any;
  outputSchema?: any;
  annotations?: any;
  // What else a hosted agent declares of its tool (HA-25). Callers are not told.
  agent?: { run?: string; state: 'none' | 'read' | 'write'; approval: boolean; session: boolean };
};

export type Tool = {
  id: number;
  connection_id: number;
  name: string;
  definition: ToolDef;
  pending: ToolDef | null;
  confirmed: boolean;
  enabled: boolean;
  missing: boolean;
  rule_schema: any | null;
  rule_code: string | null;
  rate_count: number | null;
  rate_period_s: number | null;
  approval: boolean;
};

export function parseTool(row: any): Tool {
  return {
    ...row,
    definition: JSON.parse(row.definition),
    pending: row.pending ? JSON.parse(row.pending) : null,
    confirmed: !!row.confirmed,
    enabled: !!row.enabled,
    missing: !!row.missing,
    approval: !!row.approval,
    rule_schema: row.rule_schema ? JSON.parse(row.rule_schema) : null,
  };
}

// Check 1 of R-1: enabled, confirmed, the confirmed definition is current, and still reported.
export function isAvailable(t: Tool): boolean {
  return t.enabled && t.confirmed && !t.pending && !t.missing;
}
