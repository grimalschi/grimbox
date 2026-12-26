// Boxes (section 5): a folder with everything that belongs to one piece of work, and a container in which Claude
// Code works in it, under gVisor. Here are its folders, what its container is made from, and what starts the
// container when there is something to do in it and lets it sleep again.
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import * as docker from './docker.ts';
import { Sleeper, Sleepers, asRoot, dataFolder, ensureImage, lend, removeImagesOf, requireGvisor, requireRooms, startContainer, stopContainer, unlessStopped, type ContainerSpec, type Running, type SleepState } from './containers.ts';
import { all, getBox, run, type Box, type FileEntry } from './db.ts';
import { mask, secretsOf } from './mask.ts';
import { imageOf } from './images.ts';
import { BUSYBOX, FOLDERS, LENT, NOBODY_SPECIAL, PUBLISHED, SYSTEM, boxData, ofBox, runsOf } from './places.ts';
import { fillSystem, keptToList, mailFolder } from './system.ts';
import { publishedIn } from './versions.ts';

const filesIn = (folder: string): FileEntry[] => fs.readdirSync(folder, { withFileTypes: true }).filter((it) => it.isFile())
  .map(({ name }) => ({ path: name, content: fs.readFileSync(path.join(folder, name), 'utf8') }));

// ---------- the folders (BX-1, BX-2) ----------

// Whatever user a container has must be able to change what is in its folders. A program stays one.
function openFolder(folder: string): void {
  for (const entry of fs.readdirSync(folder, { recursive: true, withFileTypes: true })) {
    const file = path.join(entry.parentPath, entry.name);
    if (!entry.isSymbolicLink()) fs.chmodSync(file, fs.statSync(file).mode | (entry.isDirectory() ? 0o777 : 0o666));
  }
}

// Puts there what a new box begins with. From then on it belongs to the box.
export function fillFolders(boxId: number): void {
  const data = dataFolder(boxData(boxId));
  if (fs.existsSync(data)) throw new Error(`${data} exists already and may belong to another box.`);
  try {
    for (const name of Object.keys(FOLDERS)) fs.cpSync(path.join(ofBox, name), path.join(data, name), { recursive: true, verbatimSymlinks: true });
    openFolder(data);
  } catch (e) {
    fs.rmSync(data, { recursive: true, force: true });
    throw e;
  }
}

// ---------- what its container is made from (BX-4, BX-5) ----------

const lent = (stopped?: AbortSignal) => unlessStopped(lend({ files: filesIn(path.join(ofBox, 'lent')), owner: 'lent' }, LENT), stopped);

// What all containers that are made for a box have in common.
export async function basisOf(box: Box, stopped?: AbortSignal): Promise<Pick<ContainerSpec, 'image' | 'lent' | 'guest' | 'env'>> {
  await requireGvisor();
  if (box.sites) requireRooms();
  const [image, volume] = await Promise.all([ensureImage(imageOf(box), stopped), lent(stopped)]);
  stopped?.throwIfAborted();
  const { env, guest } = keptToList(box);
  return {
    image, lent: { [LENT]: volume }, guest,
    env: [
      `HOME=${FOLDERS.home}`, ...box.env.map((e) => `${e.name}=${e.value}`), ...env,
      ...(box.container === 'own' ? [`SHELL=${LENT}/bin/bash`] : []), `PATH=${SYSTEM}:${LENT}/bin:${await docker.pathOf(image)}:${LENT}/more`,
    ],
  };
}

// A container with nothing of a box in it, for what the hub itself has Claude Code do.
export async function plainContainer(stopped?: AbortSignal): Promise<Pick<ContainerSpec, 'image' | 'lent' | 'env'>> {
  await requireGvisor();
  const [image, volume] = await Promise.all([ensureImage(imageOf({ id: 0, container: 'standard', files: [] }), stopped), lent(stopped)]);
  return { image, lent: { [LENT]: volume }, env: [`PATH=${LENT}/bin:${await docker.pathOf(image)}:${LENT}/more`] };
}

