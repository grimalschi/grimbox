// The sign-in terminal: xterm.js in the page, the sign-in command in the connection's container (SI-2).
// It works through the same operations an agent would use: start, read, write, resize, end.
import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import { html, useEffect, useRef, useState, op } from './lib.js';

export function SignInTerminal({ connectionId, onEnd }) {
  const box = useRef(null);
  const [status, setStatus] = useState({ ended: false, message: 'Stopping the server and starting the sign-in command…' });
  useEffect(() => {
    const term = new Terminal({
      fontFamily: "'JetBrains Mono', monospace", fontSize: 13, cursorBlink: true,
      theme: { background: '#1E1E1C', foreground: '#ECECE6' },
    });
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.open(box.current);
    fit.fit();
    term.focus();
    let closed = false;
    // What is typed is sent in the order it was typed.
    let sending = Promise.resolve();
    const send = (name, input) => { sending = sending.then(() => op(name, { connection_id: connectionId, ...input })).catch(() => {}); };
    const sendSize = () => send('signin_resize', { columns: term.cols, rows: term.rows });
    const input = term.onData((data) => send('signin_write', { input: data }));
    const onResize = () => { fit.fit(); sendSize(); };
    window.addEventListener('resize', onResize);
    (async () => {
      try {
        await op('signin_start', { connection_id: connectionId });
        sendSize();
        while (!closed) {
          const r = await op('signin_read', { connection_id: connectionId });
          if (r.output) {
            term.write(r.output);
            setStatus((s) => (s.running ? s : { ended: false, running: true, message: 'The sign-in command is running. Type in the terminal.' }));
          }
          if (r.ended) { setStatus({ ended: true, message: r.message }); break; }
        }
      } catch (e) {
        setStatus({ ended: true, message: e.message });
      }
    })();
    return () => {
      closed = true;
      window.removeEventListener('resize', onResize);
      input.dispose();
      op('signin_end', { connection_id: connectionId }).catch(() => {});
      term.dispose();
    };
  }, [connectionId]);
  return html`<div>
    <div class="row" style="margin-bottom:10px">
      <div class="small ${status.ended ? '' : 'muted'}" data-testid="terminal-status">${status.message}</div>
      <button class="btn small fixed" onClick=${onEnd}>${status.ended ? 'Close' : 'Stop and close'}</button>
    </div>
    <div class="terminal" ref=${box} data-testid="terminal"></div>
  </div>`;
}
