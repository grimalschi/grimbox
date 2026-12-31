// Operations on slots and on the connections to them (sections 7 to 9).
import { auth as oauthFlow } from '@modelcontextprotocol/sdk/client/auth.js';
import { allowedOf, forgetCalls, limitOf, removeAllowance } from '../allowances.ts';
import { limitText, type Behind, type Needs, type Restriction } from '../box-file.ts';
import { discard } from '../boxes.ts';
import { callTool, textOf } from '../calls.ts';
import { CallFailure } from '../checks.ts';
import { getBox, getConnection, run, type Connection } from '../db.ts';
import { entriesOf, entriesOfAll, getEntry, type Entry } from '../entries.ts';
import { oauthProvider, redirectUrl, setManualClient } from '../oauth-client.ts';
import { connectionData } from '../places.ts';
import { behindOf, missingIn, runners, serverAt, wayTo } from '../runtime.ts';
import { advisedBy, advisersOf, connectedTo, connectionsOf, freeName, isTaken, problemOf, setAdvisers, shownBy, slotOf, takenBy } from '../slots.ts';
import { tellConnections } from '../system.ts';
import { existingBox, existingConnection } from './existing.ts';
import { HUB_SLOT, listOperations, operation, conflict, id, invalid, list, missing, text, MASK } from './registry.ts';

// ---------- values ----------

// An address as the hub keeps it: with its port, which need not be given when it is the usual one (MS-3).
function checkAddress(name: string, port: number, given: string): string {
  const [, host, own] = /^(\[[\da-f:.]+\]|[^\s:/@[\]]+)(?::(\d{1,5}))?$/i.exec(given.trim()) ?? [];
  const at = Number(own ?? port);
  if (!host || !(at > 0 && at < 65_536)) throw invalid(`${name} is an address, such as db.example.com:${port}, without anything before or after it.`);
  return `${host}:${at}`;
}

// The values after a change. What is not given stays as it is, and so does a value that is sent back as the mask;
// an empty text takes a value away.
function checkValues(needs: Needs, stored: Record<string, string>, given: Record<string, string> = {}): Record<string, string> {
  const values = { ...stored };
  for (const [name, value] of Object.entries(given)) {
    const need = needs[name];
    if (!need) throw invalid(`${name} is not asked for.`);
    if (value === MASK && need.kind === 'secret') continue;
    if (!value) delete values[name];
    else values[name] = need.kind === 'address' && value !== stored[name] ? checkAddress(name, need.port!, value) : value;
  }
  return values;
}

const maskSecrets = (needs: Needs | undefined, values: Record<string, string> = {}) =>
  Object.fromEntries(Object.entries(values).map(([name, value]) => [name, needs?.[name]?.kind === 'secret' || !needs?.[name] ? MASK : value]));

// ---------- how they are shown ----------

const nameOnly = ({ id, name, box_id: boxId, says }: Entry<'slots'>) => ({ id, name, title: says?.title ?? null, box: named(boxId) });
// What an adviser is asked about: a slot, and if it is so only for the calls of one box, which that is.
const aboutWhat = (adviserId: number) => advisedBy(adviserId).map(({ slot, connection }) => ({
  ...(slot ? nameOnly(slot) : { id: OWN.id, name: OWN.name, title: OWN.title, box: null }), caller: connection ? named(connection.box_id) : null,
}));
const named = (boxId: number) => { const { id, name } = getBox(boxId)!; return { id, name }; };

// How a connection stands.
function stateOf(c: Connection) {
  const behind = behindOf(c);
  return {
    id: c.id, name: c.name, state: runners.state(c.id), error: c.error, signin_needed: !!c.oauth.needed, signed_in: !!c.oauth.tokens,
    values: maskSecrets(behind?.needs, c.vals), missing: behind ? missingIn(behind, c) : [],
  };
}

