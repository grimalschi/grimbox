// What runs for a box (SL-3): in its own container, where Claude works too, or in one that is made for it with a
// copy of the box and thrown away afterwards. Here are the ways to start something: Claude Code in a chat, whoever
// answers a call, the server behind a slot, the program of a task, and a terminal.
import crypto from 'node:crypto';
import type { Duplex } from 'node:stream';
import { setTimeout as wait } from 'node:timers/promises';
import { BUSYBOX, FOLDERS, NOBODY_SPECIAL, PROGRAMS, PUBLISHED, SYSTEM, connectionData, runsOf } from './places.ts';
import type { Need } from './box-file.ts';
import { basisOf, boxRunners, discard, nextRun, type Ending } from './boxes.ts';
import { config } from './config.ts';
import { STOP_S, startContainer, stopContainer, type Way } from './containers.ts';
import { getBox, zoneOf, type Box, type Connection } from './db.ts';
import * as docker from './docker.ts';
import type { Entry } from './entries.ts';
import { siteName } from './sites.ts';
import { admit, fillSystem, mailFolder } from './system.ts';
import { Terminal } from './terminal.ts';
import { programsOf } from './versions.ts';

// Something that runs, attached to its input and output, until it ends or is ended.
export type Run = {
  stream: Duplex;
  // What tells its calls from those of others.
  credential: string;
  end: () => void;
  // Settles when nothing is left of it, with what it ended with, if that is known.
  gone: Promise<number | undefined>;
  // Of a terminal: how large it is.
  resize: (columns: number, rows: number) => void;
};

type Doing = {
  boxId: number;
  command: string[];
  env?: string[];
  label: string;
  // How many boxes have called each other before this one.
  depth: number;
  // Gives up waiting for it to start.
  signal?: AbortSignal;
  // It is something that the box has published, and finds in the place of its programs what was published then
  // (OF-4).
  isPublished?: boolean;
  isTerminal?: boolean;
  // It is Claude Code, which works for nobody who is root.
  isClaude?: boolean;
  // It gives advice about something that waits for the admin, who is asked for nothing else by it (AP-12).
  isAdvising?: boolean;
  // The connection whose data it has.
  connection?: number;
  // It is given values, and the hub opens these ways to the addresses among them (CN-4).
  hasValues?: boolean;
  ways?: Way[];
};

// Why something cannot be started at this moment, in words that a caller may read.
export class NotNow extends Error {}

// A command of a box is a line for a shell, in which the programs of its packages are found by their names (OF-4).
export const asCommand = (line: string) => [BUSYBOX, 'sh', '-c', `export PATH="${PROGRAMS}/node_modules/.bin:${PROGRAMS}/.venv/bin:$PATH"\n${line}`];

// ---------- what runs at this moment ----------

// Everything that runs for boxes. It is ended with its box, and a hub that stops ends all of it and waits until
// nothing is left of it (RUN-7).
const running = new Set<Ending>();
export function keep(boxId: number, run: Ending): void {
  const kept = [boxRunners.of(boxId).runs, running];
  for (const runs of kept) runs.add(run);
  void run.gone.finally(() => { for (const runs of kept) runs.delete(run); });
}
export async function endAllRuns(): Promise<void> {
  for (const { end } of running) end();
  await Promise.all([...running].map(({ gone }) => gone));
}

const LEAVING = 'The box no longer exists.';

// Starts something in the box itself or in a copy, and returns once it runs. The box is kept awake as long as it
// does, unless it is told to be `aside`; a copy is kept as long as well.
async function start(doing: Doing, where: 'inside' | 'aside' | 'beside'): Promise<Run> {
  const box = getBox(doing.boxId)!;
  const runner = boxRunners.of(box.id);
  if (runner.isLeaving) throw new NotNow(LEAVING);
  const run = where === 'aside' ? await runner.withContainer((container) => inside(box, container, doing))
    : where === 'inside' ? await during<string>((work) => runner.withContainer(work), (container) => inside(box, container, doing))
      : await during<string>((work) => runner.withCopy(work), (copy) => beside(box, copy, doing));
  keep(box.id, { end: run.end, gone: run.gone, isInside: where !== 'beside' });
  if (!runner.isLeaving && !doing.signal?.aborted) return run;
  run.end();
  throw doing.signal?.reason ?? new NotNow(LEAVING);
}

// Something that is had only while `use` waits for what it was given to: it is kept until the run is gone.
function during<T>(use: (work: (it: T) => Promise<void>) => Promise<void>, start: (it: T) => Promise<Run>): Promise<Run> {
  return new Promise((resolve, reject) => {
    use(async (it) => {
      const run = await start(it);
      resolve(run);
      await run.gone;
    }).catch(reject);
  });
}

