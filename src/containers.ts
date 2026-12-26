// The container layer (C-7, section 16): images, containers, their data folders, and sleeping until used. It
// knows nothing about MCP, chats or slots.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import type { Duplex } from 'node:stream';
import { setTimeout as wait } from 'node:timers/promises';
import * as docker from './docker.ts';
import { config } from './config.ts';
import type { FileEntry } from './db.ts';

// The label by which the hub recognises what it started (RUN-7, RUN-8).
const LABEL = 'grimbox.hub';

// ---------- where the hub itself runs (DEP-2, DEP-4) ----------

// Set when the hub runs in a container: where its data is for the Docker daemon, and whether it has a network of its own.
let place: { volume?: { name: string; base: string }; hostDir?: string; hasNetwork?: boolean } = {};

// Docker's default network. A container under gVisor has to be on it: on any other network Docker
// answers what a container asks about names in a way that needs the kernel gVisor replaces.
const DEFAULT_NETWORK = 'bridge';

// In a container the hub finds its own container to learn which volume holds its data and which
// network it is on. Run directly on a machine, there is nothing to find.
export async function locateHub(): Promise<void> {
  if (!fs.existsSync('/.dockerenv')) return;
  let me: any;
  try {
    me = await docker.inspectContainer(os.hostname());
  } catch (e: any) {
    throw new Error(`The hub runs in a container but cannot find it by its host name ${os.hostname()}: ${e.message}`);
  }
  const mount = (me.Mounts ?? [])
    .filter((m: any) => config.dataDir === m.Destination || config.dataDir.startsWith(`${m.Destination.replace(/\/+$/, '')}/`))
    .sort((a: any, b: any) => b.Destination.length - a.Destination.length)[0];
  if (!mount) throw new Error(`The data folder ${config.dataDir} must be a Docker volume or a folder of the host mounted into the hub's container.`);
  const inside = path.relative(mount.Destination, config.dataDir);
  place = { hostDir: path.join(mount.Source, inside) };
  if (mount.Type === 'volume') place.volume = { name: mount.Name, base: inside };
  const networks = Object.keys(me.NetworkSettings?.Networks ?? {});
  // On the network of the machine itself the hub reaches every container without being on its network.
  if (networks.includes('host')) return;
  place.hasNetwork = true;
  // The hub joins the default network at its start: Docker moves the ports a container publishes
  // when it joins one more network, and for that moment nobody would reach the hub.
  if (!networks.includes(DEFAULT_NETWORK)) {
    await docker.connectNetwork(DEFAULT_NETWORK, os.hostname())
      .catch((e) => console.error(`The hub could not join the network ${DEFAULT_NETWORK}, so it will not reach boxes: ${e.message}`));
  }
}

// The address at which a container on the default network, such as the one of a box,
// reaches what the hub listens on there: the address of the hub's own container, or the one
// that the machine has on this network.
export function addressForBoxes(): Promise<string> {
  return place.hasNetwork ? docker.containerAddress(os.hostname(), DEFAULT_NETWORK) : docker.gatewayAddress(DEFAULT_NETWORK);
}

// ---------- data folders (RUN-4, RUN-11) ----------

export function dataFolder(sub: string): string {
  return path.join(config.dataDir, sub);
}

// The mount that gives a container a sub-folder of the hub's data, and nothing else of it.
function dataMount(sub: string, target: string, readOnly = false): unknown {
  const dir = dataFolder(sub);
  if (!readOnly) {
    fs.mkdirSync(dir, { recursive: true });
    // Whatever user the image runs as must be able to write its own data.
    fs.chmodSync(dir, 0o777);
  }
  if (place.volume) {
    return { Type: 'volume', Source: place.volume.name, Target: target, ReadOnly: readOnly, VolumeOptions: { Subpath: path.posix.join(place.volume.base, sub) } };
  }
  return { Type: 'bind', Source: place.hostDir ? path.join(place.hostDir, sub) : dir, Target: target, ReadOnly: readOnly };
}

// The mount of a sub-folder that the container may change without changing it: what it writes goes
// to the sub-folder `changes`, and Docker lays the two on top of each other (overlayfs). The first
// has to stay as it is as long as the container runs.
export type Copy = { of: string; changes: string };
function copyMount({ of, changes }: Copy, target: string): unknown {
  for (const part of ['upper', 'work']) {
    const dir = path.join(dataFolder(changes), part);
    fs.mkdirSync(dir, { recursive: true });
    fs.chmodSync(dir, 0o777);
  }
  const at = (...parts: string[]) => path.join(place.hostDir ?? config.dataDir, ...parts);
  const o = `lowerdir=${at(of)},upperdir=${at(changes, 'upper')},workdir=${at(changes, 'work')}`;
  return { Type: 'volume', Target: target, VolumeOptions: { DriverConfig: { Name: 'local', Options: { type: 'overlay', device: 'overlay', o } } } };
}