// At its start the hub makes ready what the next start of a box needs, which can take minutes after an update,
// and removes what earlier versions had.
export async function prepareContainers(): Promise<void> {
  const used = all<{ id: number }>('SELECT id FROM boxes').map(({ id }) => imageOf(getBox(id)!));
  if (used.length) await lent();
  // One of the admin's own that lies on one of these is built anew after an update too. When that fails, its box says so.
  for (const image of used) if (!image.bases) await ensureImage(image); else if (image.bases.length) await ensureImage(image).catch(() => {});
  for (const container of ['standard', 'browser'] as const) {
    const image = imageOf({ id: 0, container, files: [] });
    await removeImagesOf(image.owner, image);
  }
}

// ---------- the runner ----------

// At the first start the folder of the box comes under git, so that every change can be taken back.
const UNDER_GIT = `command -v git >/dev/null || exit 0
rm -f .git/*.lock
git init --quiet && git add --all && git commit --quiet --message 'The box as it was created'`;

// A browser that is closed keeps its sign-ins (BR-1).
const CLOSE_BROWSER = 'command -v agent-browser >/dev/null && timeout 5 agent-browser close';

let made = 0;
export const nextRun = () => ++made;

// Deletes a folder in the data of a box. Some of it may belong to the kernel, or to whoever a container ran as.
export async function discard(boxId: number, sub: string): Promise<void> {
  const failed = await fs.promises.rm(dataFolder(sub), { recursive: true, force: true }).then(() => undefined, (e) => e);
  const box = getBox(boxId);
  if (failed && box) await inData(box, path.posix.dirname(sub), ['rm', '-rf', path.posix.basename(sub)]).catch((e) => console.error(`The folder ${dataFolder(sub)} has to be deleted by hand: ${e.message}`));
}

// Runs a command as root in a folder of the data of a box, for a hub that is not root itself.
async function inData(box: Box, sub: string, command: string[]): Promise<void> {
  const { image, lent } = await basisOf({ ...box, sites: null });
  await asRoot(image, sub, [BUSYBOX, ...command], lent);
}

// At start the hub deletes what the runs of an earlier one have left.
export async function removeOldRuns(): Promise<void> {
  for (const { id } of all<{ id: number }>('SELECT id FROM boxes')) if (fs.existsSync(dataFolder(runsOf(id)))) await discard(id, runsOf(id));
}

// Something that runs for a box, in its container or beside it: how it is ended, and when nothing is left of it.
export type Ending = { end: () => void; gone: Promise<unknown>; isInside?: boolean };

class BoxRunner {
  readonly id: number;
  // Its chats, once somebody has looked at them. They work while nobody calls (BX-9), and are saved before it sleeps.
  chats: { readonly isAtWork: boolean; sleep: () => Promise<void> } | undefined;
  // What runs for the box at this moment, in its container and beside it.
  readonly runs = new Set<Ending>();
  // Whoever works in the container, as user and group.
  user = NOBODY_SPECIAL;
  // Nothing more is started for a box that is being removed.
  isLeaving = false;
  private readonly sleeper: Sleeper<Running>;
  // A copy of the folders of the box that is right for as long as it sleeps, and how many use each copy.
  private copied: string | undefined;
  private copying: Promise<string> | undefined;
  private wanting = 0;
  private readonly users = new Map<string, number>();

  constructor(id: number) {
    this.id = id;
    this.sleeper = new Sleeper<Running>({
      open: (stopped) => this.open(stopped),
      close: (running) => this.close(running),
      idleSeconds: () => getBox(id)?.idle_s ?? 0,
      busy: async () => !!this.chats?.isAtWork,
    });
  }

  get state(): SleepState {
    return this.sleeper.state;
  }

  // Its container, if it runs. To look for it is no use of the box.
  get container(): string | undefined {
    return this.sleeper.current?.id;
  }

