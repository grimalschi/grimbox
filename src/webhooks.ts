// Webhooks (section 10): addresses on the hub at which services outside reach a box. A program of the box answers,
// or Claude.
import crypto from 'node:crypto';
import type http from 'node:http';
import { commonLimit } from './allowances.ts';
import { limitText, type Answering } from './box-file.ts';
import { config } from './config.ts';
import { get, getBox } from './db.ts';
import { getEntry, keepState, type Entry } from './entries.ts';
import { LARGE_BODY, HttpError, readText, strangersHeaders } from './http.ts';
import { journalEnd, journalStart, wentThrough } from './journal.ts';
import { Late, answerOnce } from './sessions.ts';
import { Broken } from './talk.ts';
import { fit, type Schema } from './values.ts';

type Webhook = Entry<'webhooks'>;

// ---------- the address (WH-1) ----------

export const webhookAddress = ({ state }: Webhook) => `${config.publicUrl}/hook/${state.key}`;
export const newAddress = (id: number) => keepState('webhooks', id, { key: crypto.randomBytes(24).toString('base64url') });

function webhookAt(key: string): Webhook | undefined {
  const row = get<{ id: number }>(`SELECT id FROM entries WHERE section = 'webhooks' AND says IS NOT NULL AND json_extract(state, '$.key') = ?`, key);
  return row && getEntry('webhooks', row.id);
}

export const webhookInWords = ({ says, state: { error } }: Webhook): [string, string[]] =>
  [`${says!.run ? 'a program answers' : 'you answer'}, up to ${limitText(says!.limit ?? commonLimit())}. The admin finds its address on the page of the box.`, error ? [`It failed the last time: ${error}`] : []];

// ---------- what came ----------

// What a body says, as far as the hub understands it: JSON, or the fields of a form. Without a body it is what
// stands in the address.
function saidIn(req: http.IncomingMessage, text: string, query: Record<string, string>): unknown {
  if (!text) return query;
  if (/^application\/x-www-form-urlencoded/.test(req.headers['content-type'] ?? '')) return Object.fromEntries(new URLSearchParams(text));
  try { return JSON.parse(text); } catch { return text; }
}

// Leaves out what is not asked for.
function askedFor(schema: Schema, value: any): any {
  if (Array.isArray(value)) return schema.items ? value.map((item) => askedFor(schema.items, item)) : value;
  if (!value || typeof value !== 'object' || !schema.properties) return value;
  return Object.fromEntries(Object.entries<Schema>(schema.properties).filter(([name]) => Object.hasOwn(value, name)).map(([name, field]) => [name, askedFor(field, value[name])]));
}

// What Claude is given when the webhook does not say what has to come may not be longer than this.
const UNASKED_MAX = 100_000;

// ---------- answering ----------

type Answer = { status: number; headers: Record<string, string>; body: string };
const inJson = (value: unknown, status = 200): Answer => ({ status, headers: { 'content-type': 'application/json' }, body: JSON.stringify(value) });

// What a program answers is a status, headers and a body, each of which can be left out, or the body alone (WH-2).
function inFull(said: unknown): Answer {
  const parts: any = said && typeof said === 'object' && !Array.isArray(said) ? said : { body: said };
  const { status = 200, headers, body = '', ...more } = parts;
  if (Object.keys(more).length || !Number.isInteger(status) || status < 200 || status > 599) return inJson(said);
  const its = Object.fromEntries(Object.entries(headers ?? {}).map(([name, value]) => [name.toLowerCase(), String(value)]));
  return typeof body === 'string' ? { status, headers: its, body } : { status, headers: { 'content-type': 'application/json', ...its }, body: JSON.stringify(body) };
}

// ---------- the limit (WH-7) ----------

// Until when no other refused request of a webhook is written down.
const noted = new Map<number, number>();

