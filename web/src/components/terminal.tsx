// A terminal into a container: the sign-in of a connection, or the terminal of an agent.
// It works through the same operations an agent would use: start, read, write, resize, end.
import { useEffect, useRef } from 'react';
import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import '@xterm/xterm/css/xterm.css';
import { op } from '@/lib/api.ts';
import { cn } from '@/lib/utils.ts';

const FONT = "'JetBrains Mono Variable', monospace";
const DARK = { background: '#2b2a27', foreground: '#e9e9e7', cursor: '#e9e9e7' };
const LIGHT = { background: '#ffffff', foreground: '#37352f', cursor: '#37352f', cursorAccent: '#ffffff', selectionBackground: '#2383e238' };

export type TerminalStatus = { state: 'starting' | 'open' | 'lost' | 'ended'; message: string };
export const STARTING: TerminalStatus = { state: 'starting', message: 'Starting…' };

// `operations` is how their names begin, `owner` the input that says whose container it is.
export function ContainerTerminal({ operations, owner, onStatus, light, className }: {
  operations: 'signin' | 'agent_terminal';
  owner: Record<string, number>;
  onStatus: (status: TerminalStatus) => void;
  light?: boolean;
  className?: string;
}) {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const term = new Terminal({
      fontFamily: FONT, fontSize: 13, cursorBlink: true, theme: light ? LIGHT : DARK,
    });
    const fit = new FitAddon();
    term.loadAddon(fit);
    let closed = false;
    // Set while it runs: its number, so that one opened later in another window is left alone.
    let session: number | undefined;
    // What is typed is sent in the order it was typed.
    let sending: Promise<unknown> = Promise.resolve();
    const send = (name: string, input: object = {}) => {
      sending = sending.then(() => session !== undefined && op(`${operations}_${name}`, { ...owner, session, ...input })).catch(() => {});
      return sending;
    };
    // While the page is being made larger or smaller, only the size that it has when the hub has taken the
    // one before is sent.
    let isSending = false;
    const sendSize = async () => {
      if (isSending) return;
      isSending = true;
      for (let sent = ''; session !== undefined && !closed && sent !== `${term.cols} ${term.rows}`;) {
        sent = `${term.cols} ${term.rows}`;
        await send('resize', { columns: term.cols, rows: term.rows });
      }
      isSending = false;
    };
    const typed = term.onData((data) => send('write', { input: data }));
    const resizing = new ResizeObserver(() => { fit.fit(); void sendSize(); });
    const start = setTimeout(async () => {
      try {
        // How many letters there is room for is known once their font is there.
        await document.fonts.load(`13px ${FONT}`);
        if (closed) return;
        term.open(box.current!);
        fit.fit();
        term.focus();
        resizing.observe(box.current!);
        ({ session } = await op(`${operations}_start`, owner));
        if (closed) return send('end');
        void sendSize();
        let begun = false;
        while (!closed) {
          // A hub that cannot be reached for a moment is asked again; what it refuses is the end.
          const r = await op(`${operations}_read`, { ...owner, session }).catch((e) => { if (e.status < 500) throw e; });
          if (!r) {
            onStatus({ state: 'lost', message: 'The hub does not answer. Trying again…' });
            await new Promise((resolve) => setTimeout(resolve, 1000));
            continue;
          }
          if (r.output) term.write(r.output);
          begun ||= !!r.output;
          if (begun) onStatus({ state: 'open', message: 'Running. Type in the terminal.' });
          if (r.ended) { session = undefined; onStatus({ state: 'ended', message: r.message }); break; }
        }
      } catch (e) {
        onStatus({ state: 'ended', message: (e as Error).message });
      }
    });
    return () => {
      closed = true;
      clearTimeout(start);
      resizing.disconnect();
      typed.dispose();
      send('end');
      term.dispose();
    };
  }, []);
  return (
    <div className={cn('flex p-3', light ? 'bg-white' : 'bg-[#2b2a27]', className)} data-testid="terminal">
      <div className="min-w-0 flex-1 overflow-hidden" ref={box} />
    </div>
  );
}
