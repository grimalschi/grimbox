// Operations on endpoints, their keys and the access obtained through OAuth (section 9).
import crypto from 'node:crypto';
import { config } from '../config.ts';
import { all, get, run, getConnection, isAvailable } from '../db.ts';
import { toolsOf, needsApproval } from '../tools.ts';
import { allEndpointTools, endpointTools, nameOwners } from '../endpoint.ts';
import { operation, invalid, missing, conflict, checkName, MASK, id, text, flag } from './registry.ts';

type EndpointRow = { id: number; name: string; enabled: number; eval_code: number; created_at: number };

function existing(endpointId: number): EndpointRow {
  const e = get<EndpointRow>('SELECT * FROM endpoints WHERE id = ?', endpointId);
  if (!e) throw missing('There is no such endpoint.');
  return e;
}

function checkPrefix(prefix: string): string {
  if (!/^[A-Za-z0-9_-]{0,128}$/.test(prefix)) throw invalid('A prefix may have letters, digits, _ and - (up to 128); it may be empty.');
  return prefix;
}

// EP-3: every name the endpoint would offer with the given change; refuses when two tools would share one.
function checkNames(endpointId: number, change: { connectionId: number; prefix: string }, evalOn: boolean): void {
  const rows = all<{ connection_id: number; prefix: string }>('SELECT connection_id, prefix FROM attachments WHERE endpoint_id = ?', endpointId);
  const prefixes = new Map(rows.map((r) => [r.connection_id, r.prefix]));
  prefixes.set(change.connectionId, change.prefix);
  const owner = new Map<string, string>();
  if (evalOn) owner.set('eval_code', 'the eval_code tool');
  for (const [connectionId, prefix] of prefixes) {
    const conn = getConnection(connectionId)!;
    for (const t of toolsOf(connectionId)) {
      const name = prefix + t.name;
      if (owner.has(name)) throw conflict(`Two tools would be named ${name}: one of ${conn.name} and one of ${owner.get(name)}. Choose another prefix.`);
      owner.set(name, conn.name);
    }
  }
}

function summary(e: EndpointRow): Record<string, unknown> {
  const count = (table: string) => get<{ n: number }>(`SELECT COUNT(*) AS n FROM ${table} WHERE endpoint_id = ?`, e.id)!.n;
  return {
    id: e.id,
    name: e.name,
    enabled: !!e.enabled,
    eval_code: !!e.eval_code,
    url: `${config.publicUrl}/mcp/${e.name}`,
    connections: count('attachments'),
    tools: endpointTools(e.id).length,
    keys: count('keys'),
    oauth_access: count('oauth_grants'),
    agents: count('agent_endpoints'),
  };
}

operation({
  name: 'endpoint_list',
  description: 'Lists the endpoints: MCP servers the hub publishes at /mcp/<name>, each offering the tools of the connections attached to it.',
  input: {},
  run: () => all<EndpointRow>('SELECT * FROM endpoints ORDER BY name').map(summary),
});

operation({
  name: 'endpoint_get',
  description: 'Returns one endpoint: its address, the attached connections with their prefixes and rules, its keys (masked), the access obtained through OAuth, the hosted agents that have its tools, and the tools agents see.',
  input: { id },
  required: ['id'],
  run: (b) => {
    const e = existing(b.id);
    const attachments = all<{ connection_id: number; prefix: string; name: string; server_name: string | null; server_kind: string | null }>(
      `SELECT a.connection_id, a.prefix, c.name, COALESCE(s.name, g.name) AS server_name, CASE WHEN g.id IS NULL THEN s.kind ELSE 'agent' END AS server_kind
       FROM attachments a JOIN connections c ON c.id = a.connection_id LEFT JOIN servers s ON s.id = c.server_id LEFT JOIN agents g ON g.id = c.agent_id
       WHERE a.endpoint_id = ? ORDER BY a.position`, e.id).map((a) => {
      const tools = toolsOf(a.connection_id);
      const available = tools.filter(isAvailable);
      return {
        ...a,
        tools_total: tools.filter((t) => !t.missing).length,
        tools_available: available.length,
        rules: available.filter((t) => needsApproval(t) || t.rule_schema || t.rule_code || t.rate_count).map((t) => ({
          tool: a.prefix + t.name, approval: needsApproval(t), schema: !!t.rule_schema, code: !!t.rule_code, rate_count: t.rate_count, rate_period_s: t.rate_period_s,
        })),
      };
    });
    // EP-3: a name two tools share stays with the one the hub learnt of first; the page shows the clash.
    const tools = allEndpointTools(e.id);
    const owners = nameOwners(tools);
    const clashes = tools.filter((x) => !x.tool.missing && owners.get(x.name) !== x)
      .map((x) => ({ name: x.name, kept: owners.get(x.name)!.connection, hidden: x.connection }));
    return {
      ...summary(e),
      attachments,
      clashes,
      keys: all('SELECT id, label, created_at, last_used_at FROM keys WHERE endpoint_id = ? ORDER BY id', e.id).map((k) => ({ ...k, key: MASK })),
      oauth_access: all(
        `SELECT g.id, c.name AS application, g.created_at, g.last_used_at FROM oauth_grants g
         JOIN oauth_clients c ON c.client_id = g.client_id WHERE g.endpoint_id = ? ORDER BY g.id`, e.id),
      agents: all('SELECT a.id, a.name FROM agent_endpoints x JOIN agents a ON a.id = x.agent_id WHERE x.endpoint_id = ? ORDER BY a.name COLLATE NOCASE', e.id),
      offered: endpointTools(e.id).map((x) => ({ name: x.name, connection: x.connection, description: x.tool.definition.description ?? '' })),
    };
  },
});