  // Runs `work` with the container of the box, which stays awake for as long as that takes. A start that has
  // failed is not repeated by whoever happens to come (BX-8).
  withContainer<T>(work: (id: string) => Promise<T>): Promise<T> {
    if (this.state === 'asleep' && getBox(this.id)?.error) return Promise.reject(new Error('The box could not be started. Its page says why.'));
    return this.sleeper.use((running) => work(running.id));
  }

  // A sign that the box is used, which has no beginning and end of its own.
  touch(): void {
    this.sleeper.touch();
  }

  start(): Promise<void> {
    return this.sleeper.start();
  }

  stop(): Promise<void> {
    return this.sleeper.stop();
  }

  // Stops everything that runs for the box and changes what defines it: nothing is started before that is done.
  async change(fn: () => void): Promise<void> {
    await this.endRuns();
    return this.sleeper.instead(async () => fn());
  }

  // Nothing runs for it any more, and what belongs to others in its folders goes too.
  async remove(): Promise<void> {
    this.isLeaving = true;
    await this.endRuns();
    await this.sleeper.remove();
    await discard(this.id, boxData(this.id));
  }

  private async endRuns(isWanted: (run: Ending) => boolean = () => true): Promise<void> {
    const runs = [...this.runs].filter(isWanted);
    for (const { end } of runs) end();
    await Promise.all(runs.map(({ gone }) => gone));
  }

  private async open(stopped: AbortSignal): Promise<Running> {
    // The box may change its folders from now on.
    const old = this.copied;
    this.copied = undefined;
    if (old && !this.wanting && !this.users.get(old)) void discard(this.id, old);
    let running: Running | undefined;
    const box = getBox(this.id);
    if (!box) throw new Error('The box no longer exists.');
    try {
      fs.mkdirSync(dataFolder(publishedIn(box.id)), { recursive: true });
      running = await startContainer({
        ...(await basisOf(box, stopped)),
        name: `box-${box.id}`, command: [BUSYBOX, 'sleep', 'infinity'], workdir: FOLDERS.files,
        folders: Object.fromEntries(Object.entries(FOLDERS).map(([name, target]) => [target, `${boxData(box.id)}/${name}`])),
        readOnly: { [SYSTEM]: await fillSystem(box), [PUBLISHED]: publishedIn(box.id), ...mailFolder(box.id) },
      });
      const started = running;
      // The container ended on its own: clean up.
      running.stream.on('close', () => this.sleeper.lost(started)).on('error', () => {}).resume();
      this.user = box.container === 'own' ? await whoWorks(running.id) : NOBODY_SPECIAL;
      if (!fs.lstatSync(path.join(dataFolder(boxData(box.id)), 'files', '.git'), { throwIfNoEntry: false })) await docker.finished(await this.exec(running.id, UNDER_GIT), 30_000);
      stopped.throwIfAborted();
      run('UPDATE boxes SET error = NULL WHERE id = ?', box.id);
      return running;
    } catch (e: any) {
      if (running) await stopContainer(running.id, 0).catch(() => {});
      // That it was stopped meanwhile is not a failure of its own, which would be kept.
      if (stopped.aborted) throw stopped.reason;
      const reason = mask(e.message, secretsOf(box)).slice(-4000);
      run('UPDATE boxes SET error = ? WHERE id = ?', reason, box.id);
      throw new Error(reason);
    }
  }

  private exec(container: string, script: string) {
    return docker.execInContainer(container, [BUSYBOX, 'sh', '-c', script], { user: this.user, workdir: FOLDERS.files });
  }

  // Everything in it is given the time to end first, Claude Code above all, which saves its chats then.
  private async close(running: Running): Promise<void> {
    await this.chats?.sleep();
    await this.endRuns(({ isInside }) => !!isInside);
    if (getBox(this.id)?.container !== 'standard') await this.exec(running.id, CLOSE_BROWSER).then((exec) => docker.finished(exec, 6000)).catch(() => { /* It has ended by itself. */ });
    await stopContainer(running.id, 1).catch((e) => console.error(`Could not stop the container of box ${this.id}: ${e.message}`));
  }

  // ---------- copies of its folders ----------

