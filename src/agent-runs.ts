// Where a tool of a hosted agent works and what stays of that (HA-26): in a container of its own,
// which is thrown away afterwards, or in the container of the agent.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { Duplex } from 'node:stream';
import * as docker from './docker.ts';
import { ensureImage, dataFolder, builtImageName, requireGvisor, startContainer, unlessStopped, type ContainerSpec } from './containers.ts';
import { CLAUDE_TOKEN, FOLDERS, SIGN_IN_DATA, SYSTEM, admit, agentRunners, discard, fillSystem, mailFolders, newAgent, nextRun, openFolder, runsOf, signIn } from './agents.ts';
import { getAgent, getSettings, type Agent } from './db.ts';
import { readShort, type Declared } from './agent-tools.ts';

// What runs: the command, attached to its input and output, until it ends or is ended.
export type Run = {
  stream: Duplex;
  // What tells its calls from those of others.
  credential: string;
  end: () => void;
  // Settles when nothing is left of it.
  gone: Promise<void>;
};

export type Wanted = {
  agentId: number;
  state: Declared['state'];
  command: string[];
  workdir: string;
  // Claude Code does it, for which it has to be signed in.
  isClaude: boolean;
  label: string;
  // How many agents have called each other before this one.
  depth: number;
  // Gives up waiting for it to start.
  signal: AbortSignal;
  // Called while there is no place for it: ends something that nobody goes on with, and says whether
  // there was such a thing.
  makeRoom: () => boolean;
};

// Why something cannot be started at this moment, in words that a caller may read.
export class NotNow extends Error {}

// ---------- how many at a time ----------