operation({
  name: 'endpoint_create',
  description: 'Creates an endpoint. Its name becomes part of its address, /mcp/<name>.',
  input: { name: text('Lowercase letters, digits, _ and -') },
  required: ['name'],
  run: (b) => {
    const name = checkName(b.name.trim(), 'an endpoint');
    if (get('SELECT 1 FROM endpoints WHERE name = ?', name)) throw conflict('Another endpoint has this name.');
    return { id: run('INSERT INTO endpoints (name, created_at) VALUES (?, ?)', name, Date.now()).id };
  },
});

operation({
  name: 'endpoint_update',
  description: 'Renames an endpoint (which changes its address), turns it on or off, or turns its eval_code tool on or off.',
  input: { id, name: text('The new name'), enabled: flag('Off: agents are told that the endpoint is turned off'), eval_code: flag('Offer the eval_code tool in addition to the ordinary tools') },
  required: ['id'],
  run: (b) => {
    const e = existing(b.id);
    const name = b.name === undefined ? e.name : checkName(b.name.trim(), 'an endpoint');
    if (get('SELECT 1 FROM endpoints WHERE name = ? AND id != ?', name, e.id)) throw conflict('Another endpoint has this name.');
    const enabled = b.enabled ?? !!e.enabled;
    const evalOn = b.eval_code ?? !!e.eval_code;
    if (evalOn && !e.eval_code) {
      const clash = allEndpointTools(e.id).find((x) => x.name === 'eval_code');
      if (clash) throw conflict(`A tool of ${clash.connection} already has the name eval_code. Change its prefix first.`);
    }
    run('UPDATE endpoints SET name = ?, enabled = ?, eval_code = ? WHERE id = ?', name, enabled ? 1 : 0, evalOn ? 1 : 0, e.id);
  },
});

operation({
  name: 'endpoint_remove',
  description: 'Removes an endpoint with its keys and the access obtained through OAuth. The connections stay.',
  input: { id },
  required: ['id'],
  run: (b) => { run('DELETE FROM endpoints WHERE id = ?', existing(b.id).id); },
});

const attachment = { endpoint_id: id, connection_id: id };

operation({
  name: 'endpoint_attach',
  description: 'Attaches a connection to an endpoint: the endpoint then offers its enabled tools, named by the prefix followed by the name the server gave them.',
  input: { ...attachment, prefix: text('Without it: the name of the connection followed by _. It may be empty.') },
  required: ['endpoint_id', 'connection_id'],
  run: (b) => {
    const e = existing(b.endpoint_id);
    const c = getConnection(b.connection_id);
    if (!c) throw invalid('Choose a connection.');
    if (get('SELECT 1 FROM attachments WHERE endpoint_id = ? AND connection_id = ?', e.id, c.id)) throw conflict('The connection is already attached.');
    const prefix = checkPrefix(b.prefix ?? `${c.name}_`);
    checkNames(e.id, { connectionId: c.id, prefix }, !!e.eval_code);
    const position = get<{ n: number }>('SELECT COALESCE(MAX(position), 0) + 1 AS n FROM attachments WHERE endpoint_id = ?', e.id)!.n;
    run('INSERT INTO attachments (endpoint_id, connection_id, prefix, position) VALUES (?, ?, ?, ?)', e.id, c.id, prefix, position);
  },
});

operation({
  name: 'endpoint_prefix_set',
  description: 'Changes the prefix under which an endpoint names the tools of an attached connection.',
  input: { ...attachment, prefix: text('The new prefix; it may be empty') },
  required: ['endpoint_id', 'connection_id', 'prefix'],
  run: (b) => {
    const e = existing(b.endpoint_id);
    if (!get('SELECT 1 FROM attachments WHERE endpoint_id = ? AND connection_id = ?', e.id, b.connection_id)) throw missing('The connection is not attached.');
    const prefix = checkPrefix(b.prefix);
    checkNames(e.id, { connectionId: b.connection_id, prefix }, !!e.eval_code);
    run('UPDATE attachments SET prefix = ? WHERE endpoint_id = ? AND connection_id = ?', prefix, e.id, b.connection_id);
  },
});

operation({
  name: 'endpoint_detach',
  description: 'Detaches a connection from an endpoint.',
  input: attachment,
  required: ['endpoint_id', 'connection_id'],
  run: (b) => { run('DELETE FROM attachments WHERE endpoint_id = ? AND connection_id = ?', existing(b.endpoint_id).id, b.connection_id); },
});

operation({
  name: 'key_issue',
  description: 'Issues a key for an endpoint and returns it. An agent sends it as "Authorization: Bearer <key>".',
  input: { endpoint_id: id, label: text('Who the key is for, for example the name of the agent') },
  required: ['endpoint_id', 'label'],
  run: (b) => {
    const e = existing(b.endpoint_id);
    const label = b.label.trim();
    if (!label) throw invalid('Give the key a label, for example the name of the agent that will use it.');
    const key = `gbk_${crypto.randomBytes(24).toString('base64url')}`;
    return { id: run('INSERT INTO keys (endpoint_id, label, key, created_at) VALUES (?, ?, ?, ?)', e.id, label, key, Date.now()).id, key };
  },
});

operation({
  name: 'key_revoke',
  description: 'Revokes a key: it is deleted and refused from then on. The journal keeps its label.',
  input: { id },
  required: ['id'],
  run: (b) => { run('DELETE FROM keys WHERE id = ?', b.id); },
});

operation({
  name: 'oauth_access_revoke',
  description: 'Revokes the access an application obtained to an endpoint through OAuth. The application is refused at once.',
  input: { id },
  required: ['id'],
  run: (b) => { run('DELETE FROM oauth_grants WHERE id = ?', b.id); },
});
