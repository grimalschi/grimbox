// The agents in their folders: what is seen of them, and where something goes that is moved.
import type { Point } from '@/lib/drag.ts';

export type Entry = { kind: 'agent' | 'folder'; id: number; name: string; holds?: Entry[] };
// A row of the list. `parent` is the row of the folder it stands in. An open folder that holds nothing has
// a row without an entry below it.
export type Row = { key: string; entry?: Entry; parent?: Row; index: number; depth: number; isLast: boolean };
// Without an index it comes last there.
export type Move = { entry: Entry; folder: number | null; index?: number };
// Where something would go, and how the list shows it: with a line above or below a row, which begins
// where the rows of that depth do, or on the folder that takes it in.
export type Place = Omit<Move, 'entry'> & { row: string; edge: 'above' | 'below' | 'in'; depth: number };

export const INDENT = 16;

export const keyOf = ({ kind, id }: Entry) => `${kind}-${id}`;
export const isSame = (a: Entry, b: Entry) => keyOf(a) === keyOf(b);
export const isIn = (entry: Entry, folder: Entry): boolean => !!folder.holds?.some((it) => isSame(it, entry) || isIn(entry, it));

export function rowsOf(entries: Entry[], isOpen: (folder: Entry) => boolean, parent?: Row): Row[] {
  const depth = parent ? parent.depth + 1 : 0;
  return entries.flatMap((entry, index) => {
    const row: Row = { key: keyOf(entry), entry, parent, index, depth, isLast: index === entries.length - 1 };
    if (!entry.holds || !isOpen(entry)) return [row];
    return [row, ...(entry.holds.length ? rowsOf(entry.holds, isOpen, row) : [{ key: `${row.key}-empty`, parent: row, index: 0, depth: depth + 1, isLast: true }])];
  });
}

const allOf = (entries: Entry[]): Entry[] => entries.flatMap((it) => [it, ...allOf(it.holds ?? [])]);

// The same with one entry elsewhere, as it is now: what it holds can have changed since it was moved.
export function moved(entries: Entry[], { entry, folder, index }: Move): Entry[] {
  const now = allOf(entries).find((it) => isSame(it, entry));
  const within = (list: Entry[], at: number | null): Entry[] => {
    const others = list.filter((it) => it !== now).map((it) => (it.holds ? { ...it, holds: within(it.holds, it.id) } : it));
    return now && at === folder ? others.toSpliced(index ?? others.length, 0, now) : others;
  };
  return within(entries, null);
}

// Where the row with this key goes if it is let go at a point, unless that changes nothing. The elements are those of
// the rows. The middle of a folder takes it in; an open one has no place below it, because there its first row is.
export function placeAt(list: HTMLElement, elements: Element[], rows: Row[], heldKey: string, { x, y }: Point): Place | undefined {
  const { left, right } = list.getBoundingClientRect();
  const held = rows.find(({ key }) => key === heldKey);
  if (!held || x < left - INDENT || x > right + INDENT) return undefined;
  const boxes = elements.map((element) => element.getBoundingClientRect());
  const found = boxes.findIndex(({ bottom }) => y < bottom);
  const isBelowAll = found < 0;
  let row = rows.at(found)!;
  const { key } = row;
  const part = (y - boxes.at(found)!.top) / boxes.at(found)!.height;
  const isOpen = rows.some(({ parent }) => parent === row);

  const folder = !row.entry ? row.parent : row.entry.holds && part >= 0.25 && part < (isOpen ? 1 : 0.75) ? row : undefined;
  if (folder && !isBelowAll) {
    return folder.key === held.key || folder.key === held.parent?.key ? undefined : { folder: folder.entry!.id, row: folder.key, edge: 'in', depth: folder.depth };
  }
  const isAbove = part < (row.entry?.holds ? 0.25 : 0.5);
  // Below the last row of a folder the pointer goes out of the folder to the left.
  const depth = isBelowAll ? 0 : (x - left) / INDENT - 1;
  if (!isAbove) while (row.parent && row.isLast && row.depth > depth) row = row.parent;
  let index = isAbove ? row.index : row.index + 1;
  if (row.parent?.key === held.parent?.key) {
    if (index === held.index || index === held.index + 1) return undefined;
    // It does not count where it was.
    if (index > held.index) index--;
  }
  return { folder: row.parent?.entry!.id ?? null, index, row: key, edge: isAbove ? 'above' : 'below', depth: row.depth };
}
