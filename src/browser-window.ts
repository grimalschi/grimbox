// The browser of a box for the admin (BR-2): an ordinary Chrome, whose screen the hub passes on. It runs
// in a container of its own, so the box sees nothing of what is typed there. It begins with the session
// of the browser of the box, which is given what has changed when the admin saves it, or forgets all of
// it when the admin resets it.
import crypto from 'node:crypto';
import fs from 'node:fs';
import type http from 'node:http';
import type net from 'node:net';
import path from 'node:path';
import type { Duplex } from 'node:stream';
import { setTimeout as wait } from 'node:timers/promises';
import { WebSocketServer } from 'ws';
import { basisOf, boxRunners, nextRun } from './boxes.ts';
import { startContainer, stopContainer } from './containers.ts';
import { getBox } from './db.ts';
import * as docker from './docker.ts';
import { Lines } from './lines.ts';
import { BUSYBOX, FOLDERS, boxData, ofBox } from './places.ts';
import { closed, keep } from './runs.ts';

const PROGRAM = fs.readFileSync(path.join(ofBox, 'window.ts'), 'utf8');
// Runs it, if the image of the box has what it needs.
const OPEN = `for program in bun Xvnc matchbox-window-manager google-chrome-stable; do
  command -v $program >/dev/null || missing="$missing\${missing:+,} $program"
done
[ "$missing" ] || exec bun -e "$0"
echo "The container of the box has no$missing. The admin can give it the container with a browser."
exit 1`;
// Leads to its screen, which only programs in the container reach.
const TO_SCREEN = [BUSYBOX, 'nc', '127.0.0.1', '5905'];
const OPENING_MS = 60_000;
const ASKING_MS = 60_000;
const GIVING_MS = 60_000;
const SESSION_MAX = 20 * 1024 * 1024;
// How soon the browser of a box has written down what it was given, and since when each had something new.
const WRITTEN_MS = 7000;
const givenAt = new Map<number, number>();
// The window closes by itself when nobody looks at it any more, and when somebody has left it open.
const UNSEEN_MS = 30_000;
const UNUSED_MS = 10 * 60_000;

// ---------- the window ----------

type Changed = {
  cookies: object[];
  gone: { name: string; domain: string; path: string; secure: boolean }[];
  origins: { origin: string; localStorage: { name: string; value: string }[] }[];
};

// The window that is open for a box, with its container and what is new in its session. Another one takes its place;
// whoever opened the first knows it by its number and is told that it is closed.
type Window = { session: number; stopping: AbortController; closing?: NodeJS.Timeout; viewers: number; container?: string; changed?: () => Promise<Changed> };
const windows = new Map<number, Window>();

export async function openWindow(boxId: number): Promise<number> {
  closeWindow(boxId);
  const window: Window = { session: crypto.randomInt(2 ** 31), stopping: new AbortController(), viewers: 0 };
  windows.set(boxId, window);
  try {
    await start(boxId, window);
  } catch (e) {
    closeWindow(boxId, window.session);
    throw e;
  }
  closeIn(boxId, window, UNSEEN_MS);
  return window.session;
}

export function closeWindow(boxId: number, session = windows.get(boxId)?.session): void {
  const window = windows.get(boxId);
  if (!window || window.session !== session) return;
  windows.delete(boxId);
  clearTimeout(window.closing);
  window.stopping.abort(new Error('The browser was closed.'));
}

function closeIn(boxId: number, window: Window, ms: number): void {
  clearTimeout(window.closing);
  window.closing = setTimeout(() => closeWindow(boxId, window.session), ms).unref();
}

function openAt(boxId: number, session: number): Required<Window> {
  const window = windows.get(boxId);
  if (window?.session !== session || !window.changed) throw new Error('The browser is closed. Open it again.');
  return window as Required<Window>;
}

async function start(boxId: number, window: Window): Promise<void> {
  const { signal } = window.stopping;
  await wait(Math.max(0, (givenAt.get(boxId) ?? 0) + WRITTEN_MS - Date.now()), undefined, { signal });
  // It reaches every site, because the admin uses it and not the box.
  const { env, ...basis } = await basisOf({ ...getBox(boxId)!, env: [], sites: null }, signal);
  const { id, stream } = await startContainer({
    ...basis, name: `box-${boxId}-window-${nextRun()}`, command: [BUSYBOX, 'sh', '-c', OPEN, PROGRAM], env: [...env, 'HOME=/tmp'], folders: {}, readOnly: { '/box': `${boxData(boxId)}/home` },
  });
  // It says a line of JSON when it is open, and another whenever it is asked with a line.
  let printed = '';
  let hear: ((line?: string) => void) | undefined;
  const note = (text: string) => { printed = (printed + text).slice(-2000); };
  const lines = new Lines();
  docker.demux(stream, (text) => {
    for (const line of lines.add(text)) if (line.startsWith('{')) hear?.(line); else note(`${line}\n`);
    if (lines.length > SESSION_MAX) stream.destroy();
  }, note);
  const said = (ms: number) => new Promise<any>((resolve, reject) => {
    const limit = setTimeout(() => reject(new Error('It did not answer in time.')), ms);
    hear = (line) => {
      clearTimeout(limit);
      if (line === undefined) reject(new Error('It has ended.')); else resolve(JSON.parse(line));
    };
  });
  const end = () => stream.destroy();
  const gone = closed(stream).then(async () => {
    hear?.();
    if (windows.get(boxId) === window) windows.delete(boxId);
    clearTimeout(window.closing);
    await stopContainer(id, 0).catch((e) => console.error(`Could not remove the browser window of box ${boxId}: ${e.message}`));
  });
  keep(boxId, { end, gone });
  signal.addEventListener('abort', end);
  if (signal.aborted) end();
  await said(OPENING_MS).catch((e) => { throw signal.aborted ? signal.reason : new Error(`The browser could not be opened. ${printed.trim() || e.message}`); });
  window.container = id;
  window.changed = async () => {
    const answer = said(ASKING_MS);
    stream.write('changed\n');
    const { error, ...changed } = await answer;
    if (error) throw new Error(error);
    return changed;
  };
}

