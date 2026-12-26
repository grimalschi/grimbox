// A terminal into a container: the sign-in of a connection (CN-8), the one to Claude (AI-1) and the terminal of
// a box (BX-10). What a command prints there and what is typed pass through operations.
import crypto from 'node:crypto';
import type { Duplex } from 'node:stream';
import { StringDecoder } from 'node:string_decoder';

// How long a read waits for new output before it answers with none.
const READ_WAIT_MS = 20_000;
// A terminal nobody has read from or typed into for this long is ended.
const UNATTENDED_MS = 600_000;
// What nobody has read yet is kept up to this many characters.
const UNREAD_MAX = 1_000_000;

// The command, at its terminal.
type AtTerminal = { stream: Duplex; resize: (columns: number, rows: number) => void };

// What a terminal has to know about whose it is.
type Owner = {
  what: 'sign-in' | 'terminal';
  // Starts the command, gives it to `work`, and leaves nothing of it when that is done. `stopped` gives up waiting
  // for it to start.
  run: (work: (it: AtTerminal) => Promise<void>, stopped: AbortSignal) => Promise<void>;
};

// One run of the command. Whoever started it reads and ends it by its number, so that one started
// later, in another window for example, is left alone.
type Session = {
  id: number;
  unread: string;
  ended: boolean;
  message: string;
  wake: (() => void)[];
  stopping: AbortController;
  running?: AtTerminal;
  size?: [number, number];
  unattended?: NodeJS.Timeout;
};

function notify(s: Session): void {
  for (const w of s.wake.splice(0)) w();
}

// Tells the command the size of the terminal it is shown in, once both are known.
function fit({ running, size }: Session): void {
  if (running && size) running.resize(...size);
}

export class Terminal {
  private readonly owner: Owner;
  private session: Session | undefined;

  constructor(owner: Owner) {
    this.owner = owner;
  }

  get open(): boolean {
    return !!this.session && !this.session.ended;
  }

  // Starts the command; one that still runs is ended first.
  start(): number {
    const { what, run } = this.owner;
    this.end();
    const s: Session = { id: crypto.randomInt(2 ** 31), unread: '', ended: false, message: '', wake: [], stopping: new AbortController() };
    this.session = s;
    this.attended(s);
    const ended = () => { s.message = `The ${what} has ended.`; };
    run((it) => this.pass(s, it), s.stopping.signal).then(ended, (e) => {
      if (s.stopping.signal.aborted) ended();
      else s.message = `The ${what} could not run: ${e?.message ?? e}`;
    }).finally(() => {
      s.ended = true;
      clearTimeout(s.unattended);
      notify(s);
    });
    return s.id;
  }

  // Returns what the command has printed since the last read. With nothing new it waits a while first.
  // Here and below, without a number the present run is meant.
  async read(id?: number, patience = READ_WAIT_MS): Promise<{ output: string; ended: boolean; message: string }> {
    const s = this.session;
    if (!s || !this.is(s, id)) return { output: '', ended: true, message: this.none(id) };
    this.attended(s);
    if (!s.unread && !s.ended) {
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, patience);
        s.wake.push(() => { clearTimeout(timer); resolve(); });
      });
    }
    const output = s.unread;
    s.unread = '';
    if (s.ended && this.session === s) this.session = undefined;
    return { output, ended: s.ended, message: s.message };
  }

  write(input: string, id?: number): void {
    const s = this.active(id);
    this.attended(s);
    s.running?.stream.write(input);
  }

  resize(columns: number, rows: number, id?: number): void {
    const s = this.active(id);
    s.size = [columns, rows];
    fit(s);
  }

  // Ends the command, if one runs.
  end(id?: number): void {
    if (this.session && this.is(this.session, id)) this.session.stopping.abort();
  }

  private is(s: Session, id?: number): boolean {
    return id === undefined || s.id === id;
  }

  private none(id?: number): string {
    return this.session && id !== undefined ? `The ${this.owner.what} was started anew elsewhere.` : `No ${this.owner.what} is running here.`;
  }

  private active(id?: number): Session {
    if (!this.session || this.session.ended || !this.is(this.session, id)) throw new Error(this.none(id));
    return this.session;
  }

  // Somebody is there: the terminal is not ended for being left alone.
  private attended(s: Session): void {
    clearTimeout(s.unattended);
    if (s.ended) return;
    s.unattended = setTimeout(() => s.stopping.abort(), UNATTENDED_MS);
    s.unattended.unref();
  }

  // Keeps what the command prints until it ends or is told to.
  private async pass(s: Session, running: AtTerminal): Promise<void> {
    const { signal } = s.stopping;
    await new Promise<void>((resolve) => {
      if (signal.aborted) return resolve();
      signal.addEventListener('abort', () => resolve());
      const { stream } = running;
      for (const event of ['end', 'close']) stream.on(event, () => resolve());
      stream.on('error', () => {});
      const decoder = new StringDecoder('utf8');
      stream.on('data', (chunk: Buffer) => {
        s.unread = (s.unread + decoder.write(chunk)).slice(-UNREAD_MAX);
        notify(s);
      });
      s.running = running;
      fit(s);
    });
    s.running = undefined;
  }
}