// ---------- images (BX-4, RUN-6, RUN-8) ----------

// An image that is built from a list of files with a Dockerfile, as far as the stage `target` if that is given, and
// on others that have to be built first. `owner` is whose it is, for example "box-3".
export type Built = { files: FileEntry[]; owner: string; target?: string; bases?: Built[] };

// The name of the image built from these files; other files give another name.
export function builtImageName({ owner, files }: Built): string {
  const hash = crypto.createHash('sha256').update(JSON.stringify(files)).digest('hex').slice(0, 12);
  return `${config.dockerPrefix}${owner}:${hash}`;
}

// Builds the image if it is not there, and returns its name. `stopped` gives up waiting for it.
export async function ensureImage(source: Built, stopped?: AbortSignal): Promise<string> {
  const name = builtImageName(source);
  if (!(await docker.imageExists(name))) {
    if (!source.files.some((f) => f.path === 'Dockerfile')) throw new Error('The file list has no Dockerfile.');
    for (const base of source.bases ?? []) await ensureImage(base, stopped);
    await build(name, source, stopped);
  }
  return name;
}

// The builds that go on, by the name of the image. Who needs an image that is being built waits
// for the same build, which goes on as long as somebody waits for it.
const builds = new Map<string, { done: Promise<unknown>; waiting: number; end: AbortController }>();

async function build(name: string, { files, target }: Built, stopped?: AbortSignal): Promise<void> {
  let b = builds.get(name);
  if (!b) {
    const end = new AbortController();
    b = { done: docker.buildImage(files, name, target, end.signal), waiting: 0, end };
    builds.set(name, b);
  }
  b.waiting++;
  try {
    await unlessStopped(b.done, stopped);
  } finally {
    if (--b.waiting === 0) {
      builds.delete(name);
      b.end.abort(new Error('The build was given up.'));
    }
  }
}

// Waits for `work`, but no longer than until `stopped`.
export function unlessStopped<T>(work: Promise<T>, stopped?: AbortSignal): Promise<T> {
  if (!stopped) return work;
  return Promise.race([work, new Promise<never>((_, reject) => {
    if (stopped.aborted) reject(stopped.reason);
    else stopped.addEventListener('abort', () => reject(stopped.reason));
  })]);
}

// Removes all images of an owner, or those that it had before this one. One that somebody still uses stays.
export async function removeImagesOf(owner: string, but?: Built): Promise<void> {
  for (const image of await docker.imagesNamed(config.dockerPrefix + owner)) {
    if (!but || image !== builtImageName(but)) await docker.removeImage(image).catch((e) => console.error(`Could not remove the image ${image}: ${e.message}`));
  }
}

// ---------- programs for any container (BX-5) ----------

// Makes a volume that holds what an image has at the place `at`, and returns its name. Containers of other
// images are given it there. Docker fills a new volume with that when a container is made with it, which need
// not be started. The image is of no use any more then, and neither are the volumes of earlier versions.
const lending = new Map<string, Promise<string>>();
export function lend(built: Built, at: string): Promise<string> {
  const volume = builtImageName(built).replace(':', '-');
  let made = lending.get(volume);
  if (!made) {
    made = makeVolume(volume, built, at);
    lending.set(volume, made);
    made.catch(() => lending.delete(volume));
  }
  return made;
}

async function makeVolume(volume: string, built: Built, at: string): Promise<string> {
  const mine = await docker.volumesWith(`${LABEL}=${config.dockerPrefix}`);
  if (mine.includes(volume)) return volume;
  const image = await ensureImage(built);
  await docker.createVolume(volume, { [LABEL]: config.dockerPrefix });
  try {
    const id = await docker.createContainer(`${config.dockerPrefix}lend-${crypto.randomUUID()}`, {
      Image: image, Cmd: ['none'], Labels: { [LABEL]: config.dockerPrefix }, HostConfig: { Mounts: [{ Type: 'volume', Source: volume, Target: at }] },
    });
    await docker.removeContainer(id);
  } catch (e) {
    await docker.removeVolume(volume).catch(() => {});
    throw e;
  }
  await removeImagesOf(built.owner);
  // One that a container still uses goes the next time.
  for (const old of mine) if (old.startsWith(`${config.dockerPrefix}${built.owner}-`)) await docker.removeVolume(old).catch(() => {});
  return volume;
}