// ---------- how many at a time ----------

// A box has one browser and one folder, so what answers in the box itself takes turns.
const AT_ONCE = { beside: 4, inside: 1 };
const WAIT_MS = 60_000;
const LOOK_MS = 2_000;
// How long what was ended may take to be gone.
const GOING_MS = 15_000;

class Places {
  private free: number;
  private readonly waiting: (() => void)[] = [];

  constructor(many: number) {
    this.free = many;
  }

  // Takes a place, for which it waits a while, or until it is told not to when it `isPatient`, and returns what gives it back.
  // `makeRoom` is called meanwhile: it ends something that nobody goes on with, and says whether there was such a thing.
  async take(signal: AbortSignal, makeRoom: () => boolean, isPatient = false): Promise<() => void> {
    if (this.free > 0) this.free--;
    else {
      const busy = new NotNow('The box is busy with other calls. Try again in a minute.');
      await new Promise<void>((resolve, reject) => {
        const settle = (how: () => void) => { clearTimeout(timer); clearInterval(looking); signal.removeEventListener('abort', left); how(); };
        const turn = () => settle(resolve);
        const giveUp = (why: unknown) => { this.waiting.splice(this.waiting.indexOf(turn), 1); settle(() => reject(why)); };
        const left = () => giveUp(signal.reason);
        const timer = isPatient ? undefined : setTimeout(() => giveUp(busy), WAIT_MS);
        let ended = 0;
        const look = () => { if (Date.now() - ended > GOING_MS && makeRoom()) ended = Date.now(); };
        const looking = setInterval(look, LOOK_MS);
        this.waiting.push(turn);
        if (signal.aborted) return left();
        signal.addEventListener('abort', left);
        look();
      });
    }
    let isBack = false;
    return () => {
      if (isBack) return;
      isBack = true;
      const next = this.waiting.shift();
      if (next) next(); else this.free++;
    };
  }
}

const places = new Map<string, Places>();
function placesOf(boxId: number, where: keyof typeof AT_ONCE): Places {
  const key = `${boxId} ${where}`;
  if (!places.has(key)) places.set(key, new Places(AT_ONCE[where]));
  return places.get(key)!;
}

// ---------- ways to start something ----------

// Starts whoever answers a call, leads a session or answers a webhook. It fails when it cannot be started, and
// then nothing was done.
export async function startAnswering(it: Doing & { ephemeral: boolean; signal: AbortSignal; makeRoom?: () => boolean }): Promise<Run> {
  const { ephemeral, makeRoom = () => false, ...doing } = it;
  const where = ephemeral ? 'beside' : 'inside';
  if (boxRunners.of(it.boxId).isLeaving) throw new NotNow(LEAVING);
  // Advice is waited for by nobody but the request, which says when it is too late.
  const leave = await placesOf(it.boxId, where).take(it.signal, makeRoom, it.isAdvising);
  try {
    const run = await start(doing, where);
    void run.gone.finally(leave);
    return run;
  } catch (e) {
    leave();
    throw e;
  }
}

// What came of a program: what it has printed, which can be cut, what it has said on standard error, and with what it
// ended, if that is known.
export type Outcome = { printed: string; isCut: boolean; log: string; code?: number };
const LOG_KEPT = 20_000;

// Speaks with a program that is asked once, in the same way for whoever asks (OF-9): it is given a line of JSON, and then its
// input ends. What it prints is its answer, of which the last `most` characters are kept. `onCut` is told when it is more.
export async function askOnce(run: Run, given: object, most: number, onCut = () => {}): Promise<Outcome> {
  let [printed, log, isCut] = ['', '', false];
  docker.demux(run.stream, (text) => {
    // Something that prints much must not keep the hub from everything else.
    run.stream.pause();
    setImmediate(() => run.stream.resume());
    printed += text;
    if (printed.length > most && !isCut) {
      isCut = true;
      onCut();
    }
    if (printed.length > 2 * most) printed = printed.slice(-most);
  }, (text) => { log = (log + text).slice(-LOG_KEPT); });
  run.stream.end(`${JSON.stringify(given)}\n`);
  const code = await run.gone;
  return { printed: printed.slice(-most), isCut, log, code };
}

// Starts Claude Code for a chat (CH-1). Whether it is at work, and keeps the box awake, is seen from what it says.
export const startClaude = (boxId: number, args: string[], env: string[]): Promise<Run> =>
  start({ boxId, command: ['claude', ...args], env, label: '', depth: 0 }, 'aside');

// Starts the program of a page (PG-1), which does not keep the box awake by itself.
export const startPage = (boxId: number, line: string, port: number): Promise<Run> => start({ boxId, command: asCommand(line), env: [`PORT=${port}`], isPublished: true, label: '', depth: 0 }, 'aside');

