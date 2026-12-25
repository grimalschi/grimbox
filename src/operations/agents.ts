// Operations on hosted agents (section 16).
import { all, get, run, tx, getAgent, parseAgent, type Agent } from '../db.ts';
import { agentRunners, agentData, fillFolders, newAgentFiles, TEMPLATES } from '../agents.ts';
import { connectionOfAgent, refreshAgentTools, toolsToTry } from '../agent-tools.ts';
import { callTool, CallFailure } from '../calls.ts';
import { toReview, toolsOf } from '../tools.ts';
import { needsSignIn } from '../claude.ts';
import { forgetSites, listChanged } from '../sites.ts';
import { parseTrigger } from '../triggers.ts';
import { hasRooms, removeBuiltImage } from '../containers.ts';
import { operation, invalid, missing, conflict, files, id, text } from './registry.ts';
import { serviceInput, definition, goesOn, insert, update, maskEnv, redactEnv } from './services.ts';

const agentInput = {
  name: text('The name the admin sees'),
  files: files('The files from which the hub builds the container of the agent, one of them the Dockerfile'),
  ...serviceInput('agent'),
  endpoint_ids: {
    type: 'array',
    items: { type: 'integer' },
    description: 'The endpoints of the hub whose tools the agent has, without a key. With at least one of them, Claude Code in the container uses no other MCP servers.',
  },
  mailbox_ids: {
    type: 'array',
    items: { type: 'integer' },
    description: 'The mailboxes of the hub whose emails the agent can read, each as a folder in /mail',
  },
};

const named = (name: string) => {
  if (!name) throw invalid('The agent needs a name.');
  return name;
};
const RESERVED = ['PORT', 'GRIMBOX_SECRET'];

// What is chosen for an agent from what the hub has: endpoints, whose tools it has (HA-15), and
// mailboxes, whose emails it can read (ML-6).
const CHOICES = { endpoint: 'endpoints', mailbox: 'mailboxes' } as const;
type Choice = keyof typeof CHOICES;
const chosen = (what: Choice, agentId: number) => all<{ id: number }>(`SELECT ${what}_id AS id FROM agent_${CHOICES[what]} WHERE agent_id = ? ORDER BY id`, agentId).map((r) => r.id);

// Whether these are the ones the agent has; without a list they are.
const isChosen = (what: Choice, agentId: number, ids?: number[]) => !ids || String([...new Set(ids)].sort((a, b) => a - b)) === String(chosen(what, agentId));

// Gives an agent these and no others; without a list it keeps what it has.
function choose(what: Choice, agentId: number, ids?: number[]): void {
  if (!ids) return;
  run(`DELETE FROM agent_${CHOICES[what]} WHERE agent_id = ?`, agentId);
  for (const id of new Set(ids)) run(`INSERT INTO agent_${CHOICES[what]} (agent_id, ${what}_id) VALUES (?, ?)`, agentId, id);
}

function checkChosen({ endpoint_ids = [], mailbox_ids = [] }: { endpoint_ids?: number[]; mailbox_ids?: number[] }): void {
  for (const [what, ids] of [['endpoint', endpoint_ids], ['mailbox', mailbox_ids]] as const) {
    for (const id of ids) if (!get(`SELECT 1 FROM ${CHOICES[what]} WHERE id = ?`, id)) throw invalid(`There is no ${what} ${id}.`);
  }
}

export function existingAgent(agentId: number): Agent {
  const agent = getAgent(agentId);
  if (!agent) throw missing('There is no such agent.');
  return agent;
}

const summary = (agent: Agent) => ({ id: agent.id, name: agent.name, state: agentRunners.state(agent.id), error: agent.error, needs_signin: needsSignIn(agent), unread: agent.unread, schedule: agent.schedule });

