// The HTTP API of the hub (AD-6): one request calls one operation by its name, with the input as
// JSON. The web interface uses it, and the admin's own scripts can in the same way.
import type http from 'node:http';
import { checkPassword, endSession, isAdmin, newSession, REFUSED } from './auth.ts';
import { callOperation, OpError } from './operations/registry.ts';
import { readJson, sendJson as send, SMALL_BODY, LARGE_BODY } from './http.ts';
import { handleFiles } from './live.ts';

const STATUS: Record<OpError['kind'], number> = { invalid: 400, missing: 404, conflict: 409 };

export async function handleApi(req: http.IncomingMessage, res: http.ServerResponse, name: string, query: URLSearchParams): Promise<void> {
  if (name === 'session' && req.method === 'GET') return send(res, 200, { signed_in: isAdmin(req) });
  const files = /^files\/(\d{1,15})\/(\w+)$/.exec(name);
  if (files) {
    if (!isAdmin(req)) return send(res, 401, { error: 'Sign in first.' });
    return handleFiles(req, res, Number(files[1]), files[2], query);
  }
  if (req.method !== 'POST') return send(res, 405, { error: 'The API answers POST requests.' });
  // To the browser a page at a name below that of the hub is of the same site, which gets the cookie sent.
  if (/-site$/.test(String(req.headers['sec-fetch-site']))) return send(res, 403, { error: 'Only the pages of the hub use its API in a browser.' });
  // A request another web site makes the browser send cannot carry this content type.
  if (!(req.headers['content-type'] ?? '').startsWith('application/json')) return send(res, 415, { error: 'Send the input as JSON.' });

  // The session of the web interface (AD-3): a request with the password opens it.
  if (name === 'login') {
    const body = await readJson(req, SMALL_BODY);
    const password = checkPassword(typeof body?.password === 'string' ? body.password : '');
    if (password === 'refused') return send(res, 429, { error: REFUSED });
    if (password === 'wrong') return send(res, 401, { error: 'The password is not correct.' });
    newSession(res);
    return send(res, 200, { ok: true });
  }
  if (name === 'logout') {
    endSession(req, res);
    return send(res, 200, { ok: true });
  }

  // The input is read only now that the hub knows the admin sent it.
  if (!isAdmin(req)) return send(res, 401, { error: 'Sign in first.' });
  const input = await readJson(req, LARGE_BODY);
  try {
    send(res, 200, await callOperation(name, input));
  } catch (e: any) {
    if (e instanceof OpError) return send(res, STATUS[e.kind], { error: e.message });
    console.error(e);
    send(res, 500, { error: e?.message ?? String(e) });
  }
}
