// A function for the tests: an HTTP server on the port given in PORT, without dependencies.
// Ordinary requests are answered with what the function received and how many it has served,
// a number it keeps in /data. Approval requests are decided by the text of the call.
import http from 'node:http';
import fs from 'node:fs';

const COUNT = '/data/count';
const EVENTS = '/data/events.jsonl';
const ENDED = '/data/ended.jsonl';
let count = 0;
try { count = Number(fs.readFileSync(COUNT, 'utf8')); } catch { /* first start */ }

async function read(req) {
  const chunks = [];
  for await (const c of req) chunks.push(c);
  return Buffer.concat(chunks).toString('utf8');
}

const server = http.createServer(async (req, res) => {
  const body = await read(req);
  const json = (status, value) => {
    res.writeHead(status, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(value));
  };

  // How a request ended.
  if (req.headers['ce-type'] === 'grimbox.approval.ended') {
    const event = JSON.parse(body);
    fs.appendFileSync(ENDED, `${JSON.stringify({ ...event, ce_id: req.headers['ce-id'] })}\n`);
    return json(String(event.arguments.text).includes('fail') ? 500 : 200, {});
  }

  if (req.headers['ce-type'] === 'grimbox.approval.requested') {
    const event = JSON.parse(body);
    const headers = { id: req.headers['ce-id'], source: req.headers['ce-source'], specversion: req.headers['ce-specversion'] };
    fs.appendFileSync(EVENTS, `${JSON.stringify({ ...event, headers, path: req.url, method: req.method })}\n`);
    const text = String(event.arguments.text ?? event.arguments.sites?.[0] ?? '');
    if (text.startsWith('auto')) return json(200, { decision: 'approve' });
    if (text.startsWith('deny')) return json(200, { decision: 'reject' });
    if (text.startsWith('always')) return json(200, { decision: 'always' });
    if (text.startsWith('fail')) return json(500, { error: 'The approver is broken.' });
    if (text.startsWith('advise')) return void setTimeout(() => json(200, { message: `It only adds a note. ${process.env.SECRET ?? ''}`.trim() }), 1500);
    if (text.startsWith('perhaps')) return json(200, { decision: 'perhaps', message: 'Hard to say.' });
    if (text.startsWith('later')) {
      // Decides a moment after answering, by calling the address it was given.
      setTimeout(() => fetch(event.approve_url, { method: 'POST' }).catch((e) => console.log(`could not reach the hub: ${e.message}`)), 300);
      return json(200, {});
    }
    if (text.startsWith('slowly')) {
      // Takes a while to pass the request on, as a messenger may.
      setTimeout(() => { fs.appendFileSync(ENDED, `${JSON.stringify({ passed_on: event.id })}\n`); json(200, {}); }, 1500);
      return;
    }
    if (text.startsWith('hold')) {
      // Keeps the request open, as a function that waits for a person would.
      res.on('close', () => console.log('the held request was let go'));
      return;
    }
    return json(200, {});
  }

  if (req.url === '/teapot') {
    res.writeHead(418, { 'Content-Type': 'text/plain', 'X-Made-By': 'the function' });
    res.end('short and stout');
    return;
  }

  count++;
  fs.writeFileSync(COUNT, String(count));
  console.log(`${req.method} ${req.url}`);
  json(200, {
    name: process.env.NAME ?? null,
    secret_is_set: !!process.env.SECRET,
    method: req.method,
    url: req.url,
    forwarded: req.headers.forwarded ?? null,
    prefix: req.headers['x-forwarded-prefix'] ?? null,
    custom: req.headers['x-custom'] ?? null,
    body,
    count,
  });
});

server.listen(Number(process.env.PORT), () => console.log(`listening on ${process.env.PORT}`));
// A careless function prints what it was told to keep.
if (process.env.PRINT_SECRET) console.log(`my secret is ${process.env.SECRET}`);
process.on('SIGTERM', () => {
  fs.writeFileSync('/data/last-stop.txt', `stopped after ${count} requests`);
  process.exit(0);
});