// What a slot shows. Which of its tools there are only a server that has been started has told.
function shownOf(slot: Entry<'slots'>) {
  const { title, description, ephemeral, server, asks } = slot.says!;
  const seen = connectedTo(slot.id).map((c) => c.tools).find((tools) => tools.length);
  const about = ({ approval, limit }: Restriction) => ({ approval, limit: limit ? limitText(limit) : null });
  return {
    id: slot.id, name: slot.name, box: named(slot.box_id), title, description, ephemeral,
    behind: server ? server.url ?? server.command! : asks!.run ?? asks!.text, kind: server ? (server.url ? 'remote' : 'server') : asks!.run ? 'program' : 'claude',
    session: !!asks?.session, oauth: !!server?.hasOAuth, signin: !!server?.signin,
    for_approvals: !!asks?.isAdvice, advisers: advisersOf('slot', slot.id).map(nameOnly), advises: aboutWhat(slot.id),
    fields: Object.entries(server?.needs ?? {}).map(([name, { kind, port, description }]) => ({ name, description, secret: kind === 'secret', port: port ?? null })),
    tools: server
      ? Object.entries(server.tools).map(([name, rule]) => ({
        name, ...about(rule), input: rule.input ?? null, problem: (seen && problemOf(rule, seen.find((tool) => tool.name === name))) ?? null,
        description: seen?.find((tool) => tool.name === name)?.description ?? null,
      }))
      : asks!.isAdvice ? [] : [{ name: asks!.name, ...about(asks!), input: null, problem: null, description: null }],
  };
}

// The hub's own slot, among the others (AD-9).
const OWN = {
  id: 0, name: HUB_SLOT, box: null, title: 'The hub itself', description: 'Its tools do what the admin does in the web interface. Which of them is chosen for each connection.', ephemeral: false,
  behind: '', kind: 'hub', session: false, oauth: false, signin: false, for_approvals: false, advisers: [], advises: [], fields: [], tools: [],
};

// What a box offers, each slot with whoever is connected, and what a box is connected to. A connection to a slot that
// is not offered any more is kept, and says so.
export const offeredBy = (boxId: number) => entriesOf(boxId, 'slots').filter((slot) => slot.says)
  .map((slot) => ({ ...shownOf(slot), connections: connectedTo(slot.id).map((c) => ({ ...stateOf(c), box: named(c.box_id) })) }));
const slotShown = (c: Connection) => {
  const slot = slotOf(c);
  return !slot ? OWN : slot.says ? shownOf(slot) : { id: slot.id, name: slot.name, box: named(slot.box_id), title: null };
};
// Whether a call of it can need approval, which a step of a session can say of itself.
function hasApprovals(c: Connection): boolean {
  const says = slotOf(c)?.says;
  return c.slot_id === null ? c.operations.some(({ approval }) => approval) : !!says?.asks?.session || !!says?.asks?.approval || Object.values(says?.server?.tools ?? {}).some(({ approval }) => approval);
}
export const usedBy = (boxId: number) => connectionsOf(boxId).map((c) => ({ ...stateOf(c), slot: slotShown(c), allowed: allowedOf(c), has_approvals: hasApprovals(c), advisers: advisersOf('connection', c.id).map(nameOnly) }));

// ---------- connecting (CN-1) ----------

// Connects a box to a slot. How the server starts with these values is known a moment later.
async function connectTo(slot: Entry<'slots'>, boxId: number, name: string, values: Record<string, string>): Promise<number> {
  const { server } = slot.says!;
  const { id } = run('INSERT INTO connections (box_id, name, slot_id, address, vals) VALUES (?, ?, ?, ?, ?)', boxId, name, slot.id, server ? serverAt(server) : '', JSON.stringify(values));
  await runners.of(id).tryOut();
  tellConnections(boxId);
  return id;
}

// Connects it to the hub itself, of which it is shown these operations.
export function connectToHub(boxId: number, name: string, operations: Connection['operations']): number {
  const { id } = run('INSERT INTO connections (box_id, name, operations) VALUES (?, ?, ?)', boxId, name, JSON.stringify(operations));
  tellConnections(boxId);
  return id;
}

