// The container layer (C-8, section 12): images, containers, their data folders, and sleeping
// until used. It knows nothing about MCP or HTTP; servers and functions both use it.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import type { Duplex } from 'node:stream';
import * as docker from './docker.ts';
import { config } from './config.ts';
import type { FileEntry } from './db.ts';

// The label by which the hub recognises what it started (RUN-7, RUN-8).
const LABEL = 'grimbox.hub';

// ---------- where the hub itself runs (DEP-2, DEP-4) ----------

// Set when the hub runs in a container: where its data is for the Docker daemon, and its network.
let place: { volume?: { name: string; base: string }; hostDir?: string; network?: string } = {};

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
  place = mount.Type === 'volume' ? { volume: { name: mount.Name, base: inside } } : { hostDir: path.join(mount.Source, inside) };
  place.network = Object.keys(me.NetworkSettings?.Networks ?? {})[0];
}

// ---------- data folders (CON-5, CON-6, CON-7, FN-7) ----------

export function dataFolder(sub: string): string {
  return path.join(config.dataDir, sub);
}

export function removeData(sub: string): void {
  fs.rmSync(dataFolder(sub), { recursive: true, force: true });
}

// The mount that gives a container its own sub-folder of the hub's data at /data, and nothing else.
function dataMount(sub: string): unknown {
  const dir = dataFolder(sub);
  fs.mkdirSync(dir, { recursive: true });
  // Whatever user the image runs as must be able to write its own data.
  fs.chmodSync(dir, 0o777);
  if (place.volume) {
    return { Type: 'volume', Source: place.volume.name, Target: '/data', VolumeOptions: { Subpath: path.posix.join(place.volume.base, sub) } };
  }
  return { Type: 'bind', Source: place.hostDir ? path.join(place.hostDir, sub) : dir, Target: '/data' };
}

// ---------- images (SRV-3, FN-2, RUN-6, RUN-8) ----------

// An image by reference, or a list of files with a Dockerfile that `owner` (for example "server-3") has.
export type ImageSource = { image: string } | { files: FileEntry[]; owner: string };

// The name of the image built from these files; other files give another name.
export function builtImageName(owner: string, files: FileEntry[]): string {
  const hash = crypto.createHash('sha256').update(JSON.stringify(files)).digest('hex').slice(0, 12);
  return `${config.dockerPrefix}${owner}:${hash}`;
}

// Pulls or builds the image if it is not there, and returns its name.
export async function ensureImage(source: ImageSource): Promise<string> {
  if ('image' in source) {
    if (!(await docker.imageExists(source.image))) await docker.pullImage(source.image);
    return source.image;
  }
  const name = builtImageName(source.owner, source.files);
  if (!(await docker.imageExists(name))) {
    if (!source.files.some((f) => f.path === 'Dockerfile')) throw new Error('The file list has no Dockerfile.');
    await docker.buildImage(source.files, name, { [LABEL]: config.dockerPrefix });
  }
  return name;
}

// Removes an image the hub built. An image somebody still uses stays, which is not an error.
export async function removeBuiltImage(owner: string, files: FileEntry[]): Promise<void> {
  await docker.removeImage(builtImageName(owner, files)).catch((e) => console.error(`Could not remove a built image: ${e.message}`));
}

// ---------- containers (RUN-3, RUN-7, RUN-8, RUN-9) ----------

export type ContainerSpec = {
  name: string;              // without the hub's prefix, for example "conn-12"
  image: string;
  env: string[];
  entrypoint?: string[];
  command?: string[];
  data: string;              // the sub-folder of the hub's data that the container sees at /data
  // How its owner talks to it: over standard input and output, through a terminal, or over HTTP on a port.
  io: 'stdio' | 'terminal' | { port: number };
};

// A started container: its output (and input, unless it is reached over HTTP), and its HTTP address if it has one.
export type Running = { id: string; stream: Duplex; address?: string };

