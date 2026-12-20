// Sign-in through a terminal (section 13): the sign-in command runs in the container of the
// connection, and what it prints and what is typed pass through operations (SI-2).
import { StringDecoder } from 'node:string_decoder';
import * as docker from './docker.ts';
import { runners } from './runtime.ts';

// How long a read waits for new output before it answers with none.
const READ_WAIT_MS = 20_000;
// A sign-in nobody has read from or typed into for this long is ended (SI-3).
const UNATTENDED_MS = 600_000;
// What nobody has read yet is kept up to this many characters.
const UNREAD_MAX = 1_000_000;

type SignIn = {
  unread: string;
  ended: boolean;
  message: string;
  wake: (() => void)[];
  write: (input: string) => void;
  resize: (columns: number, rows: number) => void;
  size: [number, number] | undefined;
  unattended: NodeJS.Timeout | undefined;
};

const signIns = new Map<number, SignIn>();

function notify(s: SignIn): void {
  for (const w of s.wake.splice(0)) w();
}

// Somebody is there: the sign-in is not ended for being left alone.
function attended(connectionId: number, s: SignIn): void {
  clearTimeout(s.unattended);
  if (s.ended) return;
  s.unattended = setTimeout(() => endSignIn(connectionId), UNATTENDED_MS);
  s.unattended.unref();
}

// Starts the sign-in command in place of the server. Calls of tools that arrive meanwhile wait (SI-3).
export function startSignIn(connectionId: number): void {
  const running = signIns.get(connectionId);
  if (running && !running.ended) throw new Error('A sign-in for this connection is already running.');
  const s: SignIn = { unread: '', ended: false, message: '', wake: [], write: () => {}, resize: () => {}, size: undefined, unattended: undefined };
  signIns.set(connectionId, s);
  attended(connectionId, s);
  runners.of(connectionId).signIn((terminal) => {
    const decoder = new StringDecoder('utf8');
    terminal.stream.on('data', (chunk: Buffer) => {
      s.unread = (s.unread + decoder.write(chunk)).slice(-UNREAD_MAX);
      notify(s);
    });
    terminal.stream.on('error', () => {});
    s.write = (input) => { terminal.stream.write(input); };
    s.resize = (columns, rows) => { docker.resizeContainer(terminal.id, rows, columns); };
    if (s.size) s.resize(...s.size);
  }).then(
    () => { s.message = 'The sign-in command has ended. The server starts again with the next call.'; },
    (e) => { s.message = `The sign-in could not run: ${e?.message ?? e}`; },
  ).finally(() => {
    s.ended = true;
    clearTimeout(s.unattended);
    notify(s);
  });
}

// Returns what the command has printed since the last read. With nothing new it waits a while first.
export async function readSignIn(connectionId: number): Promise<{ output: string; ended: boolean; message: string }> {
  const s = signIns.get(connectionId);
  if (!s) return { output: '', ended: true, message: 'No sign-in is running for this connection.' };
  attended(connectionId, s);
  if (!s.unread && !s.ended) {
    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, READ_WAIT_MS);
      s.wake.push(() => { clearTimeout(timer); resolve(); });
    });
  }
  const output = s.unread;
  s.unread = '';
  if (s.ended && signIns.get(connectionId) === s) signIns.delete(connectionId);
  return { output, ended: s.ended, message: s.message };
}

function active(connectionId: number): SignIn {
  const s = signIns.get(connectionId);
  if (!s || s.ended) throw new Error('No sign-in is running for this connection.');
  return s;
}

export function writeSignIn(connectionId: number, input: string): void {
  const s = active(connectionId);
  attended(connectionId, s);
  s.write(input);
}

export function resizeSignIn(connectionId: number, columns: number, rows: number): void {
  const s = active(connectionId);
  s.size = [columns, rows];
  s.resize(columns, rows);
}

export function endSignIn(connectionId: number): void {
  runners.of(connectionId).endSignIn();
}
