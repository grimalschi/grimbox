// Operations on connections and on their tools (sections 6, 7, 8 and 14).
import { auth as oauthFlow } from '@modelcontextprotocol/sdk/client/auth.js';
import { all, get, run, tx, getAgent, getServer, getConnection, isAvailable, type Connection, type Server, type Sites, type Tool } from '../db.ts';
import { agentRunners } from '../agents.ts';
import { refreshAgentTools } from '../agent-tools.ts';
import { runners, connectionData, fieldValues, substitute } from '../runtime.ts';
import { dataFolder } from '../containers.ts';
import { toolsOf, toReview, needsApproval, confirmTools, enableTools, reviewMark } from '../tools.ts';
import { oauthProvider, setManualClient, redirectUrl } from '../oauth-client.ts';
import { validatorOf } from '../schema.ts';
import { listChanged } from '../sites.ts';
import { serverSource } from './servers.ts';
import { sitesInput, sitesOf } from './sites.ts';
import { operation, invalid, missing, conflict, MASK, id, text, list } from './registry.ts';

const values = { type: 'object', additionalProperties: { type: 'string' }, description: 'Values of the fields the server declares, by field name' };

// EP-1: the name begins the names of the connection's tools by default (EP-3), so it has only what
// agents accept in the name of a tool.
function checkConnectionName(name: string): string {
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(name)) throw invalid('The name of a connection may have letters, digits, _ and - (up to 64).');
  return name;
}

export function existingConnection(connectionId: number): Connection {
  const c = getConnection(connectionId);
  if (!c) throw missing('There is no such connection.');
  return c;
}

// Operations that need a server behind the connection refuse the hub's own connection (AD-9) and
// those of hosted agents (HA-24).
function withServer(c: Connection): Server {
  if (c.agent_id !== null) throw conflict(`The connection ${c.name} is a hosted agent: what belongs to a server is with the agent.`);
  if (c.server_id === null) throw conflict(`The connection ${c.name} is the hub itself: it has no server, no values and no data.`);
  return getServer(c.server_id)!;
}

const hasRules = (t: Tool) => !!(t.rule_schema || t.rule_code || t.rate_count || needsApproval(t));

function summary(c: Connection): Record<string, unknown> {
  const server = c.server_id === null ? null : getServer(c.server_id)!;
  const agent = c.agent_id === null ? null : getAgent(c.agent_id)!;
  const tools = toolsOf(c.id);
  return {
    id: c.id,
    name: c.name,
    // The hub's own connection has neither a server nor an agent: its tools are the operations.
    server: server && { id: server.id, name: server.name, kind: server.kind, source: serverSource(server), signin: server.signin.length > 0 },
    agent: agent && { id: agent.id, name: agent.name },
    state: server ? runners.state(c.id) : agent ? agentRunners.state(agent.id) : 'running',
    error: c.error,
    signin_needed: !!c.oauth.needed,
    approval_function_id: c.approval_function_id,
    tools_total: tools.filter((t) => !t.missing).length,
    tools_available: tools.filter(isAvailable).length,
    tools_to_review: tools.filter(toReview).length,
    rules: tools.filter(hasRules).length,
    endpoints: all('SELECT e.id, e.name FROM attachments a JOIN endpoints e ON e.id = a.endpoint_id WHERE a.connection_id = ? ORDER BY e.name', c.id),
  };
}

function detail(c: Connection): Record<string, unknown> {
  const server = c.server_id === null ? null : getServer(c.server_id)!;
  // The tools of an agent are what its files say now (HA-24).
  if (c.agent_id !== null) refreshAgentTools(c.agent_id);
  const secret = new Set((server?.fields ?? []).filter((f) => f.secret).map((f) => f.name));
  return {
    ...summary(c),
    // AD-11: a mask in place of each secret value.
    values: Object.fromEntries(Object.entries(c.vals).map(([k, v]) => [k, secret.has(k) ? MASK : v])),
    fields: server?.fields ?? [],
    tools: toolsOf(c.id).map((t) => ({ ...t, available: isAvailable(t) })),
    // What tool_confirm has to be given back: it says which definitions were looked at (TL-7).
    review: reviewMark(c.id),
    oauth: server?.kind === 'remote' ? {
      needed: !!c.oauth.needed,
      signed_in: !!c.oauth.tokens,
      client_id: c.oauth.client?.manual ? c.oauth.client.client_id : '',
      client_secret: c.oauth.client?.manual && c.oauth.client.client_secret ? MASK : '',
      registered: !!c.oauth.client && !c.oauth.client.manual,
      redirect_url: redirectUrl(),
    } : null,
    // Only a server in a container can be kept to a list of sites, and has a folder.
    ...(server && server.kind !== 'remote'
      ? { sites: c.sites, sites_approval: c.sites_approval, data_folder: dataFolder(connectionData(c.id)) }
      : { data_folder: null }),
  };
}