export async function startContainer(spec: ContainerSpec): Promise<Running> {
  const name = config.dockerPrefix + spec.name;
  const http = typeof spec.io === 'object';
  const cfg: any = {
    Image: spec.image,
    Env: spec.env,
    OpenStdin: !http,
    StdinOnce: false,
    AttachStdin: !http,
    AttachStdout: true,
    AttachStderr: true,
    Tty: spec.io === 'terminal',
    Labels: { [LABEL]: config.dockerPrefix },
    HostConfig: {
      // An init process passes the stop signal on, so a program that does not handle it stops at once.
      Init: true,
      NanoCpus: 1_000_000_000,
      Memory: 2 * 1024 * 1024 * 1024,
      Mounts: [dataMount(spec.data)],
    },
  };
  if (spec.entrypoint) cfg.Entrypoint = spec.entrypoint;
  if (spec.command) cfg.Cmd = spec.command;
  // The hub reaches a port over a network it shares with the container.
  if (http && place.network) cfg.HostConfig.NetworkMode = place.network;
  // A container of an interrupted run may still hold the name. One the hub did not start stays (RUN-8).
  const holder = await docker.inspectContainer(name).catch(() => undefined);
  if (holder) {
    if (holder.Config?.Labels?.[LABEL] !== config.dockerPrefix) throw new Error(`A container named ${name} exists that this hub did not start.`);
    await docker.removeContainer(name);
  }
  const id = await docker.createContainer(name, cfg);
  try {
    const stream = await docker.attachContainer(id, !http);
    await docker.startContainer(id);
    const address = typeof spec.io === 'object' ? `http://${await docker.containerAddress(id, place.network)}:${spec.io.port}` : undefined;
    return { id, stream, address };
  } catch (e) {
    await docker.removeContainer(id);
    throw e;
  }
}

// Stops the way Docker does: the image's stop signal, then a kill once the stop time has passed.
export async function stopContainer(id: string, stopSeconds: number): Promise<void> {
  await docker.stopContainer(id, stopSeconds);
  await docker.removeContainer(id);
}

// At start the hub removes the containers an earlier run left behind.
export async function removeLeftovers(): Promise<number> {
  const list = await docker.listContainers(`${LABEL}=${config.dockerPrefix}`);
  for (const c of list) await docker.removeContainer(c.Id);
  return list.length;
}

// ---------- sleeping until used (RUN-1, RUN-2, RUN-5) ----------

export type SleepState = 'asleep' | 'starting' | 'running' | 'stopping';

// Something that is opened by its first use and closed after its idle time: a container with
// whatever its owner needs to talk to it, or a session with a remote server.
export class Sleeper<R> {
  state: SleepState = 'asleep';
  private resource: R | undefined;
  private uses = 0;
  private idleTimer: NodeJS.Timeout | undefined;
  private queue: Promise<unknown> = Promise.resolve();
  private opening: Promise<R> | undefined;
  private removed = false;
  private readonly hooks: { open: () => Promise<R>; close: (resource: R) => Promise<void>; idleSeconds: () => number };

  // `open` must clean up after itself when it fails.
  constructor(hooks: { open: () => Promise<R>; close: (resource: R) => Promise<void>; idleSeconds: () => number }) {
    this.hooks = hooks;
  }

  // Runs `fn` alone: opening, closing and whatever else must not overlap happen one after another.
  exclusive<T>(fn: () => Promise<T>): Promise<T> {
    const p = this.queue.then(fn);
    this.queue = p.catch(() => {});
    return p;
  }

  // Uses the resource. The first use opens it; uses that arrive meanwhile wait for the same
  // opening, and one that fails has failed for all of them.
  async use<T>(fn: (resource: R) => Promise<T>): Promise<T> {
    this.uses++;
    clearTimeout(this.idleTimer);
    try {
      if (this.state === 'running') return await fn(this.resource!);
      this.opening ??= this.exclusive(() => this.open()).finally(() => { this.opening = undefined; });
      return await fn(await this.opening);
    } finally {
      this.uses--;
      this.armIdle();
    }
  }

  // Opens the resource without using it; it closes again after the idle time.
  start(): Promise<void> {
    return this.use(async () => {});
  }

  stop(): Promise<void> {
    clearTimeout(this.idleTimer);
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

  // For what runs inside `exclusive` and needs the resource out of the way first.
  closeNow(): Promise<void> {
    return this.close();
  }

  private async open(): Promise<R> {
    if (this.state === 'running') return this.resource!;
    if (this.removed) throw new Error('It no longer exists.');
    this.state = 'starting';
    try {
      this.resource = await this.hooks.open();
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
      this.exclusive(() => (this.uses === 0 ? this.close() : Promise.resolve()))
        .catch((e) => console.error(`Stopping after the idle time failed: ${e.message}`));
    }, this.hooks.idleSeconds() * 1000);
    this.idleTimer.unref();
  }
}

// What sleeps for the owners of one kind (connections, functions), by the identifier of the owner.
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

  // The owner is being removed: stop what runs for it and never start it again.
  async forget(id: number): Promise<void> {
    const s = this.made.get(id);
    this.made.delete(id);
    await s?.remove();
  }

  // RUN-7: when the hub stops it stops the containers it started.
  async stopAll(): Promise<void> {
    await Promise.all([...this.made.values()].map((s) => s.stop()));
  }
}
