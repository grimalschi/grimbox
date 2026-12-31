// Slots and the connections to them (sections 7 to 9): which box is connected to what, and what a slot shows of what is
// behind it. The rest of the hub asks no more than that.
import { HUB_SLOT, listOperations } from './operations/registry.ts';
import type { Restriction } from './box-file.ts';
import { all, get, getBox, parseConnection, run, tx, type Connection, type ToolDef } from './db.ts';
import { getEntry, type Entry } from './entries.ts';
import type { What } from './journal.ts';

// ---------- who is connected ----------

export const connectedTo = (slotId: number): Connection[] => all('SELECT * FROM connections WHERE slot_id = ? ORDER BY id', slotId).map(parseConnection);
export const connectedToBox = (boxId: number): Connection[] => all('SELECT c.* FROM connections c JOIN entries e ON e.id = c.slot_id WHERE e.box_id = ? ORDER BY c.id', boxId).map(parseConnection);
export const connectionsOf = (boxId: number): Connection[] => all('SELECT * FROM connections WHERE box_id = ? ORDER BY name', boxId).map(parseConnection);

// The slot of a connection. The hub itself has none.
export const slotOf = ({ slot_id }: Connection): Entry<'slots'> | undefined => (slot_id === null ? undefined : getEntry('slots', slot_id));

// The slots that are asked for advice about the calls of a slot (AP-12), and those about whose calls one is asked. Neither is a
// connection: no box has it, and only the one of the adviser is told.
export const advisersOf = (slotId: number): Entry<'slots'>[] => all<{ id: number }>('SELECT adviser_id AS id FROM advisers WHERE slot_id = ? ORDER BY advisers.id', slotId).map(({ id }) => getEntry('slots', id)!);
export const advisedBy = (adviserId: number): Entry<'slots'>[] => all<{ id: number }>('SELECT slot_id AS id FROM advisers WHERE adviser_id = ? ORDER BY advisers.id', adviserId).map(({ id }) => getEntry('slots', id)!);
export function setAdvisers(slotId: number, adviserIds: number[]): void {
  tx(() => {
    run('DELETE FROM advisers WHERE slot_id = ?', slotId);
    for (const id of new Set(adviserIds)) run('INSERT INTO advisers (slot_id, adviser_id) VALUES (?, ?)', slotId, id);
  });
}

// What is called over a connection, as the journal and whoever decides see it. A slot is called after itself and who has
// it: the name of a connection says little to anybody but whoever uses it. Only of several to one slot, such as to a
// database and to one for trying things out, it says which is meant.
export function calledOf(connection: Connection): What {
  const { id, box_id: boxId, name } = connection;
  const slot = slotOf(connection);
  if (!slot) return { label: HUB_SLOT, connectionId: id };
  const isOneOfSeveral = connectionsOf(boxId).filter((other) => other.slot_id === slot.id).length > 1;
  return { label: `${getBox(slot.box_id)!.name}: ${slot.name}${isOneOfSeveral ? ` (${name})` : ''}`, boxId: slot.box_id, connectionId: id };
}

// What a box is connected to at the moment (CN-2): slots that say something, and the hub itself (AD-9), of which nobody
// says anything.
export type Connected = { connection: Connection; title: string; description: string };
export function connectedOf(boxId: number): Connected[] {
  return connectionsOf(boxId).flatMap((connection) => {
    if (connection.slot_id === null) return [{ connection, title: 'The hub itself', description: 'Its tools do what the admin does in the web interface.' }];
    const { box_id, says } = slotOf(connection)!;
    return says ? [{ connection, title: `${says.title}, of ${getBox(box_id)!.name}`, description: says.description }] : [];
  });
}

// ---------- what a slot shows (SL-1, SL-2) ----------

// A tool as whoever is connected has it, with what restricts it.
export type Shown = { name: string; definition: ToolDef; rule: Restriction };

// Why a tool that a slot names cannot be used; undefined when it can.
export function problemOf(rule: Restriction, tool: ToolDef | undefined): string | undefined {
  if (!tool) return 'the server has no tool of this name';
  for (const [name, field] of Object.entries(rule.input ?? {})) {
    const its = tool.inputSchema?.properties?.[name];
    if (!its) return `it takes no ${name}, which is restricted`;
    // A number that comes as a text would not be held to a maximum, for example.
    if (!['type', 'enum', 'const'].some((word) => word in field) && typeof its.type !== 'string') return `the server does not say of which one type ${name} is, so what restricts it has to, such as { type: number, maximum: 500 }`;
  }
  return undefined;
}

export function shownBy(connection: Connection): Shown[] {
  if (connection.slot_id === null) {
    const chosen = new Map(connection.operations.map(({ name, approval }) => [name, approval]));
    return listOperations().filter(({ name }) => chosen.has(name)).map(({ name, description, schema }) => ({ name, definition: { name, description, inputSchema: schema }, rule: { approval: chosen.get(name)! } }));
  }
  const says = slotOf(connection)?.says;
  // One that gives advice about approvals is for no box.
  if (!says || says.asks?.isAdvice) return [];
  if (says.asks) {
    const { name, description, input, output, approval, limit } = says.asks;
    return [{ name, definition: { name, description, inputSchema: input, ...(output && { outputSchema: output }) }, rule: { approval, limit } }];
  }
  return Object.entries(says.server!.tools).flatMap(([name, rule]) => {
    const definition = connection.tools.find((tool) => tool.name === name);
    return problemOf(rule, definition) ? [] : [{ name, definition: definition!, rule }];
  });
}

// What a tool takes, as its caller is told: what the slot restricts in place of what the server says, and nothing of what it
// has fixed. What is restricted has to be given, or the server would take what it likes.
export function takenBy({ definition: { inputSchema }, rule: { input } }: Shown): any {
  if (!input) return inputSchema;
  const properties = { ...inputSchema.properties };
  const required = new Set<string>(inputSchema.required);
  for (const [name, field] of Object.entries(input)) {
    if ('const' in field) {
      delete properties[name];
      required.delete(name);
    } else {
      properties[name] = { ...properties[name], ...field };
      if (!('default' in field)) required.add(name);
    }
  }
  return { ...inputSchema, properties, required: [...required] };
}

// ---------- the names of connections ----------

export const isTaken = (boxId: number, name: string) => !!get('SELECT 1 FROM connections WHERE box_id = ? AND name = ?', boxId, name);
export function freeName(boxId: number, wanted: string): string {
  let name = wanted;
  for (let n = 2; isTaken(boxId, name); n++) name = `${wanted}-${n}`;
  return name;
}
