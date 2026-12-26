// What the web interface has of boxes besides operations (section 12): one WebSocket for each page that is open, over
// which it hears of the chats and says something in them, and the files of a box.
import crypto from 'node:crypto';
import fs from 'node:fs';
import type http from 'node:http';
import type net from 'node:net';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { WebSocketServer, type WebSocket } from 'ws';
import { listFolder, newFile, openFile } from './box-files.ts';
import { UPLOADS, chatsOf, type Viewer } from './chats.ts';
import { getBox, useZone } from './db.ts';
import { HttpError, TYPES, sendJson, strangersHeaders } from './http.ts';
import { WEB } from './places.ts';

// ---------- the connection ----------

const sockets = new WebSocketServer({ noServer: true, maxPayload: 64 * 1024 * 1024, perMessageDeflate: { threshold: 1024 } });
// A connection on which nothing is said is kept open with pings, which proxies want to see, and given up when
// nobody answers them.
const PING_MS = 25_000;
const silent = new WeakSet<WebSocket>();
setInterval(() => {
  for (const socket of sockets.clients) {
    if (silent.has(socket)) socket.terminate();
    silent.add(socket);
    socket.ping();
  }
}, PING_MS).unref();

// By this a page that is open notices that it is outdated.
let version: string | undefined;
const versionOf = () => version ??= crypto.createHash('sha256').update(fs.readFileSync(path.join(WEB, 'index.html'))).digest('base64url').slice(0, 12);

// Short messages in JSON, each with the box that it is about.
export function connectPage(req: http.IncomingMessage, socket: net.Socket, head: Buffer): void {
  sockets.handleUpgrade(req, socket, head, (page) => {
    page.on('pong', () => silent.delete(page));
    page.on('error', () => {});
    const tell = (message: object) => { if (page.readyState === page.OPEN) page.send(JSON.stringify(message)); };
    tell({ version: versionOf() });
    // The boxes that the page has open. What it says of one is done one after the other.
    const open = new Map<number, { viewer: Viewer; before: Promise<void> }>();
    const leave = (box: number) => {
      const it = open.get(box);
      open.delete(box);
      if (it) chatsOf(box).leave(it.viewer);
    };
    page.on('message', (text) => {
      const { box, ...order } = JSON.parse(String(text));
      // It wants to know whether the connection still stands.
      if (order.ping) return tell({ pong: true });
      // Times are meant as they are where people are.
      if (order.zone) return useZone(String(order.zone));
      if (order.leave) return leave(box);
      if (!getBox(box)) return;
      let it = open.get(box);
      if (!it) {
        it = { viewer: { tell: (message) => tell({ box, ...message }) }, before: Promise.resolve() };
        open.set(box, it);
        chatsOf(box).join(it.viewer);
      }
      const { viewer } = it;
      it.before = it.before.then(() => chatsOf(box).obey(viewer, order)).catch((e: any) => viewer.tell({ failed: String(e?.message ?? e) }));
    });
    page.on('close', () => { for (const box of [...open.keys()]) leave(box); });
  });
}

export function closePages(): void {
  for (const socket of sockets.clients) socket.terminate();
}

// ---------- files ----------

// A file of a box may be from a stranger. Nothing is loaded for it when a browser opens it, and nothing in it runs, but
// for a web page that somebody wants to see at work: that is apart from everything and reaches nobody.
const APART = "default-src 'none'; img-src data: blob:; media-src data: blob:; font-src data:; style-src 'unsafe-inline'";
const UPLOAD_MAX = 1024 ** 3;

// Answers a request for /api/files/<box>/<what>: a file, what is in a folder, or a file to be kept.
export async function handleFiles(req: http.IncomingMessage, res: http.ServerResponse, boxId: number, what: string, query: URLSearchParams): Promise<void> {
  if (!getBox(boxId)) throw new HttpError(404, 'There is no such box.');
  const name = query.get('name') ?? '';
  try {
    if (what === 'file' && req.method === 'GET') return await sendFile(boxId, name, query, res);
    if (what === 'folder' && req.method === 'GET') {
      const entries = listFolder(boxId, name || '.').filter((entry) => !['.git', 'node_modules'].includes(entry.name));
      return sendJson(res, 200, entries.sort((a, b) => Number(b.isFolder) - Number(a.isFolder) || a.name.localeCompare(b.name)));
    }
    // A form of another site cannot send this header.
    if (what === 'upload' && req.method === 'POST' && req.headers['x-upload']) {
      if (Number(req.headers['content-length'] ?? 0) > UPLOAD_MAX) throw new HttpError(413, 'The file is too large.');
      const file = `${UPLOADS}/${crypto.randomUUID().slice(0, 8)}/${path.posix.basename(name).replace(/["\n\r\0]/g, ' ') || 'file'}`;
      await pipeline(req, newFile(boxId, file));
      return sendJson(res, 200, { file });
    }
  } catch (e: any) {
    if (['ENOENT', 'ENOTDIR', 'ELOOP', 'EACCES'].includes(e.code)) throw new HttpError(404, 'There is no such file.');
    throw e;
  }
  throw new HttpError(404, 'Not found');
}

async function sendFile(boxId: number, name: string, query: URLSearchParams, res: http.ServerResponse): Promise<void> {
  const { fd, size } = openFile(boxId, name);
  const type = TYPES[path.extname(name).toLowerCase()] ?? (isText(fd) ? 'text/plain; charset=utf-8' : 'application/octet-stream');
  res.writeHead(200, {
    ...strangersHeaders({ 'content-security-policy': APART + (query.has('run') ? "; script-src 'unsafe-inline'" : '') }), 'Content-Type': type, 'Content-Length': size, 'Cache-Control': 'no-cache', 'X-Content-Type-Options': 'nosniff',
    ...(query.has('download') && { 'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(path.posix.basename(name))}` }),
  });
  // It may have grown since.
  await pipeline(fs.createReadStream('', { fd, start: 0, ...(size ? { end: size - 1 } : { end: 0 }) }), res).catch(() => {});
}

// Whether a file begins like a text.
function isText(fd: number): boolean {
  const start = Buffer.alloc(4000);
  return !start.subarray(0, fs.readSync(fd, start, 0, start.length, 0)).includes(0);
}