// The values of the fields the server declares. Given values replace stored ones; an empty text
// removes a value; the mask means "as it is", so that what `connection_get` returned can be sent back.
function mergeValues(server: Server, stored: Record<string, string>, given: Record<string, string> | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  for (const f of server.fields) {
    const g = given?.[f.name];
    const v = g === undefined || (f.secret && g === MASK) ? stored[f.name] : g;
    if (v !== undefined && v !== '') out[f.name] = v;
  }
  return out;
}

const maskValues = (serverId: number | undefined, given: Record<string, string> | undefined) => {
  const secret = new Set((serverId === undefined ? undefined : getServer(serverId))?.fields.filter((f) => f.secret).map((f) => f.name));
  return given && Object.fromEntries(Object.entries(given).map(([k, v]) => [k, secret.has(k) ? MASK : v]));
};

// CON-13: what is to hold about the sites of a connection to this server.
function checkedSites(given: Partial<Sites>, server?: Server): Sites {
  if (given.sites && server?.kind === 'remote') throw invalid('A remote server is reached by the hub itself, so there is no container to keep to a list of sites.');
  return sitesOf(given);
}

// CON-3: a server that cannot start leaves its reason with the connection, where the admin sees it.
const tryStart = (connectionId: number) => runners.of(connectionId).start().catch(() => {});

operation({
  name: 'connection_list',
  description: 'Lists the connections: each is a server plus the values, data, enabled tools and rules of one use of it, or a hosted agent that has tools for others. The connection grimbox is the hub itself.',
  input: {},
  run: () => all<{ id: number }>('SELECT id FROM connections ORDER BY name COLLATE NOCASE').map((r) => summary(getConnection(r.id)!)),
});

operation({
  name: 'connection_get',
  description: 'Returns one connection with its values (secrets masked), its tools with their definitions and rules, and its state.',
  input: { id },
  required: ['id'],
  run: (b) => detail(existingConnection(b.id)),
});

operation({
  name: 'connection_create',
  description: 'Creates a connection to a server with the given values. The hub starts or reaches the server and reads its tools; the tools arrive turned off, to be confirmed and enabled. If the server cannot start, the connection is kept with the reason.',
  input: { name: text('Letters, digits, _ and -; the default prefix of its tools on an endpoint'), server_id: id, values, ...sitesInput },
  required: ['name', 'server_id'],
  redact: (b) => ({ ...b, values: maskValues(b.server_id, b.values) }),
  run: async (b) => {
    const name = checkConnectionName(b.name.trim());
    if (get('SELECT 1 FROM connections WHERE name = ?', name)) throw conflict('Another connection has this name.');
    const server = getServer(b.server_id);
    if (!server) throw invalid('Choose a server.');
    const { sites, sites_approval } = checkedSites(b, server);
    const created = run('INSERT INTO connections (name, server_id, vals, sites, sites_approval, created_at) VALUES (?, ?, ?, ?, ?, ?)',
      name, server.id, JSON.stringify(mergeValues(server, {}, b.values)), sites && JSON.stringify(sites), Number(sites_approval), Date.now()).id;
    await tryStart(created);
    return { id: created, error: getConnection(created)!.error };
  },
});

operation({
  name: 'connection_duplicate',
  description: 'Creates a connection like another one: to the same server, with the same values, list of sites, approval function, enabled tools and rules. It has a data folder of its own, which is empty, so somebody has to sign in to the service again where that is needed. It is in no endpoint, and its server is not started.',
  input: { id, name: text('The name of the new connection: letters, digits, _ and -') },
  required: ['id', 'name'],
  run: (b) => {
    const c = existingConnection(b.id);
    withServer(c);
    const name = checkConnectionName(b.name.trim());
    if (get('SELECT 1 FROM connections WHERE name = ?', name)) throw conflict('Another connection has this name.');
    // Whoever signed in did so for the other one. What the hub is registered as there stays right.
    const oauth = { client: c.oauth.client?.manual ? c.oauth.client : undefined, needed: c.oauth.tokens || c.oauth.needed ? true : undefined };
    return tx(() => {
      const created = run('INSERT INTO connections (name, server_id, vals, oauth, sites, sites_approval, approval_function_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
        name, c.server_id, JSON.stringify(c.vals), JSON.stringify(oauth), c.sites && JSON.stringify(c.sites), Number(c.sites_approval), c.approval_function_id, Date.now()).id;
      const kept = 'name, definition, pending, confirmed, enabled, missing, rule_schema, rule_code, rate_count, rate_period_s, approval';
      run(`INSERT INTO tools (connection_id, ${kept}) SELECT ?, ${kept} FROM tools WHERE connection_id = ? ORDER BY id`, created, c.id);
      return { id: created };
    });
  },
});

