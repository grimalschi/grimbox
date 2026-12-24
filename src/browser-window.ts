// The browser of an agent for the admin (HA-31): an ordinary Chrome, whose screen the hub passes on. It runs
// in a container of its own, so the agent sees nothing of what is typed there. It begins with the session
// of the browser of the agent, which is given what has changed when the admin saves it, or forgets all of
// it when the admin resets it.
import crypto from 'node:crypto';
import fs from 'node:fs';
import type http from 'node:http';
import type net from 'node:net';
import path from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import * as docker from './docker.ts';
import { closed, keep } from './agent-runs.ts';
import { agentData, agentRunners, newAgent, nextRun } from './agents.ts';
import { isAdmin } from './auth.ts';
import { config } from './config.ts';
import { ensureImage, requireGvisor, startContainer } from './containers.ts';
import { getAgent } from './db.ts';
import { PORT, ask, connect, waitForPort } from './service.ts';

const PROGRAM = fs.readFileSync(path.join(newAgent, 'window.ts'), 'utf8');
// Runs it, if the image of the agent has what it needs. The hub hears what is missing only once it has
// found the container.
const OPEN = `for program in bun Xvnc matchbox-window-manager google-chrome-stable; do
  command -v $program >/dev/null || missing="$missing\${missing:+,} $program"
done
[ "$missing" ] || exec bun -e "$0"
echo "The container of the agent has no$missing. The lines about the browser in the Dockerfile of a new agent bring what is missing."
sleep 1
exit 1`;
const OPENING_S = 60;
const ASKING_MS = 60_000;
const GIVING_MS = 60_000;
const SESSION_MAX = 20 * 1024 * 1024;
// How soon the browser of an agent has written down what it was given, and since when each had something new.
const WRITTEN_MS = 7000;
const givenAt = new Map<number, number>();

// The window that is open for an agent. Another one takes its place; whoever opened the first knows it by
// its number and is told that it is closed.
type Window = { session: number; key: string; stopping: AbortController; address?: string };
const windows = new Map<number, Window>();

const proof = ({ key }: Window) => ({ authorization: `Bearer ${key}` });

export async function openWindow(agentId: number): Promise<number> {
  closeWindow(agentId);
  const window: Window = { session: crypto.randomInt(2 ** 31), key: crypto.randomBytes(32).toString('base64url'), stopping: new AbortController() };
  windows.set(agentId, window);
  try {
    window.address = await start(agentId, window);
  } catch (e) {
    closeWindow(agentId, window.session);
    throw e;
  }
  return window.session;
}

export function closeWindow(agentId: number, session = windows.get(agentId)?.session): void {
  const window = windows.get(agentId);
  if (!window || window.session !== session) return;
  windows.delete(agentId);
  window.stopping.abort(new Error('The browser was closed.'));
}

function openAt(agentId: number, session: number): Window & { address: string } {
  const window = windows.get(agentId);
  if (window?.session !== session || !window.address) throw new Error('The browser is closed. Open it again.');
  return window as Window & { address: string };
}

async function start(agentId: number, window: Window): Promise<string> {
  const { signal } = window.stopping;
  await wait(Math.max(0, (givenAt.get(agentId) ?? 0) + WRITTEN_MS - Date.now()), undefined, { signal });
  await requireGvisor();
  const image = await ensureImage({ files: getAgent(agentId)!.files, owner: `agent-${agentId}` }, signal);
  signal.throwIfAborted();
  const { id, stream, address } = await startContainer({
    name: `agent-${agentId}-window-${nextRun()}`, image, entrypoint: ['sh', '-c', OPEN, PROGRAM], command: [],
    env: ['HOME=/tmp', `PORT=${PORT}`, `WINDOW_KEY=${window.key}`],
    folders: {}, readOnly: { '/agent': `${agentData(agentId)}/home` },
    io: { port: PORT }, gvisor: true, processors: 2, memoryGb: 4,
  });
  let printed = '';
  const listen = (chunk: Buffer) => { printed = (printed + chunk).slice(-2000); };
  docker.demux(stream, listen, listen);
  const end = () => stream.destroy();
  const gone = closed(stream).then(async () => {
    if (windows.get(agentId) === window) windows.delete(agentId);
    await docker.removeContainer(id).catch((e) => console.error(`Could not remove the browser window of agent ${agentId}: ${e.message}`));
  });
  keep(agentId, { end, gone });
  signal.addEventListener('abort', end);
  if (signal.aborted) end();
  await waitForPort(address!, stream, OPENING_S).catch((e) => { throw signal.aborted ? signal.reason : new Error(`The browser could not be opened. ${printed.trim() || e.message}`); });
  return address!;
}