// ---------- containers (RUN-3, RUN-7, RUN-8, RUN-9) ----------

const lentMounts = (lent: Record<string, string> = {}) => Object.entries(lent).map(([target, volume]) => ({ Type: 'volume', Source: volume, Target: target, ReadOnly: true }));

export type ContainerSpec = {
  name: string;              // without the hub's prefix, for example "conn-12"
  image: string;
  env: string[];
  command: string[];
  workdir?: string;          // the one of the image when not given, like its user
  user?: string;
  folders: Record<string, string>; // sub-folders of the hub's data, by where the container sees them
  copies?: Record<string, Copy>;   // the same for those of which it gets a copy that is thrown away
  readOnly?: Record<string, string>; // the same for those it may only read, which are there already
  lent?: Record<string, string>;   // volumes from `lend`, by where the container sees them
  // Whoever started it talks to it over its input and output, with this through a terminal.
  isTerminal?: boolean;
  // Keeps it to the list of sites of this box (ST-2).
  guest?: Pick<Guest, 'boxId' | 'ways'>;
};

// What a container may take of the machine (RUN-9), and how long what runs in it is given to save its state when it is
// stopped, before it is killed (RUN-3).
const PROCESSORS = 2;
const MEMORY_GB = 4;
export const STOP_S = 10;

// The name under which Docker knows gVisor, which stands between every container and the kernel of the machine (BX-3).
const GVISOR = 'runsc';

// Fails when Docker cannot run a container under gVisor, with what to do about it.
export async function requireGvisor(): Promise<void> {
  if ((await docker.runtimes()).includes(GVISOR)) return;
  throw new Error('Boxes run under gVisor, and Docker on this machine does not know it. Install it (https://gvisor.dev/docs/user_guide/install/), add it to Docker with `sudo runsc install && sudo systemctl reload docker`, then start this again.');
}

// A started container, with its input and output.
export type Running = { id: string; stream: Duplex };

// What is started after the hub has begun to stop would be left behind.
let isStopping = false;
export function startNothingMore(): void {
  isStopping = true;
}

export async function startContainer(spec: ContainerSpec): Promise<Running> {
  if (isStopping) throw new Error('The hub is stopping.');
  const name = config.dockerPrefix + spec.name;
  const cfg: any = {
    Image: spec.image,
    Entrypoint: spec.command,
    Cmd: [],
    Env: spec.env,
    OpenStdin: true,
    // Its input ends when the hub says nothing more.
    StdinOnce: true,
    AttachStdin: true,
    AttachStdout: true,
    AttachStderr: true,
    Tty: !!spec.isTerminal,
    Labels: { [LABEL]: config.dockerPrefix },
    HostConfig: {
      Runtime: GVISOR,
      // Docker's filter of system calls is there for the kernel of the machine, which gVisor guards with filters of its
      // own. Inside it would keep the browser from having its sandbox (BR-1).
      SecurityOpt: ['seccomp=unconfined'],
      // An init process passes the stop signal on, so a program that does not handle it stops at once.
      Init: true,
      NanoCpus: PROCESSORS * 1_000_000_000,
      Memory: MEMORY_GB * 1024 * 1024 * 1024,
      // What a container prints without end must not fill the disk of the machine.
      LogConfig: { Type: 'json-file', Config: { 'max-size': '10m', 'max-file': '1' } },
      Mounts: [
        ...Object.entries(spec.folders).map(([target, sub]) => dataMount(sub, target)),
        ...Object.entries(spec.copies ?? {}).map(([target, copy]) => copyMount(copy, target)),
        ...Object.entries(spec.readOnly ?? {}).map(([target, sub]) => dataMount(sub, target, true)),
        ...lentMounts(spec.lent),
      ],
    },
  };
  if (spec.workdir) cfg.WorkingDir = spec.workdir;
  if (spec.user) cfg.User = spec.user;
  // A container of an interrupted run may still hold the name. One the hub did not start stays (RUN-8).
  const holder = await docker.inspectContainer(name).catch(() => undefined);
  if (holder) {
    if (holder.Config?.Labels?.[LABEL] !== config.dockerPrefix) throw new Error(`A container named ${name} exists that this hub did not start.`);
    await docker.removeContainer(name);
  }
  const room = spec.guest && await makeRoom(spec.name, spec.guest);
  if (room) {
    cfg.HostConfig.NetworkMode = room.network;
    cfg.HostConfig.Mounts.push({ Type: 'bind', Source: room.names, Target: '/etc/resolv.conf', ReadOnly: true });
    // Docker has a service for names of its own in the container. What it does not know it asks here.
    cfg.HostConfig.Dns = [room.address];
    // Without it nothing is sent to the machine itself past the hub.
    cfg.HostConfig.CapDrop = ['NET_RAW'];
  }
  let id: string | undefined;
  try {
    id = await docker.createContainer(name, cfg);
    if (room) rooms.set(id, room);
    const stream = await docker.attachContainer(id);
    await docker.startContainer(id);
    return { id, stream };
  } catch (e) {
    if (id) await docker.removeContainer(id);
    rooms.delete(id ?? '');
    await room?.end();
    throw e;
  }
}