// Starts the program of a task (TK-4).
export const startProgram = (boxId: number, line: string): Promise<Run> => start({ boxId, command: asCommand(line), isPublished: true, label: '', depth: 0 }, 'inside');

// What the terminal of a box runs: a shell that begins with Claude Code. So Claude Code can be ended, and put
// into the background and brought back, as in any terminal.
const TERMINAL = `PS1='\\w \\$ ' PROMPT_COMMAND="unset PROMPT_COMMAND; claude" exec bash`;
const IN_TERMINAL = ['TERM=xterm-256color', 'COLORTERM=truecolor'];

// The terminal of each box, which runs beside everything else that goes on there (BX-10).
const terminals = new Map<number, Terminal>();
export function terminalOf(boxId: number): Terminal {
  if (!terminals.has(boxId)) {
    terminals.set(boxId, new Terminal({
      what: 'terminal',
      run: async (work) => lasting(await start({ boxId, command: [BUSYBOX, 'sh', '-c', TERMINAL], env: IN_TERMINAL, isTerminal: true, label: '', depth: 0 }, 'inside'), work),
    }));
  }
  return terminals.get(boxId)!;
}

// Leaves nothing of a run once `work` is done with it.
export async function lasting(run: Run, work: (run: Run) => Promise<void>): Promise<void> {
  try { await work(run); } finally {
    run.end();
    await run.gone;
  }
}

// Starts the server behind a slot for one connection to it (MS-5), or in its place the command that signs in to
// it (CN-8), which always works where the data of the connection is.
export function startServer(connection: Connection, slot: Entry<'slots'>, values: Record<string, string>, isSignIn = false): Promise<Run> {
  const { server, ephemeral } = slot.says!;
  const box = getBox(slot.box_id)!;
  const { env, ways } = given(server!.needs, values, !!box.sites);
  return start({
    boxId: box.id, command: asCommand(isSignIn ? server!.signin! : server!.command!), env: [...env, ...(isSignIn ? IN_TERMINAL : [])], isTerminal: isSignIn,
    label: `${box.name} (${slot.name})`, depth: 1, isPublished: true, connection: connection.id, hasValues: env.length > 0, ways,
  }, ephemeral || isSignIn ? 'beside' : 'inside');
}

// At these ports of its own address the hub has something else to do for a container.
const TAKEN = [53, 80, 443, config.port, config.mailPort];

// What a program is given for the values that it needs, and the ways that the hub has to open to the addresses
// among them (CN-4). Without a list of sites it goes there by itself.
export function given(needs: Record<string, Need>, values: Record<string, string>, isKept: boolean): { env: string[]; ways: Way[] } {
  const ways: Way[] = [];
  const env = Object.entries(values).map(([name, value]) => {
    if (needs[name]?.kind !== 'address' || !isKept) return `${name}=${value}`;
    // What was entered before it was an address has no port.
    const [, host = value, port = needs[name].port] = /^(.+):(\d+)$/.exec(value) ?? [];
    const to = Number(port);
    // A number leads past the hub, so a name takes its place. A name stays, for what is checked about it.
    const site = siteName(host);
    if (site && (to === 443 || to === 80)) {
      ways.push({ port: to, host: site, to });
      return `${name}=${site}:${to}`;
    }
    let at = to;
    while (TAKEN.includes(at) || ways.some((way) => way.port === at)) at = at < 20_000 ? 20_000 : at + 1;
    ways.push({ port: at, host: host.replace(/^\[|\]$/g, ''), to });
    return `${name}=${site ?? `${name.toLowerCase().replaceAll('_', '-')}.${ENTERED}`}:${at}`;
  });
  return { env, ways };
}
const ENTERED = 'address.internal';

// ---------- where it runs ----------

// Python keeps what it prints to a pipe back until there is more of it.
const always = () => ['PYTHONUNBUFFERED=1', `TZ=${zoneOf()}`];

