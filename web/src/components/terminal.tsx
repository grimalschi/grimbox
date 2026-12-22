// A terminal into a container: the sign-in of a connection, or the terminal of an agent.
// It works through the same operations an agent would use: start, read, write, resize, end.
import { useEffect, useRef, useState } from 'react';
import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import '@xterm/xterm/css/xterm.css';
import { op } from '@/lib/api.ts';
import { cn } from '@/lib/utils.ts';
import { Button } from '@/components/ui/button.tsx';

const DARK = { background: '#2b2a27', foreground: '#e9e9e7', cursor: '#e9e9e7' };
const LIGHT = { background: '#ffffff', foreground: '#37352f', cursor: '#37352f', cursorAccent: '#ffffff', selectionBackground: '#2383e238' };

// `operations` is how their names begin, `owner` the input that says whose container it is.
export function ContainerTerminal({ operations, owner, onEnd, light, className }: {
  operations: 'signin' | 'agent_terminal';
  owner: Record<string, number>;
  onEnd: () => void;
  light?: boolean;
  className?: string;
}) {
  const box = useRef<HTMLDivElement>(null);
  const [status, setStatus] = useState({ ended: false, message: 'Starting…' });
  useEffect(() => {
    const term = new Terminal({
      fontFamily: "'JetBrains Mono Variable', monospace", fontSize: 13, cursorBlink: true, theme: light ? LIGHT : DARK,
    });
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.open(box.current!);
    fit.fit();
    term.focus();
    let closed = false;
    // Set while it runs: its number, so that one opened later in another window is left alone.
    let session: number | undefined;
    // What is typed is sent in the order it was typed.
    let sending: Promise<unknown> = Promise.resolve();
    const send = (name: string, input: object = {}) => {
      sending = sending.then(() => session !== undefined && op(`${operations}_${name}`, { ...owner, session, ...input })).catch(() => {});
      return sending;
    };
    const sendSize = () => send('resize', { columns: term.cols, rows: term.rows });
    const typed = term.onData((data) => send('write', { input: data }));
    const onResize = () => { fit.fit(); sendSize(); };
    window.addEventListener('resize', onResize);
    const start = setTimeout(async () => {
      try {
        ({ session } = await op(`${operations}_start`, owner));
        if (closed) return send('end');
        sendSize();
        let begun = false;
        while (!closed) {
          // A hub that cannot be reached for a moment is asked again; what it refuses is the end.
          const r = await op(`${operations}_read`, { ...owner, session }).catch((e) => { if (e.status < 500) throw e; });
          if (!r) {
            setStatus({ ended: false, message: 'The hub does not answer. Trying again…' });
            await new Promise((resolve) => setTimeout(resolve, 1000));
            continue;
          }
          if (r.output) term.write(r.output);
          begun ||= !!r.output;
          if (begun) setStatus({ ended: false, message: 'Running. Type in the terminal.' });
          if (r.ended) { session = undefined; setStatus({ ended: true, message: r.message }); break; }
        }
      } catch (e) {
        setStatus({ ended: true, message: (e as Error).message });
      }
    });
    return () => {
      closed = true;
      clearTimeout(start);
      window.removeEventListener('resize', onResize);
      typed.dispose();
      send('end');
      term.dispose();
    };
  }, []);
  return (
    <div>
      <div className="mb-2 flex items-center justify-between gap-3">
        <div className="text-[13px] whitespace-pre-wrap text-muted-foreground" data-testid="terminal-status">{status.message}</div>
        <Button size="sm" variant="outline" onClick={onEnd}>{status.ended ? 'Close' : 'Stop and close'}</Button>
      </div>
      <div className={cn('h-[380px] overflow-hidden rounded-lg p-3', light ? 'border bg-white' : 'bg-[#2b2a27]', className)} ref={box} data-testid="terminal" />
    </div>
  );
}