// In how many seconds a webhook takes the next request; none when it takes one now. Nobody is asked, because whoever calls
// cannot wait for that. The first request that is refused stands in the journal, and no other until the time of the limit is
// over: a stranger could fill it otherwise.
function closedFor({ id, box_id: boxId, name, says, state }: Webhook, who: string): number {
  const limit = says!.limit ?? commonLimit();
  const tool = `webhooks.${name}`;
  const time = limit.seconds * 1000;
  const first = get<{ went: number }>('SELECT went FROM journal WHERE connection_id IS NULL AND called_id = ? AND tool = ? AND went > ? ORDER BY went DESC LIMIT 1 OFFSET ?', boxId, tool, Date.now() - time, limit.count - 1);
  if (!first) return 0;
  const why = `more than ${limitText(limit)} came, and the others were refused`;
  if ((noted.get(id) ?? 0) <= Date.now()) {
    noted.set(id, Date.now() + time);
    journalEnd(journalStart({ label: who }, { label: getBox(boxId)!.name, boxId }, tool, {}), Date.now(), 'refused', `Refused: ${why}.`);
  }
  if (state.error !== why) keepState('webhooks', id, { last: Date.now(), error: why });
  return Math.max(1, Math.ceil((first.went + time - Date.now()) / 1000));
}

// ---------- a request ----------

// Answers a request for /hook/<key>…
export async function handleWebhook(req: http.IncomingMessage, res: http.ServerResponse, key: string, rest: string): Promise<void> {
  const send = ({ status, headers, body }: Answer) => {
    if (res.headersSent || res.destroyed) return;
    // The browser treats what a box answers as a stranger to the hub (WH-5).
    res.writeHead(status, strangersHeaders(headers)).end(body);
  };
  const fail = (status: number, error: string) => send(inJson({ error }, status));
  const webhook = webhookAt(key);
  if (!webhook) return fail(404, 'There is nothing at this address.');
  const { id, box_id: boxId, name, says } = webhook;
  if (says!.text && req.method !== 'POST') return fail(405, 'This webhook is called with POST.');
  const who = `Webhook: ${says!.title}`;
  const isClosed = () => {
    const seconds = closedFor(webhook, who);
    if (seconds) {
      res.setHeader('Retry-After', seconds);
      fail(429, 'Too many requests have come. Try again later.');
    }
    return seconds > 0;
  };
  if (isClosed()) return;

  let text: string;
  try { text = await readText(req, LARGE_BODY); } catch (e: any) { return fail(e instanceof HttpError ? e.status : 400, e.message); }
  const url = new URL(rest || '/', 'http://hub');
  const query = Object.fromEntries(url.searchParams);
  let came = saidIn(req, text, query);
  if (says!.input) {
    try { came = fit(says!.input, askedFor(says!.input, came)); } catch (e: any) { return fail(400, `What came does not fit: ${e.message}.`); }
  } else if (says!.text && text.length > UNASKED_MAX) return fail(413, 'What came is too long.');

  // Others can have come while this one was read.
  if (isClosed()) return;
  const started = Date.now();
  // A cookie would be of whatever else stands on the address of the hub.
  const { cookie, ...headers } = req.headers;
  const request = { method: req.method, path: url.pathname, query, headers, body: text };
  const jid = journalStart({ label: who }, { label: getBox(boxId)!.name, boxId }, `webhooks.${name}`, says!.run ? { method: req.method, path: url.pathname, query, body: text } : came);
  wentThrough(jid);
  const over = (error?: string) => {
    keepState('webhooks', id, { last: started, error });
    journalEnd(jid, started, error ? 'failed' : 'ok', error);
  };
  const { title, input = { type: 'object' }, output, run, text: words, ephemeral } = says!;
  const asks: Answering = { name, description: title, input, output, session: false, ephemeral, approval: false, run, text: words };
  try {
    const answering = answerOnce({
      boxId, asks, who: `A service outside has called your webhook “${title}”.`, label: `${getBox(boxId)!.name} (webhook ${name})`, depth: 1, signal: new AbortController().signal,
    }, run ? request : came && typeof came === 'object' ? came : { body: came }, jid);
    // Whoever is told nothing does not have to wait for it (WH-3).
    if (!run && !output) send(inJson({ taken: true }, 202));
    const { error, result } = await answering;
    if (error) throw new Error(error);
    over();
    send(run ? inFull(result) : inJson(result));
  } catch (e: any) {
    const why = String(e?.message ?? e).replace(/^(?:Refused|Failed): /, '').replace(/\.$/, '');
    over(why);
    // What was printed or said instead of an answer is not for strangers.
    fail(e instanceof Late ? 504 : 502, `The box could not answer${e instanceof Broken ? '' : `: ${why.split('\n')[0]}`}.`);
  }
}
