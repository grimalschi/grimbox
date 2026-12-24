// Signing the hub in to Claude (HA-14). For a sign-in that lasts a year Claude Code has a command, which
// is made for a person at a terminal: it shows an address to open and waits for the code that is shown
// there. It runs in a container of its own, where the hub reads and types.
// https://code.claude.com/docs/en/authentication#generate-a-long-lived-token
import fs from 'node:fs';
import { newAgentFiles } from './agents.ts';
import { keepSignIn } from './claude.ts';
import { dataFolder, ensureImage, removeBuiltImage, stopContainer } from './containers.ts';
import { Terminal } from './terminal.ts';

// The Claude Code that a new agent gets, and nothing else that an agent has.
const [CLAUDE_CODE] = /@anthropic-ai\/claude-code@[\d.]+/.exec(newAgentFiles[0].content)!;
const IMAGE = { owner: 'claude', files: [{ path: 'Dockerfile', content: `FROM node:24-slim\nRUN npm install -g ${CLAUDE_CODE} && npm cache clean --force\n` }] };
// It breaks its lines where the terminal ends, also in the middle of an address.
const COMMAND = 'stty cols 1000 && exec claude setup-token';
// How long it may take to say something, how long nothing comes when it has said it, and how long it may
// take to show what was typed.
const PATIENCE_MS = 60_000;
const REST_MS = 300;
const ECHO_MS = 2000;

let last: Promise<void> = Promise.resolve();
const terminal = new Terminal({
  what: 'sign-in',
  // One after another.
  instead: (fn) => {
    const next = last.then(fn);
    last = next.catch(() => {});
    return next;
  },
  container: async (stopped) => ({
    name: 'claude',
    image: await ensureImage(IMAGE, stopped),
    // There is no browser that it could open.
    env: ['BROWSER=true', 'TERM=xterm'],
    entrypoint: ['sh', '-c', COMMAND],
    command: [],
    folders: {},
    io: 'terminal',
  }),
  stop: (container) => stopContainer(container, 0),
});

// The sign-in that is going on: its number, and what the command has printed.
let going: { id: number; printed: string } | undefined;

// What was printed as one would read it. Between two words the cursor is often moved on.
const readable = (printed: string) => printed
  .replace(/\x1b\[\d*[CG]/g, ' ')
  .replace(/\x1b\][^\x07]*\x07|\x1b\[[\d;?<>=]*[A-Za-z]|\x1b[()][A-Z\d]|\x1b[=>78]|[\x00-\x08\x0e-\x1f]/g, '');

// Reads on until `sign` stands in what was printed, and returns it.
async function until(s: NonNullable<typeof going>, sign: RegExp): Promise<string> {
  const end = Date.now() + PATIENCE_MS;
  for (;;) {
    const { output, ended, message } = await terminal.read(s.id);
    s.printed += output;
    const text = readable(s.printed);
    if (sign.test(text)) return text;
    if (ended) throw new Error(text.trim().split('\n').at(-1)?.trim() || message);
    if (Date.now() > end) throw new Error('Claude Code did not say in time how the sign-in goes on.');
  }
}

// Begins a sign-in, in place of one that is going on, and returns the address that a person has to open.
export async function startSignIn(): Promise<string> {
  // The first time the image has to be built.
  await ensureImage(IMAGE);
  going = { id: terminal.start(), printed: '' };
  const address = /https:\/\/\S+\/oauth\/authorize\?\S+(?=\s)/;
  return address.exec(await until(going, address))![0];
}

// Ends it with the code that was shown there.
export async function finishSignIn(code: string): Promise<void> {
  const s = going;
  if (!s) throw new Error('No sign-in is going on. Start one first.');
  await terminal.read(s.id, 0);
  s.printed = '';
  // What comes in one piece counts as pasted, Enter included. So that is pressed once the code stands there.
  terminal.write(code, s.id);
  await terminal.read(s.id, ECHO_MS);
  terminal.write('\r', s.id);
  await until(s, /✘|\bsk-ant-/);
  // What stands behind it may come a moment later.
  for (let more = true; more;) {
    const { output } = await terminal.read(s.id, REST_MS);
    s.printed += output;
    more = !!output;
  }
  const text = readable(s.printed);
  const token = /\bsk-ant-[\w-]+(?=\s)/.exec(text)?.[0];
  if (!token) {
    const wrong = text.slice(text.indexOf('✘') + 1).trim().split(/\n\s*\n/)[0].replace(/\s+/g, ' ').trim();
    if (!/to retry/.test(text)) throw new Error(wrong);
    // It needs another code, from another address.
    going = undefined;
    terminal.end(s.id);
    throw new Error(`${wrong} Start again.`);
  }
  going = undefined;
  keepSignIn(token);
  // It takes the place of the one that hubs before this one kept in a folder of all agents.
  await fs.promises.rm(dataFolder('agents/sign-in'), { recursive: true, force: true }).catch((e) => console.error(`The old sign-in to Claude could not be deleted: ${e.message}`));
  // Nobody needs it for a year.
  void endSignIn().then(() => removeBuiltImage(IMAGE.owner, IMAGE.files));
}

export function endSignIn(): Promise<void> {
  terminal.end();
  return last;
}