// In a container of its own, with a copy of the box.
async function beside(box: Box, copy: string, { command, env = [], label, depth, signal, isPublished, isTerminal, isClaude, isAdvising, connection, hasValues, ways }: Doing): Promise<Run> {
  const basis = await basisOf(box, signal);
  const isRoot = /^(?:|root|0)(?::|$)/.test((await docker.configOf(basis.image)).User ?? '');
  const n = nextRun();
  const own = `${runsOf(box.id)}/${n}`;
  const credential = `run:${crypto.randomUUID()}`;
  const { token, dismiss } = admit({ boxId: box.id, credential, label, hasTools: !hasValues, depth, isAdvising });
  const thrownAway = async () => {
    dismiss();
    await discard(box.id, own);
  };
  try {
    const programs = isPublished ? programsOf(box.id) : undefined;
    const { id, stream } = await startContainer({
      ...basis,
      name: connection ? `conn-${connection}` : `box-${box.id}-run-${n}`,
      command, workdir: FOLDERS.files, user: isClaude && isRoot ? NOBODY_SPECIAL : undefined,
      env: [...basis.env, ...always(), ...env],
      folders: connection ? { '/data': connectionData(connection) } : {},
      copies: Object.fromEntries(Object.entries(FOLDERS).map(([name, target]) => [target, { of: `${copy}/${name}`, changes: `${own}/${name}` }])),
      readOnly: { [SYSTEM]: await fillSystem(box, `${own}/system`, token), ...mailFolder(box.id), ...(programs && { [PROGRAMS]: programs }) },
      isTerminal, guest: basis.guest && { ...basis.guest, ways },
    });
    // The server of a connection may have something to keep in its folder.
    const seconds = connection ? STOP_S : 0;
    let isEnded = false;
    const gone = closed(stream).then(async () => {
      // What has ended by itself says with what, a moment after its last word.
      const code = isEnded ? undefined : await Promise.race([docker.waitContainer(id), wait(STOP_S * 1000, undefined, { ref: false })]).catch(() => undefined);
      await stopContainer(id, seconds).catch((e) => console.error(`Could not remove a container of box ${box.id}: ${e.message}`));
      await thrownAway();
      return code;
    });
    // A server sees that it is to stop, and not only that its input ends.
    const end = () => {
      isEnded = true;
      if (seconds) void docker.stopContainer(id, seconds).catch(() => {}).then(() => stream.destroy()); else stream.destroy();
    };
    return { stream, credential, end, gone, resize: (columns, rows) => void docker.resizeContainer(id, rows, columns) };
  } catch (e) {
    await thrownAway();
    throw e;
  }
}

export const closed = (stream: Duplex) => new Promise<void>((resolve) => {
  stream.on('error', () => {});
  for (const event of ['end', 'close']) stream.on(event, () => resolve());
});

// What is started in a container goes on when nobody is attached any more, so it has to be found again: it is a
// group of processes, whose first one has written its number into a file.
const NUMBERED = 'echo $$ > "$0"; exec "$@"';
const KILL = `p=$(cat "$0") || exit 0
rm -f "$0"
kill "-$2" -- "-$p" 2>/dev/null || exit 0
i=0
while [ $i -lt "$1" ] && kill -0 -- "-$p" 2>/dev/null; do i=$((i+1)); sleep 0.1; done
kill -KILL -- "-$p" 2>/dev/null
exit 0`;

// Runs a command for which what was published lies in the place of the folder that Claude goes on changing. For
// everybody else in the container this folder stays as it is: the command has mounts of its own, and is nobody
// special by then.
const WITH_PUBLISHED = `mount -o bind "$0" ${PROGRAMS} || exit
u=$1
g=$2
shift 2
exec setpriv --reuid="$u" --regid="$g" --clear-groups --inh-caps=-all --bounding-set=-all --no-new-privs "$@"`;

// In the container of the box, beside everything else there.
async function inside(box: Box, container: string, { command, env = [], isPublished, isTerminal }: Doing): Promise<Run> {
  const { user } = boxRunners.of(box.id);
  const file = `/dev/shm/grimbox-${nextRun()}`;
  const shell = (script: string, ...args: string[]) => [BUSYBOX, 'sh', '-c', script, ...args];
  const own = shell(NUMBERED, file, ...command);
  const programs = isPublished ? programsOf(box.id) : undefined;
  const exec = await docker.execInContainer(
    container, programs ? [BUSYBOX, 'unshare', '-m', ...shell(WITH_PUBLISHED, `${PUBLISHED}/${box.published}/programs`, ...user.split(':'), ...own)] : own,
    { env: [...always(), ...env], workdir: FOLDERS.files, user, asRoot: !!programs, isTerminal },
  );
  const over = closed(exec.stream);
  let ending: Promise<void> | undefined;
  const end = () => {
    // A shell at a terminal does not end when it is told to stop, but when its terminal is gone.
    ending ??= docker.execInContainer(container, shell(KILL, file, String(10 * STOP_S), isTerminal ? 'HUP' : 'TERM'), { user: '0' })
      .then((killing) => docker.finished(killing, 60_000)).then(() => {}, () => { /* The container has ended, and with it what ran there. */ }).finally(() => exec.stream.destroy());
  };
  const gone = over.then(async () => {
    await ending;
    return docker.exitOf(exec).catch(() => undefined);
  });
  return { stream: exec.stream, credential: `box:${box.id}`, end, gone, resize: (columns, rows) => void docker.resizeExec(exec, columns, rows) };
}
