// What boxes have published (OF-5), as the hub keeps it: each entry of a file by its section and name, and with
// it what the hub knows of the entry. One that is not in the file any more says nothing, and is kept for what
// belongs to it, such as the connections of a slot.
import { understand, type Says, type Section } from './box-file.ts';
import { all, get, run } from './db.ts';

export type State = {
  slots: object;
  // The key in the address of a webhook, when it was called last and why that failed, if it did.
  webhooks: { key: string; last?: number; error?: string };
  // Why it did not work when it was published, if it did not.
  pages: { error?: string };
  // Since when a task is due next, the number of the last email it was told of, when it was done last, the chats in
  // which it was, and what its program printed or why it failed. One that failed to begin waits until `again`.
  tasks: { from: number; after?: number; done?: string; last?: number; runs?: string[]; printed?: string; error?: string; again?: number; isPaused?: boolean };
};
export type Entry<S extends Section> = { id: number; box_id: number; section: S; name: string; says?: Says[S]; state: State[S] };

function parse<S extends Section>({ says, state, ...entry }: any): Entry<S> {
  const kept = { ...entry, state: JSON.parse(state) };
  // What an earlier version of the hub understood, this one may not.
  try { return says ? { ...kept, says: understand(entry.section as S, entry.name, JSON.parse(says)) } : kept; } catch { return kept; }
}

export function getEntry<S extends Section>(section: S, id: number): Entry<S> | undefined {
  const row = get('SELECT * FROM entries WHERE id = ? AND section = ?', id, section);
  return row && parse<S>(row);
}

export function entryNamed<S extends Section>(boxId: number, section: S, name: string): Entry<S> | undefined {
  const row = get('SELECT * FROM entries WHERE box_id = ? AND section = ? AND name = ?', boxId, section, name);
  return row && parse<S>(row);
}

export const entriesOf = <S extends Section>(boxId: number, section: S): Entry<S>[] => all('SELECT * FROM entries WHERE box_id = ? AND section = ? ORDER BY id', boxId, section).map(parse<S>);
// Those of all boxes, by the names of these.
export const entriesOfAll = <S extends Section>(section: S): Entry<S>[] =>
  all('SELECT e.* FROM entries e JOIN boxes b ON b.id = e.box_id WHERE e.section = ? ORDER BY b.name COLLATE NOCASE, e.id', section).map(parse<S>);

// What those of a section say, by their names, as the box has written it.
export const writtenIn = (boxId: number, section: Section): Record<string, unknown> =>
  Object.fromEntries(all<{ name: string; says: string }>('SELECT name, says FROM entries WHERE box_id = ? AND section = ? AND says IS NOT NULL', boxId, section).map(({ name, says }) => [name, JSON.parse(says)]));

// Changes a part of what the hub knows of an entry.
export function keepState<S extends Section>(section: S, id: number, change: Partial<State[S]>): void {
  const row = get<{ state: string }>('SELECT state FROM entries WHERE id = ? AND section = ?', id, section);
  if (row) run('UPDATE entries SET state = ? WHERE id = ?', JSON.stringify({ ...JSON.parse(row.state), ...change }), id);
}