// The connection that an agent with tools for others is too (HA-24).
function asConnection(agentId: number): Record<string, unknown> | null {
  const connection = connectionOfAgent(agentId);
  if (!connection) return null;
  const tools = toolsOf(connection.id);
  return { ...connection, tools_total: tools.filter((t) => !t.missing).length, tools_to_review: tools.filter(toReview).length };
}

// HA-5: building the image can take minutes, so nobody waits here for the start. How it went is
// what agent_get returns.
function start(agentId: number): void {
  run('UPDATE agents SET error = NULL WHERE id = ?', agentId);
  agentRunners.of(agentId).start().catch(() => {});
}

operation({
  name: 'agent_list',
  description: 'Lists the hosted agents, each with its state, whether it can do nothing until somebody signs the hub in to Claude, and if its interface tells that, whether it is at work, the number of its chats that hold something nobody has seen and what it will do later. A hosted agent is a folder with everything that makes the agent, its interface included, and a container with Claude Code that works in it and sleeps until it is used.',
  input: {},
  run: async () => {
    // What is new in an agent only its interface knows.
    const running = all<{ id: number }>('SELECT id FROM agents').filter(({ id }) => agentRunners.state(id) === 'running');
    await Promise.all(running.map(({ id }) => agentRunners.of(id).look()));
    return all('SELECT * FROM agents ORDER BY name COLLATE NOCASE').map((r) => ({ ...summary(parseAgent(r)), at_work: agentRunners.of(r.id).isAtWork }));
  },
});

operation({
  name: 'agent_get',
  description: 'Returns one hosted agent with everything that defines its container (secret values masked), its state, why it could not be started if it could not, and what its container printed last. An agent that has tools for others is a connection too: connection_get returns them, and tool_enable, tool_rules_set and endpoint_attach work with them as with any other tools. `misunderstood` are files of its folder `tools` that are no tool, with the reason.',
  input: { id },
  required: ['id'],
  run: (b) => {
    const agent = existingAgent(b.id);
    const { files, env, idle_s, stop_s, sites, sites_approval, approval_function_id } = agent;
    const { misunderstood } = refreshAgentTools(agent.id);
    return { ...summary(agent), connection: asConnection(agent.id), misunderstood, files, env: maskEnv(env), idle_s, stop_s, sites, sites_approval, approval_function_id, endpoint_ids: chosen('endpoint', agent.id), mailbox_ids: chosen('mailbox', agent.id), triggers: all('SELECT * FROM triggers WHERE agent_id = ? ORDER BY name COLLATE NOCASE', agent.id).map(parseTrigger).map(({ key, agent_id, ...trigger }) => trigger), output: agentRunners.of(agent.id).output() };
  },
});

operation({
  name: 'agent_create',
  description: 'Creates a hosted agent and starts it, without waiting for the start: agent_get tells how it went. It needs nothing but a name: its folder begins with the interface of a template, and the agent can change it. With files of its own its container can be another one, which has to serve an interface over HTTP on the port given in the environment variable PORT; only /workspace and /home/agent are kept in it. Without sites it has an empty list of them and asks for approval of each; with null it reaches everything. A hub that does not run in a container cannot keep it to a list, and gives it none.',
  input: {
    ...agentInput,
    template: { enum: TEMPLATES, description: 'What the interface of the agent begins as. messenger, when not given: chats with forks, attached files and a view of the files of the agent; minimal: a list of consoles of Claude Code, small enough to be changed into anything' },
  },
  required: ['name'],
  redact: redactEnv,
  run: ({ template = 'messenger', ...b }) => {
    // It reaches nothing that nobody has allowed, unless another list is given or none (HA-23).
    const a = definition({ files: newAgentFiles, sites: hasRooms() ? [] : null, ...b }, named, RESERVED);
    if (get('SELECT 1 FROM agents WHERE name = ?', a.name)) throw conflict('Another agent has this name.');
    checkChosen(b);
    const created = tx(() => {
      const agentId = insert('agents', a);
      choose('endpoint', agentId, b.endpoint_ids);
      choose('mailbox', agentId, b.mailbox_ids);
      return agentId;
    });
    try {
      fillFolders(created, template);
    } catch (e: any) {
      run('DELETE FROM agents WHERE id = ?', created);
      throw new Error(`The folder of the agent could not be made: ${e.message}`);
    }
    start(created);
    return { id: created };
  },
});

