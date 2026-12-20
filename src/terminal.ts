// The sign-in terminal on the page of a connection (section 13), carried over a WebSocket.
import type http from 'node:http';
import type { Duplex } from 'node:stream';
import { WebSocketServer, type WebSocket } from 'ws';
import { isAdmin } from './auth.ts';
import { getConnection, getServer } from './db.ts';
import { runner } from './runtime.ts';
import * as docker from './docker.ts';

const wss = new WebSocketServer({ noServer: true });
const busy = new Set<number>();

function status(ws: WebSocket, state: string, message: string): void {
  if (ws.readyState === ws.OPEN) ws.send(JSON.stringify({ state, message }));
}

export function handleTerminalUpgrade(req: http.IncomingMessage, socket: Duplex, head: Buffer, connectionId: number): void {
  if (!isAdmin(req)) {
    socket.end('HTTP/1.1 401 Unauthorized\r\n\r\n');
    return;
  }
  wss.handleUpgrade(req, socket, head, (ws) => session(ws, connectionId));
}

function session(ws: WebSocket, id: number): void {
  const conn = getConnection(id);
  const server = conn && getServer(conn.server_id);
  if (!server || !server.signin.length) {
    status(ws, 'ended', 'This connection has no sign-in command.');
    ws.close();
    return;
  }
  if (busy.has(id)) {
    status(ws, 'ended', 'A sign-in for this connection is already open in another window.');
    ws.close();
    return;
  }
  busy.add(id);
  let size: [number, number] | undefined;
  let container: string | undefined;
  let stream: Duplex | undefined;
  ws.on('message', (data, isBinary) => {
    if (isBinary) return;
    let msg: any;
    try { msg = JSON.parse(String(data)); } catch { return; }
    if (typeof msg.input === 'string') stream?.write(msg.input);
    if (Array.isArray(msg.resize)) {
      size = [Number(msg.resize[0]), Number(msg.resize[1])];
      if (container) docker.resizeContainer(container, size[1], size[0]);
    }
  });
  status(ws, 'starting', 'Stopping the server and starting the sign-in command…');
  runner(id).signIn((cid, s) => new Promise<void>((resolve) => {
    container = cid;
    stream = s;
    if (size) docker.resizeContainer(cid, size[1], size[0]);
    status(ws, 'running', '');
    s.on('data', (chunk: Buffer) => { if (ws.readyState === ws.OPEN) ws.send(chunk, { binary: true }); });
    const done = () => resolve();
    s.on('end', done);
    s.on('close', done);
    ws.on('close', done);
    if (ws.readyState !== ws.OPEN) done();
  })).then(
    () => { status(ws, 'ended', 'The sign-in command has ended. The server starts again with the next call.'); },
    (e) => { status(ws, 'ended', `The sign-in could not run: ${e?.message ?? e}`); },
  ).finally(() => {
    busy.delete(id);
    ws.close();
  });
}