  // Runs `work` with a copy of the folders of the box as they are at this moment, which nobody changes (SL-3). A
  // box that sleeps is copied once. One that is awake is held still meanwhile, so that no file is caught half
  // written and no link is put in the place of a folder.
  async withCopy<T>(work: (copy: string) => Promise<T>): Promise<T> {
    let copy: string;
    this.wanting++;
    try {
      this.copying ??= this.sleeper.undisturbed((running) => this.copy(running)).finally(() => { this.copying = undefined; });
      copy = await this.copying;
      this.users.set(copy, (this.users.get(copy) ?? 0) + 1);
    } finally {
      this.wanting--;
    }
    try {
      return await work(copy);
    } finally {
      const left = this.users.get(copy)! - 1;
      if (left) this.users.set(copy, left);
      else {
        this.users.delete(copy);
        if (copy !== this.copied) void discard(this.id, copy);
      }
    }
  }

  private async copy(running: Running | undefined): Promise<string> {
    if (this.copied) return this.copied;
    const copy = `${runsOf(this.id)}/copy-${nextRun()}`;
    fs.mkdirSync(dataFolder(copy), { recursive: true });
    try {
      await this.held(running, () => copyFolders(this.id, Object.keys(FOLDERS), copy));
    } catch (e) {
      await discard(this.id, copy);
      throw e;
    }
    if (!running) this.copied = copy;
    return copy;
  }

  // Copies the folder with the programs of the box, if it has one, into the sub-folder `to` of the hub's data.
  async copyPrograms(to: string, mostMb: number): Promise<void> {
    const cwd = path.join(dataFolder(boxData(this.id)), 'files');
    // What belongs to others and cannot be read is not counted.
    const { stdout } = await promisify(execFile)('du', ['-sm', 'programs'], { cwd }).catch((e) => ({ stdout: String(e.stdout ?? '') }));
    if (parseInt(stdout) > mostMb) throw new Error(`the folder programs has more than ${mostMb} MB`);
    await this.sleeper.undisturbed((running) => this.held(running, () => copyFolders(this.id, ['files/programs'], to)));
  }

  private async held<T>(running: Running | undefined, work: () => Promise<T>): Promise<T> {
    if (!running) return work();
    await docker.pauseContainer(running.id);
    try { return await work(); } finally { await docker.unpauseContainer(running.id); }
  }
}

// Who works in a container that is made from an image of the admin's own: whoever its Dockerfile names. An image
// can have next to nothing in it, not even a place for what is thrown away.
async function whoWorks(container: string): Promise<string> {
  await docker.finished(await docker.execInContainer(container, [BUSYBOX, 'mkdir', '-p', '-m', '1777', '/tmp'], { user: '0' }), 10_000);
  const said = await docker.finished(await docker.execInContainer(container, [BUSYBOX, 'sh', '-c', 'id -u; id -g']), 10_000);
  const [, user, group] = /^([1-9]\d*)\s+(\d+)$/.exec(said.trim()) ?? [];
  return user ? `${user}:${group}` : NOBODY_SPECIAL;
}

// Copies some of the folders of a box into the sub-folder `to` of the hub's data, with everything in them as it
// is, links as links.
async function copyFolders(boxId: number, folders: string[], to: string): Promise<void> {
  const data = boxData(boxId);
  const cwd = dataFolder(data);
  const there = folders.filter((folder) => fs.existsSync(path.join(cwd, folder)));
  if (!there.length) return;
  const what = [...there, path.posix.relative(data, to)];
  const run = promisify(execFile);
  // A hub that is not root can neither read all that belongs to others nor make a copy that is theirs.
  const uid = process.getuid!();
  if (uid && (await run('find', [...there, '!', '-uid', String(uid), '-print', '-quit'], { cwd })).stdout) await inData(getBox(boxId)!, data, ['cp', '-a', ...what]);
  else await run('cp', ['-a', '--reflink=auto', ...what], { cwd });
}

// The runner of each box.
export const boxRunners = new Sleepers((boxId) => new BoxRunner(boxId));