operation({
  name: 'agent_update',
  description: 'Changes the name of a hosted agent, its container, the endpoints whose tools it has, the mailboxes it can read, or the sites it reaches. What is not given stays as it is. The container is stopped and started again, without waiting for the start, unless nothing but its list of sites and who is asked for approval changes; `restarted` says which it was.',
  input: { id, ...agentInput },
  required: ['id'],
  redact: redactEnv,
  run: async ({ id: agentId, ...changes }) => {
    const old = existingAgent(agentId);
    const a = definition({ ...old, ...changes }, named, RESERVED, old.env);
    if (get('SELECT 1 FROM agents WHERE name = ? AND id != ?', a.name, old.id)) throw conflict('Another agent has this name.');
    checkChosen(changes);
    const change = () => tx(() => {
      update('agents', old.id, a);
      choose('endpoint', old.id, changes.endpoint_ids);
      choose('mailbox', old.id, changes.mailbox_ids);
    });
    if (goesOn(old, a) && isChosen('endpoint', old.id, changes.endpoint_ids) && isChosen('mailbox', old.id, changes.mailbox_ids)) {
      change();
      listChanged('agent', old.id);
      return { restarted: false };
    }
    await agentRunners.of(old.id).change(change);
    listChanged('agent', old.id);
    if (JSON.stringify(old.files) !== JSON.stringify(a.files)) await removeImage(old);
    start(old.id);
    return { restarted: true };
  },
});

operation({
  name: 'agent_restart',
  description: 'Stops the container of a hosted agent if it runs and starts it again, without waiting for the start. This is also how to try again after a failure.',
  input: { id },
  required: ['id'],
  run: async (b) => {
    const agent = existingAgent(b.id);
    await agentRunners.of(agent.id).stop();
    start(agent.id);
  },
});

operation({
  name: 'agent_remove',
  description: 'Removes a hosted agent: stops its container and deletes its folder with everything in it.',
  input: { id },
  required: ['id'],
  run: async (b) => {
    const agent = existingAgent(b.id);
    await agentRunners.remove(agent.id, agentData(agent.id), async () => {
      run('DELETE FROM agents WHERE id = ?', agent.id);
      forgetSites({ what: 'agent', id: agent.id });
      await removeImage(agent);
    });
  },
});

const removeImage = ({ id, files }: Agent) => removeBuiltImage(`agent-${id}`, files);

operation({
  name: 'agent_tool_call',
  description: 'Calls a tool that a hosted agent has for others, to try it: it need not be confirmed or enabled for that, but its rules hold. A session is a tool that is called again and again, each time with a step: `{"step": "start"}` begins it, and each answer says how it can go on.',
  input: { agent_id: id, tool: text('The name of the tool'), arguments: { type: 'object', description: 'What it is called with' } },
  required: ['agent_id', 'tool'],
  run: async (b) => {
    const agent = existingAgent(b.agent_id);
    const tool = toolsToTry(agent.id).find((t) => t.name === b.tool);
    if (!tool) throw missing(`The agent has no tool named ${b.tool}.`);
    try {
      const r = await callTool({ endpoint: '', keyLabel: 'Admin', credential: 'admin', isTrial: true, signal: new AbortController().signal }, tool.id, b.tool, b.arguments ?? {});
      return { is_error: !!r.isError, answer: r.structuredContent ?? (r.content ?? []).map((c: any) => c.text ?? '').join('\n') };
    } catch (e) {
      if (e instanceof CallFailure) return { is_error: true, answer: e.message };
      throw e;
    }
  },
});
