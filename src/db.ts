// Stored state: one SQLite file in the hub's data folder.
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import { config } from './config.ts';

fs.mkdirSync(config.dataDir, { recursive: true });
export const db = new DatabaseSync(path.join(config.dataDir, 'grimbox.db'));
db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');

db.exec(`
CREATE TABLE IF NOT EXISTS admin (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  password_hash TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS sessions (
  token TEXT PRIMARY KEY,
  created_at INTEGER NOT NULL
);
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
CREATE TABLE IF NOT EXISTS connections (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL UNIQUE,
  server_id INTEGER NOT NULL REFERENCES servers(id),
  vals TEXT NOT NULL DEFAULT '{}',
  error TEXT,
  oauth TEXT NOT NULL DEFAULT '{}',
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
CREATE TABLE IF NOT EXISTS oauth_tokens (
  token TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('access', 'refresh')),
  endpoint_id INTEGER NOT NULL REFERENCES endpoints(id) ON DELETE CASCADE,
  client_id TEXT NOT NULL,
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
  code_error TEXT,
  created_at INTEGER NOT NULL,
  ended_at INTEGER
);
`);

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
  approval_code: string;
  approval_wait_s: number;
  idle_s: number;
  stop_s: number;
  journal_days: number;
};

export const DEFAULT_SETTINGS: Settings = {
  approval_code: '',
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
  verifier?: string;     // PKCE code verifier of the sign-in in progress
  state?: string;        // OAuth state of the sign-in in progress
  discovery?: any;       // cached discovery result
  authorization_url?: string; // set when the remote server asks for sign-in
};

export type Connection = {
  id: number;
  name: string;
  server_id: number;
  vals: Record<string, string>;
  error: string | null;
  oauth: OAuthState;
  created_at: number;
};

export function parseConnection(row: any): Connection {
  row.vals = JSON.parse(row.vals);
  row.oauth = JSON.parse(row.oauth);
  return row;
}

export function getConnection(id: number): Connection | undefined {
  const row = get('SELECT * FROM connections WHERE id = ?', id);
  return row ? parseConnection(row) : undefined;
}

export type ToolDef = {
  name: string;
  title?: string;
  description?: string;
  inputSchema: any;
  outputSchema?: any;
  annotations?: any;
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