operation({
  name: 'connection_update',
  description: 'Changes the name, the values, the list of sites or the approval function of a connection. Only the given values change; an empty text removes a value. Changing a value stops the running server; the next call starts it with the new values.',
  input: {
    id,
    name: text('The new name'),
    values,
    ...sitesInput,
    approval_function_id: { type: ['integer', 'null'], description: 'The function that receives the approval requests for the tools of this connection and for the sites its server wants to reach; null: none. It receives them as CloudEvents, a POST to / with the header ce-type: grimbox.approval.requested, whose JSON body has id, endpoint, key, connection, tool, arguments, approve_url, reject_url and expires_at, for a site (tool reach_site) also always_url, which puts the site on the list as well, and later grimbox.approval.ended, which has id and status (approved, rejected, timed out or cancelled) in place of the addresses' },
  },
  required: ['id'],
  redact: (b) => ({ ...b, values: maskValues(getConnection(b.id)?.server_id ?? undefined, b.values) }),
  run: async (b) => {
    const c = existingConnection(b.id);
    const { sites, sites_approval, approval_function_id } = checkedSites({ ...c, ...b }, b.sites ? withServer(c) : undefined);
    let name = c.name;
    let vals = c.vals;
    if (b.name !== undefined && b.name.trim() !== c.name) {
      if (c.agent_id === null) withServer(c);
      name = checkConnectionName(b.name.trim());
      if (get('SELECT 1 FROM connections WHERE name = ? AND id != ?', name, c.id)) throw conflict('Another connection has this name.');
    }
    if (b.values !== undefined) vals = mergeValues(withServer(c), c.vals, b.values);
    run('UPDATE connections SET name = ?, vals = ?, sites = ?, sites_approval = ?, approval_function_id = ? WHERE id = ?',
      name, JSON.stringify(vals), sites && JSON.stringify(sites), Number(sites_approval), approval_function_id, c.id);
    if (JSON.stringify(vals) !== JSON.stringify(c.vals) || !sites !== !c.sites) await runners.of(c.id).stop();
    else listChanged('connection', c.id);
  },
});

operation({
  name: 'connection_restart',
  description: 'Stops the server of a connection if it runs, starts it and reads its tools again. This is also how to try again after a failure.',
  input: { id },
  required: ['id'],
  run: async (b) => {
    const c = existingConnection(b.id);
    withServer(c);
    await runners.of(c.id).stop();
    await tryStart(c.id);
    return detail(getConnection(c.id)!);
  },
});

operation({
  name: 'connection_remove',
  description: 'Removes a connection: stops its server and deletes its data.',
  input: { id },
  required: ['id'],
  run: async (b) => {
    const c = existingConnection(b.id);
    withServer(c);
    await runners.remove(c.id, connectionData(c.id), () => run('DELETE FROM connections WHERE id = ?', c.id));
  },
});

// ---------- tools (sections 7 and 8) ----------

const toolNames = { connection_id: id, names: list('The tools, by the names their server gave them; without it: all tools of the connection') };

operation({
  name: 'tool_confirm',
  description: 'Accepts the definitions of tools that connection_get returned. A new or changed tool is not available to agents until its definition is confirmed. If the server has reported something else since, nothing is confirmed: look at the definitions again.',
  input: { ...toolNames, review: text('The value of `review` that connection_get returned together with the definitions') },
  required: ['connection_id', 'review'],
  run: (b) => {
    if (!confirmTools(existingConnection(b.connection_id).id, b.names ?? 'all', b.review)) {
      throw conflict('The server has reported other definitions since you looked at them. Look at them again, then confirm.');
    }
  },
});

operation({
  name: 'tool_enable',
  description: 'Makes confirmed tools available to agents on the endpoints the connection is attached to.',
  input: toolNames,
  required: ['connection_id'],
  run: (b) => {
    const c = existingConnection(b.connection_id);
    const unconfirmed = toolsOf(c.id).filter((t) => !t.confirmed && !t.missing && (!b.names || b.names.includes(t.name)));
    // TL-7: enabling is for confirmed tools. Asked for all, the unconfirmed ones are left as they are.
    if (b.names && unconfirmed.length) throw conflict(`Confirm ${unconfirmed.map((t) => t.name).join(', ')} first.`);
    enableTools(c.id, b.names ?? toolsOf(c.id).filter((t) => t.confirmed).map((t) => t.name), true);
  },
});