// Removes one with what its server has kept, which may belong to whoever that ran as.
export async function removeConnection(c: Connection): Promise<void> {
  const owner = slotOf(c)?.box_id;
  await runners.remove(c.id);
  if (owner) await discard(owner, connectionData(c.id));
  run('DELETE FROM connections WHERE id = ?', c.id);
  forgetCalls(c.id);
  tellConnections(c.box_id);
}

// Chooses the advisers of a slot or of a connection. One that is not offered any more can stay until it is taken out.
function choose(what: 'slot' | 'connection', of: number, given: number[]): void {
  const kept = advisersOf(what, of).map((adviser) => adviser.id);
  if (given.some((one) => !kept.includes(one) && !getEntry('slots', one)?.says?.asks?.isAdvice)) throw invalid('Only a slot that says for: approvals in the file box.yaml of its box gives advice.');
  setAdvisers(what, of, given);
}
const advisersInput = { type: 'array', items: { type: 'integer' }, maxItems: 20, description: 'The slots that are asked; none when it is empty' };

operation({
  name: 'slot_advisers_set',
  description: 'Chooses who gives advice about the calls of a slot that wait for approval, whichever box makes them: slots that are `for_approvals`, all others are not asked any more. Each is asked about every such call, sees its arguments, and says in the request what it thinks of it. That decides nothing. connection_advisers_set adds others for the calls of one box.',
  input: { id, advisers: advisersInput },
  required: ['id', 'advisers'],
  run: (b) => {
    const slot = getEntry('slots', b.id);
    if (!slot?.says) throw missing('There is no such slot.');
    if (slot.says.asks?.isAdvice) throw conflict('This slot gives advice itself, and its answers need no approval.');
    choose('slot', slot.id, b.advisers);
  },
});

operation({
  name: 'connection_advisers_set',
  description: 'Chooses who gives advice about the calls of one connection that wait for approval, besides those who do so for its slot: slots that are `for_approvals`, of another box than the one that calls. All others are not asked any more, but for those of the slot.',
  input: { id, advisers: advisersInput },
  required: ['id', 'advisers'],
  run: (b) => {
    const c = existingConnection(b.id);
    if (b.advisers.some((one: number) => getEntry('slots', one)?.box_id === c.box_id)) throw invalid('A box gives no advice about its own calls. Choose a slot of another box.');
    choose('connection', c.id, b.advisers);
  },
});

const valuesInput = { type: 'object', additionalProperties: { type: 'string' }, description: 'The values that the slot needs, by their names. An address is written as db.example.com:3306, or without a port when it is the usual one' };

function checkName(boxId: number, name: string): string {
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(name)) throw invalid('The name of a connection has letters, digits, _ and - (up to 64).');
  if (isTaken(boxId, name)) throw conflict('The box has another connection of this name.');
  return name;
}

operation({
  name: 'slot_list',
  description: 'Lists what the boxes offer to each other: slots, which each show some tools of an MCP server, or let Claude or a program answer. What a slot shows and what restricts it, its box says in its file box.yaml. `fields` are the values that a connection to it needs. No box is connected to one that is `for_approvals`: it gives advice about calls of other slots, `advises`, and `advisers` are those who do so for a slot. The slot with id 0 is the hub itself.',
  input: {},
  reads: true,
  run: () => [...entriesOfAll('slots').filter((slot) => slot.says).map(shownOf), OWN],
});

