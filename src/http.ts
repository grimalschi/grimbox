// Small pieces every HTTP route of the hub uses.
import type http from 'node:http';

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

// The body as the fields of an HTML form, which is also how OAuth sends a token request.
export async function readForm(req: http.IncomingMessage): Promise<Record<string, string>> {
  return Object.fromEntries(new URLSearchParams(await readText(req, SMALL_BODY)));
}

export function sendJson(res: http.ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(body));
}

export function sendHtml(res: http.ServerResponse, status: number, body: string): void {
  res.writeHead(status, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(body);
}
