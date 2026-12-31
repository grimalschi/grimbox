// The layout of the stored state, as steps in the order they were made. A hub that starts on
// older data runs the steps that data has not seen (DEP-7). A step that was released is never
// changed afterwards: what the layout needs next is added as a new step. The first step says
// IF NOT EXISTS because data written before the steps were counted already has its tables.
export const STEPS: string[] = [`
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
`, `
-- Agents, servers and functions become boxes, which are connected to each other's slots (DEP-8). What it takes more
-- than this to bring over keeps its table under an old name for convert.ts, which removes it.
DROP TABLE oauth_tokens;
DROP TABLE oauth_grants;
DROP TABLE oauth_clients;
DROP TABLE keys;
DROP TABLE approvals;
DROP TABLE agent_sessions;
DROP TABLE rate_hits;
DELETE FROM settings WHERE key IN ('idle_s', 'stop_s');
ALTER TABLE connections RENAME TO old_connections;
ALTER TABLE tools RENAME TO old_tools;
ALTER TABLE servers RENAME TO old_servers;
ALTER TABLE functions RENAME TO old_functions;
ALTER TABLE endpoints RENAME TO old_endpoints;
ALTER TABLE attachments RENAME TO old_attachments;
ALTER TABLE agent_endpoints RENAME TO old_agent_endpoints;
ALTER TABLE triggers RENAME TO old_triggers;
ALTER TABLE agents RENAME TO old_agents;
ALTER TABLE mailboxes RENAME TO old_mailboxes;
ALTER TABLE emails RENAME TO old_emails;
-- 'files' are those from which an own container is built (BX-4). 'published' is the number of what the box offers now,
-- 'model' and 'effort' are chosen for its chats, and 'choices' are those that Claude Code has named last.
CREATE TABLE boxes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL UNIQUE,
  container TEXT NOT NULL DEFAULT 'standard' CHECK (container IN ('standard', 'browser', 'own')),
  files TEXT NOT NULL DEFAULT '[]',
  env TEXT NOT NULL DEFAULT '[]',
  sites TEXT,
  sites_approval INTEGER NOT NULL DEFAULT 1,
  idle_s INTEGER NOT NULL DEFAULT 300,
  error TEXT,
  published INTEGER,
  published_at INTEGER,
  model TEXT NOT NULL DEFAULT '',
  effort TEXT NOT NULL DEFAULT '',
  choices TEXT NOT NULL DEFAULT '{}',
  folder_id INTEGER REFERENCES folders(id),
  position INTEGER
);
INSERT INTO boxes (id, name, files, env, sites, sites_approval, idle_s, folder_id, position)
  SELECT id, name, files, env, sites, sites_approval, COALESCE(idle_s, 300), folder_id, position FROM old_agents;
-- The addresses at which a box gets emails (ML-1), and what came to them, each email a folder.
CREATE TABLE mailboxes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  box_id INTEGER NOT NULL REFERENCES boxes(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  address TEXT NOT NULL UNIQUE,
  UNIQUE (box_id, name)
);
CREATE TABLE emails (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  mailbox_id INTEGER NOT NULL REFERENCES mailboxes(id) ON DELETE CASCADE,
  at INTEGER NOT NULL,
  folder TEXT NOT NULL DEFAULT '',
  hash TEXT NOT NULL,
  UNIQUE (mailbox_id, hash)
);
INSERT INTO mailboxes SELECT m.id, MIN(a.agent_id), m.name, m.address FROM old_mailboxes m JOIN agent_mailboxes a ON a.mailbox_id = m.id GROUP BY m.id;
INSERT INTO emails SELECT id, mailbox_id, at, folder, hash FROM old_emails WHERE mailbox_id IN (SELECT id FROM mailboxes);
ALTER TABLE agent_mailboxes RENAME TO old_agent_mailboxes;
DROP TABLE old_emails;
-- What a box says in its file (OF-1), an entry of one of its sections each, as it is written there. One that is
-- not in the file any more says NULL. What the hub keeps with it is in 'state'.
CREATE TABLE entries (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  box_id INTEGER NOT NULL REFERENCES boxes(id) ON DELETE CASCADE,
  section TEXT NOT NULL CHECK (section IN ('slots', 'webhooks', 'tasks')),
  name TEXT NOT NULL,
  says TEXT,
  state TEXT NOT NULL DEFAULT '{}',
  UNIQUE (box_id, section, name)
);
-- A box that uses a slot of another (CN-1), with the values that the admin has entered and the tools of which the
-- server has told last. 'address' is where a remote server was when they were entered: they are for no other. Without a
-- slot it is the hub itself that is used, and 'operations' are those it may use (AD-9).
CREATE TABLE connections (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  box_id INTEGER NOT NULL REFERENCES boxes(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  slot_id INTEGER REFERENCES entries(id) ON DELETE CASCADE,
  address TEXT NOT NULL DEFAULT '',
  vals TEXT NOT NULL DEFAULT '{}',
  oauth TEXT NOT NULL DEFAULT '{}',
  tools TEXT NOT NULL DEFAULT '[]',
  operations TEXT NOT NULL DEFAULT '[]',
  error TEXT,
  UNIQUE (box_id, name)
);
-- Everything that was done for somebody (J-1). 'caller' is who came, and 'called' the box or its slot; their numbers
-- are there if they are boxes. 'approval' is how a request for approval ended.
DROP INDEX journal_at;
ALTER TABLE journal RENAME TO old_journal;
CREATE TABLE journal (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at INTEGER NOT NULL,
  parent_id INTEGER REFERENCES journal(id) ON DELETE CASCADE,
  caller TEXT NOT NULL,
  caller_id INTEGER,
  called TEXT NOT NULL,
  called_id INTEGER,
  connection_id INTEGER,
  tool TEXT NOT NULL,
  arguments TEXT NOT NULL,
  approval TEXT,
  outcome TEXT NOT NULL,
  reason TEXT,
  work TEXT,
  duration_ms INTEGER
);
INSERT INTO journal (id, at, parent_id, caller, called, tool, arguments, approval, outcome, reason, work, duration_ms)
  SELECT id, at, parent_id, key_label, COALESCE(connection, endpoint), tool, arguments, approval, outcome, reason, work, duration_ms FROM old_journal;
DROP TABLE old_journal;
CREATE INDEX journal_at ON journal (at);
CREATE INDEX journal_parent ON journal (parent_id);
CREATE INDEX journal_use ON journal (connection_id, tool, at);
-- The chats of the boxes (CH-3). What was said is kept by Claude Code, and the rest here. In 'said_at' is when
-- people said something last; there is none where only the hub has spoken, in a chat for a task. A fork is no
-- more than where it goes on from, until something is said in it.
CREATE TABLE chats (
  id TEXT PRIMARY KEY,
  box_id INTEGER NOT NULL REFERENCES boxes(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  said_at INTEGER,
  unseen INTEGER NOT NULL DEFAULT 0,
  task TEXT,
  fork_of TEXT,
  fork_at TEXT
);
CREATE INDEX chats_box ON chats (box_id);
`, `
-- What the admin has allowed for a tool of a connection when its box asked: another limit (AP-9), or calls of one form
-- without approval (AP-10).
CREATE TABLE allowances (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  connection_id INTEGER NOT NULL REFERENCES connections(id) ON DELETE CASCADE,
  tool TEXT NOT NULL,
  says TEXT NOT NULL
);
CREATE INDEX allowances_connection ON allowances (connection_id);
-- When a call went through: from then on it counts for a limit (SL-6).
ALTER TABLE journal ADD COLUMN went INTEGER;
DROP INDEX journal_use;
CREATE INDEX journal_use ON journal (connection_id, tool, went, called_id) WHERE went IS NOT NULL;
`, `
-- What is not on the list of a box is always refused, and Claude always may ask for it (ST-3, ST-4).
ALTER TABLE boxes DROP COLUMN sites_approval;
`, `
-- A box has pages too (PG-1).
CREATE TABLE new_entries (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  box_id INTEGER NOT NULL REFERENCES boxes(id) ON DELETE CASCADE,
  section TEXT NOT NULL CHECK (section IN ('slots', 'webhooks', 'pages', 'tasks')),
  name TEXT NOT NULL,
  says TEXT,
  state TEXT NOT NULL DEFAULT '{}',
  UNIQUE (box_id, section, name)
);
INSERT INTO new_entries SELECT id, box_id, section, name, says, state FROM entries;
DROP TABLE entries;
ALTER TABLE new_entries RENAME TO entries;
`, `
-- The chat of a task that was done once stands among the others for good (TK-3).
UPDATE chats SET task = NULL WHERE EXISTS (
  SELECT 1 FROM entries e WHERE e.box_id = chats.box_id AND e.section = 'tasks' AND e.name = chats.task AND json_extract(e.state, '$.done') IS NOT NULL
);
`, `
-- Which slots give advice about the calls of a slot that wait for approval (AP-12).
CREATE TABLE advisers (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  slot_id INTEGER NOT NULL REFERENCES entries(id) ON DELETE CASCADE,
  adviser_id INTEGER NOT NULL REFERENCES entries(id) ON DELETE CASCADE,
  UNIQUE (slot_id, adviser_id)
);
CREATE INDEX advisers_adviser ON advisers (adviser_id);
-- What an adviser has said, as JSON, in an entry below the one of the call; '{}' as long as it has said nothing.
ALTER TABLE journal ADD COLUMN advice TEXT;
CREATE INDEX journal_advice ON journal (called_id) WHERE advice IS NOT NULL;
`, `
-- The same for the calls of one connection, besides those of its slot (AP-12).
CREATE TABLE connection_advisers (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  connection_id INTEGER NOT NULL REFERENCES connections(id) ON DELETE CASCADE,
  adviser_id INTEGER NOT NULL REFERENCES entries(id) ON DELETE CASCADE,
  UNIQUE (connection_id, adviser_id)
);
CREATE INDEX connection_advisers_adviser ON connection_advisers (adviser_id);
`];