// An agent has one browser and one folder, so what works in the agent itself takes turns.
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

  // Takes a place, for which it waits a while, and returns what gives it back.
  async take({ signal, makeRoom }: Wanted): Promise<() => void> {
    if (this.free > 0) this.free--;
    else {
      const busy = new NotNow('The agent is busy with other calls. Try again in a minute.');
      await new Promise<void>((resolve, reject) => {
        const settle = (how: () => void) => { clearTimeout(timer); clearInterval(looking); signal.removeEventListener('abort', left); how(); };
        const turn = () => settle(resolve);
        const giveUp = (why: unknown) => { this.waiting.splice(this.waiting.indexOf(turn), 1); settle(() => reject(why)); };
        const left = () => giveUp(signal.reason);
        const timer = setTimeout(() => giveUp(busy), WAIT_MS);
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
function placesOf(agentId: number, what: keyof typeof AT_ONCE): Places {
  const key = `${agentId} ${what}`;
  if (!places.has(key)) places.set(key, new Places(AT_ONCE[what]));
  return places.get(key)!;
}

// ---------- the sign-in to Claude ----------

// A container that is thrown away can only read the sign-in that all agents share: otherwise a call
// could put another in its place. So it cannot renew it either, and the hub has that done before it
// ends. Claude Code renews what has less than five minutes left when it is asked for its status.
const RENEW_MS = 5 * 60_000;
const RENEWING_MS = 60_000;
let renewing: Promise<void> | undefined;
// A sign-in that could not be renewed, because it is over for example, is not tried at every call.
let renewedAt = 0;

function isEnding(): boolean {
  try {
    const { claudeAiOauth } = JSON.parse(readShort(path.join(dataFolder(SIGN_IN_DATA), '.credentials.json')));
    return claudeAiOauth.expiresAt - Date.now() < RENEW_MS;
  } catch { return false; }
}

async function renewSignIn(agent: Agent, image: string): Promise<void> {
  if (!isEnding() || (!renewing && Date.now() - renewedAt < RENEW_MS) || agent.env.some((e) => e.name === CLAUDE_TOKEN)) return;
  renewing ??= (async () => {
    renewedAt = Date.now();
    const { env, folders } = signIn(agent);
    const { id, stream } = await startContainer({ name: `sign-in-${nextRun()}`, image, entrypoint: ['claude', 'auth', 'status'], command: [], env, folders, io: 'stdio', gvisor: true });
    stream.on('error', () => {});
    stream.resume();
    const limit = setTimeout(() => stream.destroy(), RENEWING_MS);
    await new Promise((resolve) => stream.on('close', resolve));
    clearTimeout(limit);
    await docker.removeContainer(id);
  })().catch((e) => console.error(`The sign-in to Claude could not be renewed: ${e.message}`)).finally(() => { renewing = undefined; });
  await renewing;
}

// ---------- starting ----------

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

// Everything that runs for agents at this moment. It is ended with its agent, and a hub that stops ends
// all of it and waits until nothing is left of it (RUN-7).
type Ending = Pick<Run, 'end' | 'gone'>;
const running = new Set<Ending>();
export function keep(agentId: number, run: Ending): void {
  const kept = [agentRunners.of(agentId).runs, running];
  for (const runs of kept) runs.add(run);
  void run.gone.finally(() => { for (const runs of kept) runs.delete(run); });
}
export async function endAllRuns(): Promise<void> {
  for (const { end } of running) end();
  await Promise.all([...running].map(({ gone }) => gone));
}

// Starts what is wanted. It fails when it cannot be started, and then nothing was done.
export async function startRun(wanted: Wanted): Promise<Run> {
  const { agentId, state, signal } = wanted;
  const agent = getAgent(agentId)!;
  const runner = agentRunners.of(agentId);
  const mustBeFree = () => {
    if (runner.isLeaving) throw new NotNow('The agent no longer exists.');
    if (runner.state === 'terminal') throw new NotNow('The admin is working in the terminal of the agent. Try again later.');
  };
  mustBeFree();
  const leave = await placesOf(agentId, state === 'write' ? 'inside' : 'beside').take(wanted);
  try {
    mustBeFree();
    const run = state === 'write' ? await during<string>((work) => runner.withContainer(work), (container) => inside(agent, container, wanted))
      : state === 'read' ? await during<string>((work) => runner.withCopy(work), (copy) => beside(agent, wanted, copy))
      : await beside(agent, wanted);
    keep(agentId, run);
    void run.gone.finally(leave);
    if (signal.aborted || runner.isLeaving) {
      run.end();
      throw signal.reason ?? new NotNow('The agent no longer exists.');
    }
    return run;
  } catch (e) {
    leave();
    throw e;
  }
}

// In a container of its own, with a copy of the agent or with nothing of it but its tools.
async function beside(agent: Agent, { command, workdir, isClaude, label, depth, signal }: Wanted, copy?: string): Promise<Run> {
  await requireGvisor();
  const image = await ensureImage({ files: agent.files, owner: `agent-${agent.id}` }, signal);
  if (isClaude) await unlessStopped(renewSignIn(agent, image), signal);
  const n = nextRun();
  const own = `${runsOf(agent.id)}/${n}`;
  const credential = `run:${crypto.randomUUID()}`;
  const { token, dismiss } = admit({ agentId: agent.id, credential, label, hasTools: !!copy, depth });
  const thrownAway = async () => {
    dismiss();
    await discard(agent.id, own, builtImageName(`agent-${agent.id}`, agent.files));
  };
  try {
    const each = <T>(of: (name: string) => T) => Object.fromEntries(Object.entries(FOLDERS).map(([name, target]) => [target, of(name)]));
    if (!copy) {
      fs.mkdirSync(path.join(dataFolder(own), 'files'), { recursive: true });
      fs.cpSync(path.join(newAgent, 'home'), path.join(dataFolder(own), 'home'), { recursive: true });
      openFolder(dataFolder(own));
      await agentRunners.of(agent.id).copyTools(`${own}/files`);
    }
    const { env, folders } = signIn(agent);
    fs.mkdirSync(dataFolder(SIGN_IN_DATA), { recursive: true });
    const spec: ContainerSpec = {
      name: `agent-${agent.id}-run-${n}`,
      image, entrypoint: command, command: [], workdir,
      env: [
        // Without the state of the agent it has none of its values, but for those Claude Code signs in with.
        ...agent.env.filter((e) => copy || (isClaude && FOR_CLAUDE.test(e.name))).map((e) => `${e.name}=${e.value}`),
        ...env, ...UNBUFFERED,
      ],
      folders: copy ? {} : each((name) => `${own}/${name}`),
      ...(copy && { copies: each((name) => ({ of: `${copy}/${name}`, changes: `${own}/${name}` })) }),
      readOnly: { [SYSTEM]: fillSystem(agent, `${own}/system`, token, !copy), ...folders, ...(copy && mailFolders(agent.id)) },
      io: 'stdio', gvisor: true, processors: 2, memoryGb: 4,
    };
    signal.throwIfAborted();
    const { id, stream } = await startContainer(spec);
    // A sign-in that ends meanwhile is renewed for what goes on longer.
    const looking = isClaude ? setInterval(() => void renewSignIn(agent, image), 60_000) : undefined;
    const gone = closed(stream).then(async () => {
      clearInterval(looking);
      await docker.removeContainer(id).catch((e) => console.error(`Could not remove a container of agent ${agent.id}: ${e.message}`));
      await thrownAway();
    });
    return { stream, credential, end: () => stream.destroy(), gone };
  } catch (e) {
    await thrownAway();
    throw e;
  }
}

// The variables that tell Claude Code how it is signed in and which model it asks where.
const FOR_CLAUDE = /^(?:ANTHROPIC|CLAUDE)_/;
// Python keeps what it prints to a pipe back until there is more of it.
const UNBUFFERED = ['PYTHONUNBUFFERED=1'];

export const closed = (stream: Duplex) => new Promise<void>((resolve) => {
  stream.on('error', () => {});
  for (const event of ['end', 'close']) stream.on(event, () => resolve());
});

// Ends the group of processes whose first one wrote its number into a file.
const KILL = `p=$(cat "$0") || exit 0
rm -f "$0"
kill -TERM -- "-$p" 2>/dev/null || exit 0
i=0
while [ $i -lt "$1" ] && kill -0 -- "-$p" 2>/dev/null; do i=$((i+1)); sleep 0.1; done
kill -KILL -- "-$p" 2>/dev/null
exit 0`;

// In the container of the agent, beside its interface.
async function inside(agent: Agent, container: string, { command, workdir }: Wanted): Promise<Run> {
  // What is started like this goes on when nobody is attached any more, so it has to be found again.
  const file = `/tmp/grimbox-run-${nextRun()}`;
  const stream = await docker.execInContainer(container, ['sh', '-c', 'echo $$ > "$0"; exec "$@"', file, ...command], { env: UNBUFFERED, workdir });
  const over = closed(stream);
  let ending: Promise<void> | undefined;
  const end = () => {
    ending ??= (async () => {
      const killing = await docker.execInContainer(container, ['sh', '-c', KILL, file, String(10 * (agent.stop_s ?? getSettings().stop_s))]);
      killing.resume();
      await closed(killing);
    })().catch(() => { /* The container has ended, and with it what ran there. */ }).finally(() => stream.destroy());
  };
  return { stream, credential: `agent:${agent.id}`, end, gone: over.then(() => ending) };
}