operation({
  name: 'slot_connect',
  description: 'Connects a box to a slot, with the values that its server needs. From then on Claude in the box finds the tools of the slot as an MCP server. The server is started to see whether it works with these values; if not, the connection is kept with the reason. Of the hub itself the box can at first only use what changes nothing; connection_operations_set changes that.',
  input: {
    box_id: { type: 'integer', description: 'The box that is to use the slot' },
    slot_id: { type: 'integer', description: 'The slot; 0 for the hub itself' },
    name: text('How the box finds it, as the name of an MCP server: letters, digits, _ and -. The name of the slot, when not given'),
    values: valuesInput,
  },
  required: ['box_id', 'slot_id'],
  redact: (b) => ({ ...b, values: maskSecrets(getEntry('slots', b.slot_id)?.says?.server?.needs, b.values) }),
  run: async (b) => {
    const { id: boxId } = existingBox(b.box_id);
    const slot = b.slot_id ? getEntry('slots', b.slot_id) : undefined;
    if (b.slot_id && !slot?.says) throw missing('There is no such slot.');
    if (slot?.says?.asks?.isAdvice) throw conflict('This slot gives advice about approvals, so no box is connected to it. slot_advisers_set chooses it for the slot about whose calls it is to be asked.');
    const name = b.name?.trim() ? checkName(boxId, b.name.trim()) : freeName(boxId, slot?.name ?? HUB_SLOT);
    const created = slot ? await connectTo(slot, boxId, name, checkValues(slot.says!.server?.needs ?? {}, {}, b.values))
      : connectToHub(boxId, name, listOperations().filter(({ reads }) => reads).map((op) => ({ name: op.name, approval: false })));
    return { id: created, name, error: getConnection(created)?.error ?? null };
  },
});

operation({
  name: 'connection_get',
  description: 'Returns one connection: which box uses which slot, its values (secret ones masked), its state, why its server does not start if it does not, what that has printed last, and its tools as the box has them. `others` are tools of the server that the slot does not show. Of the hub itself `operations` are all there are, those with `on` as tools.',
  input: { id },
  required: ['id'],
  reads: true,
  run: (b) => {
    const c = existingConnection(b.id);
    const { client } = c.oauth;
    const shown = shownBy(c);
    const isSession = !!slotOf(c)?.says?.asks?.session;
    return {
      ...stateOf(c), box: named(c.box_id), slot: slotShown(c), output: runners.of(c.id).output.text(),
      oauth_client: client?.manual ? { client_id: client.client_id, has_secret: !!client.client_secret } : null, oauth_redirect_url: redirectUrl(),
      tools: shown.map((tool) => ({ name: tool.name, description: tool.definition.description ?? '', session: isSession, input: takenBy(tool), approval: tool.rule.approval, limit: limitText(limitOf(c, tool.name)) })),
      others: c.tools.map(({ name }) => name).filter((name) => !shown.some((tool) => tool.name === name)),
      operations: c.slot_id === null ? listOperations().map(({ name, description }) => { const its = c.operations.find((op) => op.name === name); return { name, description, on: !!its, approval: !!its?.approval }; }) : [],
    };
  },
});

operation({
  name: 'connection_update',
  description: 'Changes the name of a connection or its values. What is not given stays as it is. Changed values hold from the next call on: the server is started again to see whether it works with them.',
  input: { id, name: text('The new name'), values: valuesInput },
  required: ['id'],
  redact: (b) => ({ ...b, values: maskSecrets(behindOf(getConnection(b.id))?.needs, b.values) }),
  run: async (b) => {
    const c = existingConnection(b.id);
    const name = b.name === undefined || b.name.trim() === c.name ? c.name : checkName(c.box_id, b.name.trim());
    const behind = behindOf(c);
    const values = JSON.stringify(checkValues(behind?.needs ?? {}, c.vals, b.values));
    run('UPDATE connections SET name = ?, vals = ?, address = ? WHERE id = ?', name, values, behind ? serverAt(behind) : c.address, c.id);
    if (values !== JSON.stringify(c.vals)) await runners.of(c.id).tryOut();
    if (name !== c.name) tellConnections(c.box_id);
    return { error: getConnection(c.id)?.error ?? null };
  },
});

operation({
  name: 'connection_restart',
  description: 'Stops the server of a connection and starts it again, to see whether it works.',
  input: { id },
  required: ['id'],
  run: async (b) => {
    await runners.of(existingConnection(b.id).id).tryOut();
    return { error: getConnection(b.id)?.error ?? null };
  },
});

operation({
  name: 'connection_remove',
  description: 'Removes a connection at once, with its values and its data. The box does not have the tools of the slot any more.',
  input: { id },
  required: ['id'],
  run: async (b) => {
    await removeConnection(existingConnection(b.id));
  },
});