// Stops the way Docker does: the image's stop signal, then a kill once the stop time has passed.
export async function stopContainer(id: string, stopSeconds: number): Promise<void> {
  const room = rooms.get(id);
  rooms.delete(id);
  room?.leave();
  try {
    await docker.stopContainer(id, stopSeconds);
    await docker.removeContainer(id);
  } finally {
    await room?.end();
  }
}

// At start the hub removes the containers an earlier run left behind, and their networks.
export async function removeLeftovers(): Promise<number> {
  const label = `${LABEL}=${config.dockerPrefix}`;
  const list = await docker.listContainers(label);
  for (const c of list) {
    // One that was being held still cannot be removed as it is.
    if (c.State === 'paused') await docker.unpauseContainer(c.Id).catch(() => {});
    await docker.removeContainer(c.Id);
  }
  for (const n of await docker.listNetworks(label)) await docker.removeNetwork(n.Id);
  fs.rmSync(dataFolder(ROOMS), { recursive: true, force: true });
  return list.length;
}

// Runs a command as root in a container of `image` that sees nothing but one sub-folder of the
// hub's data, at /data: for files that belong to whoever a container runs as, or to the kernel, of
// which a hub that is not root itself cannot dispose. `lent` are volumes from `lend`.
export async function asRoot(image: string, sub: string, command: string[], lent: Record<string, string> = {}): Promise<void> {
  const id = await docker.createContainer(`${config.dockerPrefix}root-${crypto.randomUUID()}`, {
    Image: image, User: '0', Entrypoint: command, Cmd: [], WorkingDir: '/data', Labels: { [LABEL]: config.dockerPrefix },
    HostConfig: { NetworkMode: 'none', Runtime: GVISOR, Mounts: [dataMount(sub, '/data'), ...lentMounts(lent)] },
  });
  try {
    await docker.startContainer(id);
    const code = await docker.waitContainer(id);
    if (code) throw new Error(`${command[0]} ended with ${code}.`);
  } finally {
    await docker.removeContainer(id);
  }
}

// ---------- a list of sites (ST-2) ----------

// A container that is kept to a list of sites is alone with the hub on a network that leads nowhere.
// What it may reach it reaches through the hub, which opens a door for it at its own address there.
type Room = { network: string; address: string; names: string; leave: () => void; end: () => Promise<void> };
// An address that the admin has entered for a container (CN-4): what it reaches at `port` of the hub is at
// `host`, at the port `to`.
export type Way = { port: number; host: string; to: number };
// The box whose container it is, and a signal that it goes. Besides the sites on its list it has these ways.
export type Guest = { boxId: number; gone: AbortSignal; ways?: Way[] };

// By the identifier of the container.
const rooms = new Map<string, Room>();

// Opens a door and returns what closes it. This layer does not know what a site is, so it is told.
let openDoor: (address: string, guest: Guest) => Promise<() => void>;
export function doorsAreOpenedBy(open: typeof openDoor): void {
  openDoor = open;
}

// The addresses at which the hub has a door. Nothing else of the hub answers there.
const doors = new Set<string>();
export const isDoor = (address: string | undefined) => doors.has(address?.replace(/^::ffff:/, '') ?? '');

// Whether this hub can be on such a network. It has to run in a container for that.
export const hasRooms = () => !!place.hasNetwork;

// Fails when it cannot, with the reason.
export function requireRooms(): void {
  if (!hasRooms()) throw new Error('A list of sites needs a hub that runs in a container with a network of its own, and this one does not.');
}