// ---------- its screen ----------

const sockets = new WebSocketServer({ noServer: true });
// How much of the screen may wait to be sent. Over a slow line it stands still until that is through.
const WAITING_MAX = 1024 * 1024;
// With these numbers begins what somebody does with the keys, the mouse and the clipboard. The page says
// other things by itself.
const DONE_BY_HAND = [4, 5, 6, 255];

// Passes the screen on to the page of the admin, and what is done there to the browser.
export async function passScreen(req: http.IncomingMessage, socket: net.Socket, head: Buffer, boxId: number, session: number): Promise<void> {
  let window: Required<Window>;
  let screen: Duplex;
  try {
    window = openAt(boxId, session);
    ({ stream: screen } = await docker.execInContainer(window.container, TO_SCREEN));
  } catch {
    socket.write('HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n');
    return socket.destroySoon();
  }
  screen.on('error', () => {});
  socket.on('close', () => screen.destroy());
  if (socket.destroyed) return void screen.destroy();
  sockets.handleUpgrade(req, socket, head, (page) => {
    window.viewers++;
    closeIn(boxId, window, UNUSED_MS);
    docker.pieces(screen, (piece, isError) => {
      if (!isError) page.send(piece, () => { if (page.bufferedAmount < WAITING_MAX) screen.resume(); });
      if (page.bufferedAmount >= WAITING_MAX) screen.pause();
    });
    screen.on('close', () => page.close());
    page.on('error', () => {});
    page.on('message', (said: Buffer) => {
      if (DONE_BY_HAND.includes(said[0])) closeIn(boxId, window, UNUSED_MS);
      screen.write(said);
    });
    page.on('close', () => { if (!--window.viewers) closeIn(boxId, window, UNSEEN_MS); });
  });
}

// ---------- the session of the box ----------

// Works in the container of the box, which is woken for it, and returns what the script has printed.
async function inBox(boxId: number, work: (run: (script: string, args?: string[], input?: string) => Promise<string>) => Promise<void>): Promise<void> {
  const runner = boxRunners.of(boxId);
  await runner.withContainer((container) => work(async (script, args = [], input = '') => {
    const exec = await docker.execInContainer(container, [BUSYBOX, 'sh', '-c', script, ...args], { user: runner.user, workdir: FOLDERS.files });
    exec.stream.write(input);
    return (await docker.finished(exec, GIVING_MS)).trim() || 'It did not answer in time.';
  }));
}

// Tells the browser of the box what is in the file, and then two lists of commands: with the first it has
// all that is new, and the second takes away what is gone and tidies up.
const GIVE = `umask 077
head -c "$1" > "$0" || exit
head -c "$2" | agent-browser batch --bail && echo given
head -c "$3" | agent-browser batch >/dev/null 2>&1
rm -f "$0"`;

// Puts what has changed into the browser of the box, in a page of its own, so that the one the box is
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

// Gives the box what has changed in the session, and closes the window.
export async function saveSession(boxId: number, session: number): Promise<void> {
  const window = openAt(boxId, session);
  await inBox(boxId, async (run) => {
    const changed = await window.changed();
    if (!Object.values(changed).some((part) => part.length)) return;
    const { file, parts } = given(changed);
    const printed = await run(GIVE, [file, ...parts.map((part) => String(Buffer.byteLength(part)))], parts.join(''));
    if (!/^given$/m.test(printed)) throw new Error(`The browser of the box did not take the session. ${printed}`);
    givenAt.set(boxId, Date.now());
  });
  closeWindow(boxId, session);
}

// Lets the browser of the box forget its session and everything else that it keeps, as if it were new, and
// closes the window.
export async function resetSession(boxId: number): Promise<void> {
  await inBox(boxId, async (run) => {
    const printed = await run('agent-browser close; agent-browser state clear --all && rm -rf "${AGENT_BROWSER_PROFILE:?}" && echo gone');
    if (!/^gone$/m.test(printed)) throw new Error(`The session could not be reset. ${printed}`);
    givenAt.delete(boxId);
  });
  closeWindow(boxId);
}
