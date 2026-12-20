// The sign-in terminal: the sign-in command of a connection, running in its container.
// It works through the same operations an agent would use: start, read, write, resize, end.
import { useEffect, useRef, useState } from 'react';
import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import '@xterm/xterm/css/xterm.css';
import { op } from '@/lib/api.ts';
import { Button } from '@/components/ui/button.tsx';

export function SignInTerminal({ connectionId, onEnd }: { connectionId: number; onEnd: () => void }) {
  const box = useRef<HTMLDivElement>(null);
  const [status, setStatus] = useState({ ended: false, running: false, message: 'Stopping the server and starting the sign-in command…' });
  useEffect(() => {
    const term = new Terminal({
      fontFamily: "'JetBrains Mono Variable', monospace", fontSize: 13, cursorBlink: true,
      theme: { background: '#2b2a27', foreground: '#e9e9e7', cursor: '#e9e9e7' },
    });
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.open(box.current!);
    fit.fit();
    term.focus();
    let closed = false;
    let started = false;
    // What is typed is sent in the order it was typed.
    let sending: Promise<unknown> = Promise.resolve();
    const send = (name: string, input: object) => { sending = sending.then(() => op(name, { connection_id: connectionId, ...input })).catch(() => {}); };
    const sendSize = () => send('signin_resize', { columns: term.cols, rows: term.rows });
    const typed = term.onData((data) => send('signin_write', { input: data }));
    const onResize = () => { fit.fit(); sendSize(); };
    window.addEventListener('resize', onResize);
    const start = setTimeout(async () => {
      started = true;
      try {
        await op('signin_start', { connection_id: connectionId });
        sendSize();
        while (!closed) {
          const r = await op('signin_read', { connection_id: connectionId });
          if (r.output) {
            term.write(r.output);
            setStatus((s) => (s.running ? s : { ended: false, running: true, message: 'The sign-in command is running. Type in the terminal.' }));
          }
          if (r.ended) { setStatus({ ended: true, running: false, message: r.message }); break; }
        }
      } catch (e) {
        setStatus({ ended: true, running: false, message: (e as Error).message });
      }
    });
    return () => {
      closed = true;
      clearTimeout(start);
      window.removeEventListener('resize', onResize);
      typed.dispose();
      if (started) op('signin_end', { connection_id: connectionId }).catch(() => {});
      term.dispose();
    };
  }, [connectionId]);
  return (
    <div>
      <div className="mb-2 flex items-center justify-between gap-3">
        <div className="text-[13px] text-muted-foreground" data-testid="terminal-status">{status.message}</div>
        <Button size="sm" variant="outline" onClick={onEnd}>{status.ended ? 'Close' : 'Stop and close'}</Button>
      </div>
      <div className="h-[380px] overflow-hidden rounded-lg bg-[#2b2a27] p-3" ref={box} data-testid="terminal" />
    </div>
  );
}