// The files that tell the containers to ask the hub about names, in the hub's data.
const ROOMS = 'rooms';

async function makeRoom(name: string, guest: Pick<Guest, 'boxId' | 'ways'>): Promise<Room> {
  requireRooms();
  const network = config.dockerPrefix + name;
  const file = path.join(ROOMS, `${name}.conf`);
  const gone = new AbortController();
  let address = '';
  let close = () => {};
  const leave = () => gone.abort();
  const end = async () => {
    leave();
    close();
    fs.rmSync(dataFolder(file), { force: true });
    // As long as the network is there, the rest of the hub does not answer on it.
    await docker.removeNetwork(network).then(() => doors.delete(address), (e) => console.error(`Could not remove the network ${network}: ${e.message}`));
  };
  await makeClosedNetwork(network);
  try {
    await docker.connectNetwork(network, os.hostname());
    address = await docker.containerAddress(os.hostname(), network);
    doors.add(address);
    close = await openDoor(address, { ...guest, gone: gone.signal });
    fs.mkdirSync(dataFolder(ROOMS), { recursive: true });
    fs.writeFileSync(dataFolder(file), `nameserver ${address}\n`, { mode: 0o644 });
    return { network, address, names: path.join(place.hostDir!, file), leave, end };
  } catch (e) {
    await end();
    throw e;
  }
}

// The networks take eight addresses each from a range that is set aside for tests and is nowhere on
// the internet (RFC 2544). Those that Docker would choose are large and few, and others need them.
const BLOCKS = 2 ** 14;
let block = crypto.randomInt(BLOCKS);

async function makeClosedNetwork(network: string): Promise<void> {
  // One that could not be removed before.
  const left = (await docker.listNetworks(`${LABEL}=${config.dockerPrefix}`)).find((n) => n.Name === network);
  if (left) await docker.removeNetwork(left.Id);
  for (let tries = 1; ; tries++) {
    block = (block + 1) % BLOCKS;
    const subnet = `198.${18 + (block >> 13)}.${(block >> 5) & 255}.${(block & 31) * 8}/29`;
    try {
      return await docker.createClosedNetwork(network, subnet, { [LABEL]: config.dockerPrefix });
    } catch (e: any) {
      // Another hub on this machine may have taken it.
      if (tries === 50 || !/overlap/i.test(e.message)) throw e;
    }
  }
}

// ---------- sleeping until used (RUN-1, RUN-2) ----------

export type SleepState = 'asleep' | 'starting' | 'running' | 'stopping';

type SleeperHooks<R> = {
  // Must clean up after itself when it fails. It may fail early when it is stopped meanwhile.
  open: (stopped: AbortSignal) => Promise<R>;
  close: (resource: R) => Promise<void>;
  idleSeconds: () => number;
  // Asked at the end of the idle time: something that is busy with work of its own is left running.
  busy?: (resource: R) => Promise<boolean>;
};

const GONE = 'It no longer exists.';

// Something that is opened by its first use and closed after its idle time: a container with
// whatever its owner needs to talk to it, or a session with a remote server.
export class Sleeper<R> {
  state: SleepState = 'asleep';
  private resource: R | undefined;
  private uses = 0;
  // Grows with every use, so that one that came and went can be noticed.
  private used = 0;
  private idleTimer: NodeJS.Timeout | undefined;
  private queue: Promise<unknown> = Promise.resolve();
  private opening: Promise<R> | undefined;
  private stopping = new AbortController();
  private removed = false;
  private readonly hooks: SleeperHooks<R>;

  constructor(hooks: SleeperHooks<R>) {
    this.hooks = hooks;
  }

  // Runs `fn` alone: opening, closing and whatever else must not overlap happen one after another.
  private exclusive<T>(fn: () => Promise<T>): Promise<T> {
    const p = this.queue.then(fn);
    this.queue = p.catch(() => {});
    return p;
  }

  // Closes the resource and runs `fn` in its place: nothing opens it until that is done.
  instead<T>(fn: () => Promise<T>): Promise<T> {
    this.giveUp();
    return this.exclusive(async () => {
      if (this.removed) throw new Error(GONE);
      await this.close();
      return fn();
    });
  }

  // Uses the resource. The first use opens it; uses that arrive meanwhile wait for the same
  // opening, and one that fails has failed for all of them.
  async use<T>(fn: (resource: R) => Promise<T>): Promise<T> {
    this.uses++;
    this.used++;
    clearTimeout(this.idleTimer);
    try {
      if (this.state === 'running') return await fn(this.resource!);
      this.opening ??= this.begin();
      return await fn(await this.opening);
    } finally {
      this.uses--;
      this.armIdle();
    }
  }