operation({
  name: 'allowance_remove',
  description: 'Takes back something that was allowed a connection for good: a larger limit, or calls of one form without approval. box_get lists it with the connection.',
  input: { id },
  required: ['id'],
  run: (b) => {
    if (!removeAllowance(b.id)) throw missing('There is nothing allowed with this identifier.');
  },
});

operation({
  name: 'connection_operations_set',
  description: 'For a connection to the hub itself: chooses which operations the box has as tools, and which of them need approval. What a slot of a box shows only that box says.',
  input: { id, on: list('The names of the operations that it has; no others'), approval: list('Those of them that need approval; none when not given') },
  required: ['id', 'on'],
  run: (b) => {
    const c = existingConnection(b.id);
    if (c.slot_id !== null) throw conflict('What this slot shows its box says in its file box.yaml.');
    const approval: string[] = b.approval ?? [];
    const strange = [...b.on, ...approval].find((name) => !listOperations().some((op) => op.name === name));
    if (strange) throw invalid(`There is no operation named ${strange}.`);
    run('UPDATE connections SET operations = ? WHERE id = ?', JSON.stringify([...new Set<string>(b.on)].map((name) => ({ name, approval: approval.includes(name) }))), c.id);
  },
});

operation({
  name: 'connection_call',
  description: 'Calls a tool of a connection, to try it. The restrictions of the slot hold, approval included. A session is a tool that is called again and again, each time with a step: `{"step": "start"}` begins it, and each answer says how it can go on.',
  input: { id, tool: text('The name of the tool'), arguments: { type: 'object', description: 'What it is called with' } },
  required: ['id', 'tool'],
  run: async (b) => {
    try {
      const r = await callTool({ caller: { label: 'The admin', credential: 'admin', depth: 0 }, signal: new AbortController().signal }, existingConnection(b.id), b.tool, b.tool, b.arguments ?? {});
      return { is_error: !!r.isError, answer: r.structuredContent ?? textOf(r) };
    } catch (e) {
      if (e instanceof CallFailure) return { is_error: true, answer: e.message };
      throw e;
    }
  },
});

// ---------- OAuth (CN-9) ----------

function remote(connectionId: number): { c: Connection; behind: Behind } {
  const c = existingConnection(connectionId);
  const behind = behindOf(c);
  if (!behind?.url) throw conflict('Only a remote server is signed in to with OAuth.');
  return { c, behind };
}

operation({
  name: 'connection_oauth_start',
  description: 'Starts the OAuth sign-in to the remote server of a connection and returns `authorization_url`, the address to open in a browser. The browser comes back to the hub, which then holds the access.',
  input: { id },
  required: ['id'],
  run: async (b) => {
    const { c, behind } = remote(b.id);
    // Whoever signs in means the server that there is now.
    run('UPDATE connections SET address = ? WHERE id = ?', serverAt(behind), c.id);
    const provider = oauthProvider(c.id, { signIn: true });
    try {
      const { address, fetch } = wayTo(getConnection(c.id)!);
      await oauthFlow(provider, { serverUrl: address, fetchFn: fetch });
    } catch (e: any) {
      throw conflict(`The sign-in could not be started: ${e.message}`);
    }
    if (!provider.authorizationUrl) throw conflict('The remote server did not ask for a sign-in.');
    return { authorization_url: provider.authorizationUrl };
  },
});

operation({
  name: 'connection_oauth_client_set',
  description: 'Enters an OAuth client for a remote server that does not let the hub register itself; an empty client_id takes it away. A sign-in made before is given up.',
  input: { id, client_id: text('The client identifier; empty: none'), client_secret: text('Its secret, if it has one') },
  required: ['id', 'client_id'],
  redact: (b) => ({ ...b, ...(b.client_secret && { client_secret: MASK }) }),
  run: (b) => {
    const { c } = remote(b.id);
    const secret = b.client_secret === MASK ? c.oauth.client?.client_secret : b.client_secret || undefined;
    setManualClient(c.id, b.client_id.trim(), secret);
  },
});
