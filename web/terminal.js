// The sign-in terminal: xterm.js in the page, the sign-in command in the connection's container.
import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import { html, useEffect, useRef, useState } from './lib.js';

export function SignInTerminal({ connectionId, onEnd }) {
  const box = useRef(null);
  const [status, setStatus] = useState({ state: 'connecting', message: 'Connecting…' });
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
    const ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/api/connections/${connectionId}/terminal`);
    ws.binaryType = 'arraybuffer';
    const sendSize = () => { if (ws.readyState === 1) ws.send(JSON.stringify({ resize: [term.cols, term.rows] })); };
    ws.onopen = sendSize;
    ws.onmessage = (ev) => {
      if (typeof ev.data === 'string') {
        const s = JSON.parse(ev.data);
        setStatus(s);
        if (s.state === 'running') { sendSize(); term.focus(); }
      } else {
        term.write(new Uint8Array(ev.data));
      }
    };
    ws.onclose = () => setStatus((s) => (s.state === 'ended' ? s : { state: 'ended', message: 'The terminal was closed.' }));
    const input = term.onData((d) => { if (ws.readyState === 1) ws.send(JSON.stringify({ input: d })); });
    const onResize = () => { fit.fit(); sendSize(); };
    window.addEventListener('resize', onResize);
    return () => {
      window.removeEventListener('resize', onResize);
      input.dispose();
      ws.close();
      term.dispose();
    };
  }, [connectionId]);
  const ended = status.state === 'ended';
  return html`<div>
    <div class="row" style="margin-bottom:10px">
      <div class="small ${ended ? '' : 'muted'}" data-testid="terminal-status">${status.state === 'running' ? 'The sign-in command is running. Type in the terminal.' : status.message}</div>
      <button class="btn small fixed" onClick=${onEnd}>${ended ? 'Close' : 'Stop and close'}</button>
    </div>
    <div class="terminal" ref=${box} data-testid="terminal"></div>
  </div>`;
}