  // Runs `fn` with the resource, if it is open, while nothing opens or closes it.
  undisturbed<T>(fn: (resource: R | undefined) => Promise<T>): Promise<T> {
    return this.exclusive(() => fn(this.current));
  }

  // Resolves as soon as nobody uses it, or when that takes too long.
  async unused(ms: number): Promise<void> {
    for (const until = Date.now() + ms; this.uses > 0 && Date.now() < until;) await wait(100);
  }

  // The resource if it is open, for a look at it that is no use of it.
  get current(): R | undefined {
    return this.state === 'running' ? this.resource : undefined;
  }

  // A sign of use that has no beginning and end of its own: the idle time starts again.
  touch(): void {
    this.used++;
    this.armIdle();
  }

  // Opens the resource without using it; it closes again after the idle time.
  start(): Promise<void> {
    return this.use(async () => {});
  }

  // Closes the resource.
  stop(): Promise<void> {
    this.giveUp();
    return this.exclusive(() => this.close());
  }

  // Stops for good: nothing opens the resource again, also not a use that was already waiting.
  remove(): Promise<void> {
    this.removed = true;
    return this.stop();
  }

  // The resource ended by itself, for example because the container exited.
  lost(resource: R): void {
    if (this.resource !== resource) return;
    this.exclusive(() => (this.resource === resource ? this.close() : Promise.resolve()))
      .catch((e) => console.error(`Cleaning up after a server that ended failed: ${e.message}`));
  }

  // What is still being opened is not waited for, and what is open is not closed for being idle.
  private giveUp(): void {
    clearTimeout(this.idleTimer);
    this.stopping.abort(new Error('It was stopped before it had started.'));
  }

  private begin(): Promise<R> {
    this.stopping = new AbortController();
    const { signal } = this.stopping;
    return this.exclusive(() => this.open(signal)).finally(() => { this.opening = undefined; });
  }

  private async open(stopped: AbortSignal): Promise<R> {
    if (this.state === 'running') return this.resource!;
    if (this.removed) throw new Error(GONE);
    this.state = 'starting';
    try {
      this.resource = await this.hooks.open(stopped);
      this.state = 'running';
      return this.resource;
    } catch (e) {
      this.state = 'asleep';
      throw e;
    }
  }

  private async close(): Promise<void> {
    if (this.state === 'asleep') return;
    this.state = 'stopping';
    const resource = this.resource!;
    this.resource = undefined;
    try {
      await this.hooks.close(resource);
    } finally {
      this.state = 'asleep';
    }
  }

  private armIdle(): void {
    clearTimeout(this.idleTimer);
    if (this.uses > 0 || this.state !== 'running') return;
    this.idleTimer = setTimeout(() => {
      this.exclusive(() => this.idle()).catch((e) => console.error(`Stopping after the idle time failed: ${e.message}`));
    }, this.hooks.idleSeconds() * 1000);
    this.idleTimer.unref();
  }

  // The idle time has passed.
  private async idle(): Promise<void> {
    if (this.uses > 0 || this.state !== 'running') return;
    const { used } = this;
    const busy = await this.hooks.busy?.(this.resource!);
    if (busy || this.used !== used) this.armIdle();
    else await this.close();
  }
}

// What sleeps for the owners of one kind (boxes, connections), by the identifier of the owner.
export class Sleepers<S extends { state: string; stop(): Promise<void>; remove(): Promise<void> }> {
  private readonly made = new Map<number, S>();
  private readonly make: (id: number) => S;

  constructor(make: (id: number) => S) {
    this.make = make;
  }

  of(id: number): S {
    let s = this.made.get(id);
    if (!s) {
      s = this.make(id);
      this.made.set(id, s);
    }
    return s;
  }

  // The state of an owner's container without making anything for it.
  state(id: number): S['state'] | 'asleep' {
    return this.made.get(id)?.state ?? 'asleep';
  }

  // Stops what runs for an owner that is being removed, and never starts it again.
  async remove(id: number): Promise<void> {
    await this.of(id).remove();
    this.made.delete(id);
  }

  // RUN-7: when the hub stops it stops the containers it started.
  async stopAll(): Promise<void> {
    await Promise.all([...this.made.values()].map((s) => s.stop()));
  }
}