operation({
  name: 'tool_disable',
  description: 'Takes tools away from agents without removing their rules.',
  input: toolNames,
  required: ['connection_id'],
  run: (b) => { enableTools(existingConnection(b.connection_id).id, b.names ?? 'all', false); },
});

operation({
  name: 'tool_rules_set',
  description: 'Sets rules on one tool of a connection. Only the given rules change; null removes a rule. Every call passes, in this order: restriction by schema, restriction by code, rate limit, approval.',
  input: {
    connection_id: id,
    name: text('The tool, by the name its server gave it'),
    rule_schema: { type: ['object', 'null'], description: 'A narrowed JSON Schema of the arguments. Agents see it instead of the original. A top-level property with const is a fixed value: hidden from agents and added to every call.' },
    rule_code: { type: ['string', 'null'], description: 'Python that sees `tool` and `arguments`. It allows the call by returning nothing or True and refuses it by returning a text, which the agent receives.' },
    rate_count: { type: ['integer', 'null'], minimum: 1, description: 'At most this many calls per period' },
    rate_period_s: { type: ['integer', 'null'], minimum: 1, description: 'The period of the rate limit in seconds, counted back from the present moment' },
    approval: { type: 'boolean', description: 'Whether every call needs approval' },
  },
  required: ['connection_id', 'name'],
  run: (b) => {
    const t = toolsOf(existingConnection(b.connection_id).id).find((x) => x.name === b.name);
    if (!t) throw missing(`The connection has no tool named ${b.name}.`);
    const schema = b.rule_schema === undefined ? t.rule_schema : b.rule_schema;
    if (schema !== null) {
      try { validatorOf(schema); } catch (e: any) { throw invalid(`The narrowed schema is not a valid JSON Schema: ${e.message}`); }
    }
    const code = b.rule_code === undefined ? t.rule_code : b.rule_code?.trim() ? b.rule_code : null;
    const count = b.rate_count === undefined ? t.rate_count : b.rate_count;
    const period = count === null ? null : b.rate_period_s ?? t.rate_period_s;
    if (count !== null && !period) throw invalid('A rate limit needs its period.');
    const approval = b.approval === undefined ? t.approval : b.approval;
    run('UPDATE tools SET rule_schema = ?, rule_code = ?, rate_count = ?, rate_period_s = ?, approval = ? WHERE id = ?',
      schema === null ? null : JSON.stringify(schema), code, count, period, approval ? 1 : 0, t.id);
  },
});

// ---------- OAuth towards remote servers (section 14) ----------

function remoteUrl(c: Connection): string {
  const s = withServer(c);
  if (s.kind !== 'remote') throw conflict('Only remote servers use OAuth.');
  return substitute(s.url, fieldValues(s, c));
}

operation({
  name: 'connection_oauth_start',
  description: 'Starts the OAuth sign-in of a connection to its remote server and returns the address a person has to open in a browser to complete it.',
  input: { id },
  required: ['id'],
  run: async (b) => {
    const c = existingConnection(b.id);
    const provider = oauthProvider(c.id, { signIn: true });
    try {
      await oauthFlow(provider, { serverUrl: remoteUrl(c) });
    } catch (e: any) {
      throw conflict(`Could not start the sign-in: ${e.message}. If the server does not allow automatic registration, enter a client ID.`);
    }
    if (!provider.authorizationUrl) throw conflict('The remote server did not ask for a sign-in.');
    return { authorization_url: provider.authorizationUrl };
  },
});

operation({
  name: 'connection_oauth_client_set',
  description: 'Sets the OAuth client the hub presents to the authorization server of a remote server that does not allow automatic registration. An empty client ID returns to automatic registration. The connection has to sign in again.',
  input: { id, client_id: text('The client identifier'), client_secret: text('The client secret, if the client has one') },
  required: ['id', 'client_id'],
  redact: (b) => ({ ...b, client_secret: b.client_secret ? MASK : b.client_secret }),
  run: async (b) => {
    const c = existingConnection(b.id);
    remoteUrl(c);
    const secret = b.client_secret === MASK ? c.oauth.client?.client_secret : b.client_secret?.trim();
    setManualClient(c.id, b.client_id.trim(), secret);
    await runners.of(c.id).stop();
  },
});
