// The files of a box as the hub looks at them from outside (CH-3). A box can put a link in any place, which
// would lead the hub to what the box itself cannot see. So every folder on the way is opened by itself and
// must be one, and nothing here follows a link, neither to read nor to write or delete.
import fs from 'node:fs';
import path from 'node:path';
import { FOLDERS, MAIL, boxData } from './places.ts';
import { dataFolder } from './containers.ts';

const { O_RDONLY, O_DIRECTORY, O_NOFOLLOW, O_NONBLOCK, O_CREAT, O_EXCL, O_WRONLY } = fs.constants;

// Where a path as Claude or a page names it lies: the folder of the box that holds it, and the way from
// there. Undefined when it is in none of them.
export function placeOf(name: string): { top: string; parts: string[] } | undefined {
  try { name = decodeURI(name); } catch { /* It is not written like a link. */ }
  const whole = path.posix.resolve(FOLDERS.files, name.replace(/^~(?=\/)/, FOLDERS.home));
  if (whole.includes('\0')) return undefined;
  for (const [top, folder] of Object.entries({ ...FOLDERS, mail: MAIL })) {
    if (whole === folder || whole.startsWith(`${folder}/`)) return { top, parts: whole.slice(folder.length).split('/').filter(Boolean) };
  }
  return undefined;
}

// Runs `work` with the address of a folder that is held open. `make` makes the folders that are missing.
export function within<T>(boxId: number, top: string, parts: string[], work: (at: string) => T, make = false): T {
  let fd = fs.openSync(path.join(dataFolder(boxData(boxId)), top), O_RDONLY | O_DIRECTORY | O_NOFOLLOW);
  try {
    for (const part of parts) {
      const at = `/proc/self/fd/${fd}/${part}`;
      if (make) try { fs.mkdirSync(at, 0o777); fs.chmodSync(at, 0o777); } catch (e: any) { if (e.code !== 'EEXIST') throw e; }
      const next = fs.openSync(at, O_RDONLY | O_DIRECTORY | O_NOFOLLOW);
      fs.closeSync(fd);
      fd = next;
    }
    return work(`/proc/self/fd/${fd}`);
  } finally {
    fs.closeSync(fd);
  }
}

const gone = Object.assign(new Error('There is no such file.'), { code: 'ENOENT' });

// Opens a file to be read. Whoever asked closes it.
export function openFile(boxId: number, name: string): { fd: number; size: number } {
  const place = placeOf(name);
  const file = place?.parts.pop();
  if (!place || !file) throw gone;
  return within(boxId, place.top, place.parts, (folder) => {
    const fd = fs.openSync(`${folder}/${file}`, O_RDONLY | O_NOFOLLOW | O_NONBLOCK);
    const its = fs.fstatSync(fd);
    if (its.isFile()) return { fd, size: its.size };
    fs.closeSync(fd);
    throw gone;
  });
}

// The text of a file, or undefined when there is none; of a longer one than `most` only its end, or how it begins.
export function readText(boxId: number, name: string, most = Infinity, isStart = false): string | undefined {
  let file: ReturnType<typeof openFile>;
  try { file = openFile(boxId, name); } catch { return undefined; }
  try {
    if (file.size <= most) return fs.readFileSync(file.fd, 'utf8');
    const read = Buffer.alloc(most);
    return read.toString('utf8', 0, fs.readSync(file.fd, read, 0, most, isStart ? 0 : file.size - most));
  } finally {
    fs.closeSync(file.fd);
  }
}

export function isFile(boxId: number, name: string): boolean {
  const place = placeOf(name);
  const file = place?.parts.pop();
  if (!place || !file) return false;
  try { return within(boxId, place.top, place.parts, (folder) => fs.lstatSync(`${folder}/${file}`).isFile()); } catch { return false; }
}

// What is in a folder. A link is neither a file nor a folder here.
export function listFolder(boxId: number, name: string): { name: string; isFolder: boolean }[] {
  const place = placeOf(name);
  if (!place) return [];
  return within(boxId, place.top, place.parts, (folder) => fs.readdirSync(folder, { withFileTypes: true })
    .filter((entry) => entry.isFile() || entry.isDirectory()).map((entry) => ({ name: entry.name, isFolder: entry.isDirectory() })));
}

// Makes a new file, with the folders on the way to it, and returns what is written into it.
export function newFile(boxId: number, name: string): fs.WriteStream {
  const place = placeOf(name)!;
  const file = place.parts.pop()!;
  const fd = within(boxId, place.top, place.parts, (folder) => fs.openSync(`${folder}/${file}`, O_CREAT | O_EXCL | O_WRONLY | O_NOFOLLOW, 0o666), true);
  // Whatever user the box has must be able to change it.
  fs.fchmodSync(fd, 0o666);
  return fs.createWriteStream('', { fd });
}

// Deletes a file, or a folder with everything in it.
export function removeAt(boxId: number, name: string): void {
  const place = placeOf(name);
  const its = place?.parts.pop();
  if (!place || !its) return;
  try { within(boxId, place.top, place.parts, (folder) => fs.rmSync(`${folder}/${its}`, { recursive: true, force: true })); } catch (e: any) { if (e.code !== 'ENOENT') throw e; }
}
