// Operations on the folders in which the admin keeps the hosted agents, and on what stands where in them (HA-32).
import { all, get, run, tx } from '../db.ts';
import { existingAgent } from './agents.ts';
import { operation, conflict, id, invalid, missing, text } from './registry.ts';

type Entry = { kind: 'agent' | 'folder'; id: number; name: string; holds?: Entry[] };
type Folder = { id: number; name: string; folder_id: number | null };

function existingFolder(folderId: number): Folder {
  const folder = get<Folder>('SELECT id, name, folder_id FROM folders WHERE id = ?', folderId);
  if (!folder) throw missing('There is no such folder.');
  return folder;
}

// What stands in a folder, or in none with null, in its order. What nobody has moved comes last, by its name.
function inFolder(folderId: number | null): Entry[] {
  return all<Entry>(`
    SELECT kind, id, name FROM (
      SELECT 'folder' AS kind, id, name, folder_id, position FROM folders UNION ALL SELECT 'agent', id, name, folder_id, position FROM agents
    ) WHERE folder_id IS ? ORDER BY position IS NULL, position, name COLLATE NOCASE`, folderId)
    .map((entry) => (entry.kind === 'folder' ? { ...entry, holds: inFolder(entry.id) } : entry));
}

function arrange(folderId: number | null, entries: Pick<Entry, 'kind' | 'id'>[]): void {
  for (const [position, { kind, id }] of entries.entries()) run(`UPDATE ${kind}s SET folder_id = ?, position = ? WHERE id = ?`, folderId, position, id);
}

function put(kind: Entry['kind'], entryId: number, folderId: number | null, position = Infinity): void {
  for (let at = folderId; at !== null; at = existingFolder(at).folder_id) {
    if (kind === 'folder' && at === entryId) throw conflict('A folder cannot be put into itself.');
  }
  const others = inFolder(folderId).filter((it) => it.kind !== kind || it.id !== entryId);
  tx(() => arrange(folderId, others.toSpliced(position, 0, { kind, id: entryId, name: '' })));
}

const named = (name: string) => {
  if (!name.trim()) throw invalid('The folder needs a name.');
  return name.trim();
};

const place = {
  folder_id: { type: ['integer', 'null'], description: 'The folder it is put into; null: none, it stands beside the outermost folders' },
  position: { type: 'integer', minimum: 0, description: 'Its place among the agents and folders there, 0 for the first; the last when not given' },
};

operation({
  name: 'folder_list',
  description: 'Lists the hosted agents as the admin has arranged them: in folders, which can hold folders too, each with what it holds, in the order of the web interface. Agents that nobody has moved come last. These folders are for keeping order only: nothing about an agent depends on them, and they are not the folder in which an agent works.',
  input: {},
  run: () => inFolder(null),
});

operation({
  name: 'folder_create',
  description: 'Creates a folder for hosted agents, which agent_move and folder_move put into it.',
  input: { name: text('What it is called'), ...place },
  required: ['name'],
  run: (b) => {
    const [name, within] = [named(b.name), b.folder_id ?? null];
    if (within !== null) existingFolder(within);
    const created = run('INSERT INTO folders (name) VALUES (?)', name).id;
    put('folder', created, within, b.position);
    return { id: created };
  },
});

operation({
  name: 'folder_rename',
  description: 'Renames a folder of hosted agents.',
  input: { id, name: text('The new name') },
  required: ['id', 'name'],
  run: (b) => { run('UPDATE folders SET name = ? WHERE id = ?', named(b.name), existingFolder(b.id).id); },
});

operation({
  name: 'folder_move',
  description: 'Puts a folder of hosted agents, with everything in it, into another folder or to another place in the one it is in.',
  input: { id, ...place },
  required: ['id', 'folder_id'],
  run: (b) => put('folder', existingFolder(b.id).id, b.folder_id, b.position),
});

operation({
  name: 'folder_remove',
  description: 'Removes a folder of hosted agents. What it holds stays and takes its place.',
  input: { id },
  required: ['id'],
  run: (b) => {
    const { id, folder_id } = existingFolder(b.id);
    const beside = inFolder(folder_id);
    const at = beside.findIndex((it) => it.kind === 'folder' && it.id === id);
    tx(() => {
      arrange(folder_id, beside.toSpliced(at, 1, ...beside[at].holds!));
      run('DELETE FROM folders WHERE id = ?', id);
    });
  },
});

operation({
  name: 'agent_move',
  description: 'Puts a hosted agent into a folder or to another place in the one it is in. The agent itself notices nothing.',
  input: { id, ...place },
  required: ['id', 'folder_id'],
  run: (b) => put('agent', existingAgent(b.id).id, b.folder_id, b.position),
});
