// The versions of what a box offers others (OF-4, OF-6), and whether its folder says something that is not published.
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { isDeepStrictEqual, promisify } from 'node:util';
import { BOX_FILE, FILE_MAX, SECTIONS, understandFile, type BoxFile } from './box-file.ts';
import { openFile, within } from './box-files.ts';
import { dataFolder } from './containers.ts';
import { getBox } from './db.ts';
import { writtenIn } from './entries.ts';
import { FOLDERS, boxData } from './places.ts';

// ---------- versions ----------

// Each is a folder with its number: the programs as they were then, and what the box offered with them. The tasks are in
// none, because nobody else relies on them: a reminder is no new version of what others use.
export type Offers = Pick<BoxFile, 'slots' | 'webhooks' | 'pages'>;
export const publishedIn = (boxId: number, version: number | string = '') => path.posix.join(boxData(boxId), 'published', String(version));
const offersIn = (boxId: number, version: number) => path.join(dataFolder(publishedIn(boxId, version)), 'offers.json');

export const versionsOf = (boxId: number): number[] => {
  const folder = dataFolder(publishedIn(boxId));
  return fs.existsSync(folder) ? fs.readdirSync(folder).map(Number).filter((n) => n > 0).sort((a, b) => a - b) : [];
};
export const keepOffers = (boxId: number, version: number, { slots, webhooks, pages }: Offers) => fs.writeFileSync(offersIn(boxId, version), JSON.stringify({ slots, webhooks, pages }));
export const offersOf = (boxId: number, version: number): Offers => ({ pages: {}, ...JSON.parse(fs.readFileSync(offersIn(boxId, version), 'utf8')) });
export const madeAt = (boxId: number, version: number): number => Math.round(fs.statSync(offersIn(boxId, version)).mtimeMs);

// The programs of what a box offers now, as a sub-folder of the hub's data, if it has any.
export function programsOf(boxId: number): string | undefined {
  const version = getBox(boxId)?.published;
  const folder = version && path.posix.join(publishedIn(boxId, version), 'programs');
  // Docker would follow a link out of the hub's data.
  return folder && fs.lstatSync(dataFolder(folder), { throwIfNoEntry: false })?.isDirectory() ? folder : undefined;
}

// Whether the programs in the folder of a box are still those that it has published.
export async function hasSamePrograms(boxId: number): Promise<boolean> {
  const [now, then] = [path.join(dataFolder(boxData(boxId)), 'files', 'programs'), programsOf(boxId)];
  const isThere = !!fs.lstatSync(now, { throwIfNoEntry: false });
  if (!isThere || !then) return !isThere && !then;
  const run = promisify(execFile);
  const listed = async (cwd: string) => (await run('find', ['.', '-printf', '%P %y %m %l\\n'], { cwd, maxBuffer: 64 * 1024 * 1024 })).stdout.split('\n').sort().join('\n');
  try {
    const [a, b] = await Promise.all([now, dataFolder(then)].map(listed));
    if (a === b) return !!await run('diff', ['-rq', '--no-dereference', now, dataFolder(then)]);
  } catch { /* They differ, or cannot be compared. */ }
  return false;
}

// ---------- the file in the folder of the box ----------

export const HERE = `${FOLDERS.files}/${BOX_FILE}`;

// The text of the file, or why it cannot be read. Without one the box offers nothing.
export function readFile(boxId: number): { text: string; exists: boolean; reason?: string } {
  try {
    const { fd, size } = openFile(boxId, HERE);
    try {
      if (size > FILE_MAX) throw new Error(`it is longer than ${FILE_MAX / 1024} KB`);
      return { text: fs.readFileSync(fd, 'utf8'), exists: true };
    } finally {
      fs.closeSync(fd);
    }
  } catch (e: any) {
    if (e.code === 'ENOENT') return { text: '', exists: false };
    return { text: '', exists: true, reason: e.code === 'ELOOP' ? 'it is a link' : e.code ? `it cannot be read (${e.code})` : e.message };
  }
}

// Whether what the file says is what holds.
export const isInForce = (boxId: number, file: BoxFile): boolean => !file.wrong.length && SECTIONS.every((section) => isDeepStrictEqual(file[section], writtenIn(boxId, section)));

// How many files of the programs are looked at to see whether one has changed. Packages come and go with a file
// that names them.
const LOOK_AT = 2000;
const PACKAGES = ['node_modules', '.venv'];

// Whether something was changed after `since` that is not published (OF-5).
export function isBehind(boxId: number, since: number): boolean {
  if (changedAt(boxId, [BOX_FILE]) > since && !isInForce(boxId, understandFile(readFile(boxId).text))) return true;
  const { published_at } = getBox(boxId)!;
  if (!published_at) return false;
  const after = Math.max(since, published_at);
  let seen = 0;
  const isNewer = (folder: string[]): boolean => {
    const entries = within(boxId, 'files', folder, (at) => fs.readdirSync(at, { withFileTypes: true }));
    return entries.some((entry) => ++seen < LOOK_AT && (entry.isFile() ? changedAt(boxId, [...folder, entry.name]) > after : entry.isDirectory() && !PACKAGES.includes(entry.name) && isNewer([...folder, entry.name])));
  };
  try { return isNewer(['programs']); } catch { return false; }
}
function changedAt(boxId: number, file: string[]): number {
  try { return within(boxId, 'files', file.slice(0, -1), (at) => fs.lstatSync(`${at}/${file.at(-1)}`).mtimeMs); } catch { return 0; }
}
