// Stored state: one SQLite file in the hub's data folder.
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import { config } from './config.ts';
import { STEPS } from './layout.ts';

fs.mkdirSync(config.dataDir, { recursive: true });
export const db = new DatabaseSync(path.join(config.dataDir, 'grimbox.db'));
db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');

// How many steps the data has seen is kept in the file itself.
const seen = (db.prepare('PRAGMA user_version').get() as { user_version: number }).user_version;
if (seen > STEPS.length) {
  console.error(`The data in ${config.dataDir} was written by a newer version of grimbox than this one. Start that version, or give this one another data folder.`);
  process.exit(1);
}
// With this copy the version that wrote the data starts again, if this one is not wanted after all (DEP-7).
if (seen > 0 && seen < STEPS.length) {
  const copy = path.join(config.dataDir, `grimbox-${seen}.db`);
  fs.rmSync(copy, { force: true });
  db.prepare('VACUUM INTO ?').run(copy);
}
// A step may make a table anew. What belongs to the rows of the old one must not go with it.
db.exec('PRAGMA foreign_keys = OFF');
for (let step = seen; step < STEPS.length; step++) {
  tx(() => {
    db.exec(STEPS[step]);
    db.exec(`PRAGMA user_version = ${step + 1}`);
  });
}
db.exec('PRAGMA foreign_keys = ON');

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

// How long an approval request waits, how often a tool is called and a webhook in an hour when nothing else is said, and how
// many days the journal and emails are kept.
export type Settings = { approval_wait_s: number; calls_per_hour: number; journal_days: number };
const DEFAULT_SETTINGS: Settings = { approval_wait_s: 15 * 60, calls_per_hour: 30, journal_days: 90 };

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

// The time zone of the browser used last (TK-2). It lies beside the settings and is not one of them.
const ZONE = 'zone';
export const zoneOf = () => get<{ value: string }>('SELECT value FROM settings WHERE key = ?', ZONE)?.value ?? 'UTC';

export function useZone(zone: string): void {
  if (zone === zoneOf() || !isZone(zone)) return;
  run('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value', ZONE, zone);
}
export function isZone(zone: string): boolean {
  try { return !!new Intl.DateTimeFormat('en', { timeZone: zone }); } catch { return false; }
}

// ---------- typed rows ----------

export type FileEntry = { path: string; content: string };
export type EnvVar = { name: string; value: string; secret: boolean };

export type Box = {
  id: number;
  name: string;
  container: 'standard' | 'browser' | 'own';
  // Those from which an own container is built.
  files: FileEntry[];
  env: EnvVar[];
  // The sites that it reaches (ST-1): these, or everything when there is no list; and whether the admin is asked when
  // it wants another one.
  sites: string[] | null;
  sites_approval: boolean;
  // How long it stays awake when nothing goes on in it.
  idle_s: number;
  error: string | null;
  // The number of what it offers others at the moment (OF-5), and since when.
  published: number | null;
  published_at: number | null;
  // What is chosen for its chats, and what Claude Code named last to be chosen from (CH-10).
  model: string;
  effort: string;
  choices: { models?: object[]; commands?: object[] };
};

export const parseBox = (row: any): Box => ({ ...row, files: JSON.parse(row.files), env: JSON.parse(row.env), sites: row.sites && JSON.parse(row.sites), sites_approval: !!row.sites_approval, choices: JSON.parse(row.choices) });

export function getBox(id: number): Box | undefined {
  const row = get('SELECT * FROM boxes WHERE id = ?', id);
  return row && parseBox(row);
}

export type OAuthState = {
  client?: any;          // client information (registered, or entered by the admin)
  tokens?: any;          // tokens obtained from the authorization server
  verifier?: string;     // PKCE code verifier of the sign-in the admin started
  state?: string;        // OAuth state of the sign-in the admin started
  discovery?: any;       // cached discovery result
  needed?: boolean;      // the remote server asked for sign-in and has not got it yet
};

// A tool as its server describes it.
export type ToolDef = {
  name: string;
  title?: string;
  description?: string;
  inputSchema: any;
  outputSchema?: any;
  annotations?: any;
};

export type Connection = {
  id: number;
  // The box that uses it, which has no other connection of this name.
  box_id: number;
  name: string;
  // The slot that is used; without one it is the hub itself (AD-9), of which these operations are shown.
  slot_id: number | null;
  operations: { name: string; approval: boolean }[];
  // Where a remote server was when the admin connected it. What is entered and signed in to is for no other (CN-3).
  address: string;
  vals: Record<string, string>;
  oauth: OAuthState;
  // The tools of which its server has told last.
  tools: ToolDef[];
  error: string | null;
};

export const parseConnection = (row: any): Connection => ({ ...row, operations: JSON.parse(row.operations), vals: JSON.parse(row.vals), oauth: JSON.parse(row.oauth), tools: JSON.parse(row.tools) });

export function getConnection(id: number): Connection | undefined {
  const row = get('SELECT * FROM connections WHERE id = ?', id);
  return row && parseConnection(row);
}
