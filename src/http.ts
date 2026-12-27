// Small pieces every HTTP route of the hub uses.
import http from 'node:http';
import https from 'node:https';
import type { Transform } from 'node:stream';

// A request the hub answers with this status and message instead of serving it.
export class HttpError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

// What a request may carry before the hub knows who sent it, and after.
export const SMALL_BODY = 64 * 1024;
export const LARGE_BODY = 10 * 1024 * 1024;

export async function readText(req: http.IncomingMessage, limit: number): Promise<string> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const c of req) {
    size += c.length;
    if (size > limit) throw new HttpError(413, 'The request is too large.');
    chunks.push(c);
  }
  return Buffer.concat(chunks).toString('utf8');
}

// The body as JSON; an empty body is no input.
export async function readJson(req: http.IncomingMessage, limit: number): Promise<any> {
  const text = await readText(req, limit);
  if (!text) return undefined;
  try { return JSON.parse(text); } catch { throw new HttpError(400, 'The request is not valid JSON.'); }
}

// What files are, by the ends of their names.
export const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.woff2': 'font/woff2', '.svg': 'image/svg+xml', '.json': 'application/json', '.md': 'text/markdown; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8', '.csv': 'text/csv; charset=utf-8', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp', '.avif': 'image/avif', '.pdf': 'application/pdf',
  '.mp4': 'video/mp4', '.webm': 'video/webm', '.mov': 'video/quicktime', '.mp3': 'audio/mpeg', '.m4a': 'audio/mp4', '.wav': 'audio/wav', '.ogg': 'audio/ogg',
};

export const takesGzip = (req: http.IncomingMessage) => /\bgzip\b/.test(String(req.headers['accept-encoding']));

export function sendJson(res: http.ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(body));
}

// ---------- strangers on the address of the hub ----------

// What a box answers, or has among its files, stands on the address of the hub, so the browser is told to treat it as
// a stranger there: it has no cookies and no storage, and it cannot reach the hub's own pages.
const SANDBOX = 'sandbox allow-scripts allow-forms allow-popups allow-popups-to-escape-sandbox allow-modals allow-downloads';
// What an answer may say. Anything else, such as a cookie, would hold for the hub's own pages too. To some
// proxies, others are orders about files of the machine.
const ANSWER_HEADERS = /^(?:content-(?!security).*|x-(?!frame-options|accel-|sendfile|lighttpd-).*|accept-ranges|cache-control|etag|expires|last-modified|link|location|retry-after|vary)$/;

export function strangersHeaders(headers: http.IncomingHttpHeaders): http.OutgoingHttpHeaders {
  return {
    ...Object.fromEntries(Object.entries(headers).filter(([name]) => ANSWER_HEADERS.test(name))),
    'Content-Security-Policy': [SANDBOX, ...[headers['content-security-policy'] ?? []].flat()],
    'Referrer-Policy': 'no-referrer',
  };
}

// ---------- passing on ----------

// Headers that belong to one connection and are not passed on, in either direction.
const HOP_BY_HOP = new Set(['connection', 'keep-alive', 'proxy-connection', 'te', 'trailer', 'upgrade']);

export function passedOn(headers: http.IncomingHttpHeaders): http.OutgoingHttpHeaders {
  const out: http.OutgoingHttpHeaders = {};
  for (const [k, v] of Object.entries(headers)) if (!HOP_BY_HOP.has(k) && v !== undefined) out[k] = v;
  return out;
}

// How long the hub waits for the answer to a request (RUN-10).
const ANSWER_MS = 3_600_000;

type Pass = {
  // The headers of the answer to `to`, made of the ones it has.
  answerHeaders?: (headers: http.IncomingHttpHeaders) => http.OutgoingHttpHeaders;
  // Looks at what `from` says on its way. An error of it ends the request.
  through?: Transform;
  // Takes care of an answer that is not to be passed on as it is; undefined for one that is.
  instead?: (answer: http.IncomingMessage) => Promise<void> | undefined;
};

// Sends `from` to an address and the answer to `to`. Resolves when the answer has been passed on.
export function pipe(from: http.IncomingMessage, to: http.ServerResponse, address: string, path: string, headers: http.OutgoingHttpHeaders, { answerHeaders = passedOn, through, instead }: Pass = {}): Promise<void> {
  return new Promise((resolve, reject) => {
    // The caller may have gone away meanwhile.
    if (to.destroyed) return resolve();
    let answered = false;
    const { hostname, port, protocol } = new URL(address);
    const out = (protocol === 'https:' ? https : http).request({ host: hostname, port, method: from.method, path, headers }, (answer) => {
      answered = true;
      const other = instead?.(answer);
      if (other) return void other.then(resolve, reject);
      try {
        // Below 200 it is no answer: something else would follow, which nobody asked for.
        if (answer.statusCode! < 200) throw new Error(`It answered with status ${answer.statusCode}.`);
        to.writeHead(answer.statusCode!, answerHeaders(answer.headers));
      } catch (e) {
        out.destroy();
        return reject(e);
      }
      answer.pipe(to);
      answer.on('end', resolve);
      answer.on('error', reject);
    });
    out.on('error', reject);
    out.on('close', () => { if (!answered) reject(new Error('It closed the connection without an answer.')); });
    out.setTimeout(ANSWER_MS, () => out.destroy(new Error('There was no answer in time.')));
    // The caller went away: stop waiting for the answer.
    to.on('close', () => {
      if (!to.writableFinished) out.destroy();
      resolve();
    });
    if (!through) return void from.pipe(out);
    through.on('error', (e) => { reject(e); out.destroy(); });
    from.pipe(through).pipe(out);
  });
}