// Passes the screen on to the page of the admin, and what is done there to the browser.
export async function handleScreen(req: http.IncomingMessage, socket: net.Socket, head: Buffer, agentId: number, session: number): Promise<void> {
  socket.on('error', () => {});
  const refuse = (status: string) => {
    socket.write(`HTTP/1.1 ${status}\r\nConnection: close\r\n\r\n`);
    socket.destroySoon();
  };
  // The page of an agent at a name below that of the hub gets the cookie of the admin sent as well.
  const { origin, host } = req.headers;
  const isOurs = !origin || [host, new URL(config.publicUrl).host].includes(URL.parse(origin)?.host);
  if (!isAdmin(req) || !isOurs) return refuse('403 Forbidden');
  try {
    const window = openAt(agentId, session);
    const asked = Object.fromEntries(Object.entries(req.headers).filter(([name]) => name.startsWith('sec-websocket-')));
    await connect(req, socket, head, window.address, '/', { ...asked, ...proof(window) }, () => {});
  } catch { refuse('404 Not Found'); }
}

// Works in the container of the agent, which is woken for it, and returns what the script has printed.
async function inAgent(agentId: number, work: (run: (script: string, args?: string[], input?: string) => Promise<string>) => Promise<void>): Promise<void> {
  const runner = agentRunners.of(agentId);
  if (runner.state === 'terminal') throw new Error('The terminal of the agent is open. Close it first.');
  await runner.withContainer((container) => work(async (script, args = [], input = '') => {
    const stream = await docker.execInContainer(container, ['sh', '-c', script, ...args]);
    let printed = '';
    const listen = (chunk: Buffer) => { printed = (printed + chunk).slice(-4000); };
    docker.demux(stream, listen, listen);
    const limit = setTimeout(() => stream.destroy(), GIVING_MS);
    stream.write(input);
    await closed(stream);
    clearTimeout(limit);
    return printed.trim() || 'It did not answer in time.';
  }));
}

type Changed = {
  cookies: object[];
  gone: { name: string; domain: string; path: string; secure: boolean }[];
  origins: { origin: string; localStorage: { name: string; value: string }[] }[];
};

// Tells the browser of the agent what is in the file, and then two lists of commands: with the first it has
// all that is new, and the second takes away what is gone and tidies up.
const GIVE = `umask 077
head -c "$1" > "$0" || exit
head -c "$2" | agent-browser batch --bail && echo given
head -c "$3" | agent-browser batch >/dev/null 2>&1
rm -f "$0"`;

// Puts what has changed into the browser of the agent, in a page of its own, so that the one the agent is
// at stays as it is. What a page keeps can only be changed while it is open. Nothing is asked of the
// sites for that: some would lead elsewhere from their first page.
function given({ cookies, gone, origins }: Changed): { file: string; parts: string[] } {
  const file = `/tmp/grimbox-session-${nextRun()}.json`;
  const parts = [
    { cookies, origins: [] },
    [
      ['tab', 'new', 'about:blank'],
      ['state', 'load', file],
      ...origins.flatMap(({ origin, localStorage }) => [
        ['network', 'route', `${origin}/`, '--body', '""'],
        ['open', `${origin}/`],
        ['eval', `localStorage.clear(); for (const { name, value } of ${JSON.stringify(localStorage)}) localStorage.setItem(name, value)`],
      ]),
    ],
    [
      // A cookie is gone when it is set with a time that is over. Without a dot it belongs to one host.
      ...gone.map(({ name, domain, path, secure }) => ['cookies', 'set', name, 'gone', '--path', path, '--expires', '1',
        ...(domain.startsWith('.') ? ['--domain', domain] : ['--url', `http${secure ? 's' : ''}://${domain}${path}`]), ...(secure ? ['--secure'] : [])]),
      ...origins.map(({ origin }) => ['network', 'unroute', `${origin}/`]),
      ['tab', 'close'],
    ],
  ].map((part) => JSON.stringify(part));
  return { file, parts };
}

// Gives the agent what has changed in the session, and closes the window.
export async function saveSession(agentId: number, session: number): Promise<void> {
  const window = openAt(agentId, session);
  await inAgent(agentId, async (run) => {
    const { status, body } = await ask(window.address, { method: 'POST', path: '/', headers: proof(window), signal: AbortSignal.timeout(ASKING_MS), most: SESSION_MAX });
    if (status !== 200) throw new Error(body || 'The browser does not answer.');
    const changed = JSON.parse(body) as Changed;
    if (!Object.values(changed).some((part) => part.length)) return;
    const { file, parts } = given(changed);
    const printed = await run(GIVE, [file, ...parts.map((part) => String(Buffer.byteLength(part)))], parts.join(''));
    if (!/^given$/m.test(printed)) throw new Error(`The browser of the agent did not take the session. ${printed}`);
    givenAt.set(agentId, Date.now());
  });
  closeWindow(agentId, session);
}

// Lets the browser of the agent forget its session and everything else that it keeps, as if it were new, and
// closes the window.
export async function resetSession(agentId: number): Promise<void> {
  await inAgent(agentId, async (run) => {
    const printed = await run('agent-browser close; agent-browser state clear --all && rm -rf "${AGENT_BROWSER_PROFILE:?}" && echo gone');
    if (!/^gone$/m.test(printed)) throw new Error(`The session could not be reset. ${printed}`);
    givenAt.delete(agentId);
  });
  closeWindow(agentId);
}
