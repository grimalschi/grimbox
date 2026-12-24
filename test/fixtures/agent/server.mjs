// A small interface of an agent: tells what a request looked like when it arrived, says back what
// is said over a WebSocket (or never answers, at /silent), is busy and has unread chats when told so,
// keeps a count in its folder, and what the hub says in its only chat, which is called `known`.
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';

const COUNT = '/workspace/count';
let count = fs.existsSync(COUNT) ? Number(fs.readFileSync(COUNT, 'utf8')) : 0;
let busy = false;
let unread;
let schedule;

// What a page of the interface can reach in the browser, written into the page.
const PAGE = `<!doctype html><meta charset="utf-8"><title>An interface</title><h1>An interface</h1><pre id="reached"></pre>
<script type="module">
const tries = {
  'the page around it': () => parent.document.title,
  cookies: () => document.cookie,
  storage: () => localStorage.length,
  'the API of the hub': async () => (await fetch('/api/connection_list', { method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' }, body: '{}' })).status,
  'its own container': async () => (await (await fetch('own', { method: 'PUT', headers: { 'X-Custom': 'kept' } })).json()).headers['x-custom'],
};
const reached = {};
for (const [what, attempt] of Object.entries(tries)) {
  try { reached[what] = await attempt(); } catch { reached[what] = 'refused'; }
}
document.querySelector('#reached').textContent = JSON.stringify(reached);
</script>`;

const server = http.createServer((req, res) => {
  if (req.url === '/ping') return res.end(JSON.stringify({ status: busy ? 'HealthyBusy' : 'Healthy', unread, schedule }));
  if (req.url === '/long.css' || req.url === '/long.png') {
    const body = 'a { color: red }\n'.repeat(500);
    res.writeHead(200, { 'Content-Type': req.url.endsWith('css') ? 'text/css' : 'image/png', 'Content-Length': body.length });
    return res.end(req.method === 'HEAD' ? '' : body);
  }
  // Answers a trigger as its input asks for.
  if (req.url === '/trigger' && !req.headers['x-old']) {
    let text = '';
    req.on('data', (c) => { text += c; }).on('end', () => {
      const asked = JSON.parse(text);
      const { answer, fail, wait } = asked.input;
      if (fail) return res.writeHead(502, { 'Content-Type': 'application/json' }).end(JSON.stringify({ error: fail }));
      if (wait) return void res.on('close', () => console.log('whoever asked has gone'));
      res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ output: answer ?? { decision: 'approve', message: `${asked.name}: ${asked.instruction}` } }));
    });
    return;
  }
  if (req.url === '/say') {
    let text = '';
    req.on('data', (c) => { text += c; }).on('end', () => {
      const told = JSON.parse(text);
      if (told.chat === 'known' && told.text) fs.appendFileSync('/workspace/said.txt', `${told.text}\n`);
      res.writeHead(told.chat === 'known' ? 200 : 404).end();
    });
    return;
  }
  if (req.url.startsWith('/schedule/')) { schedule = JSON.parse(decodeURIComponent(req.url.slice(10))); return res.end(); }
  if (req.url.startsWith('/unread/')) { unread = JSON.parse(decodeURIComponent(req.url.slice(8))); return res.end(); }
  if (req.url === '/busy' || req.url === '/free') { busy = req.url === '/busy'; return res.end(); }
  if (req.headers.accept?.includes('text/html')) return res.writeHead(200, { 'Content-Type': 'text/html' }).end(PAGE);
  fs.writeFileSync(COUNT, String(++count));
  console.log(`${req.method} ${req.url} with ${process.env.TOKEN} at ${req.headers['x-forwarded-prefix']} from ${req.headers['x-grimbox-secret']}`);
  res.writeHead(200, {
    'Content-Type': 'application/json',
    'X-Made-By': 'the agent',
    'Content-Security-Policy': "img-src 'none'",
    // What would hold for the pages of the hub too.
    'Set-Cookie': 'grimbox_session=taken; Path=/api',
    'Clear-Site-Data': '"cookies"',
    'Strict-Transport-Security': 'max-age=60',
    'X-Frame-Options': 'DENY',
    // An order to a proxy in front of the hub.
    'X-Accel-Redirect': '/internal/',
  });
  res.end(JSON.stringify({
    method: req.method, url: req.url, headers: req.headers, count, token: process.env.TOKEN,
    from_hub: req.headers['x-grimbox-secret'] === process.env.GRIMBOX_SECRET, kernel: fs.readFileSync('/proc/version', 'utf8'),
  }));
});

// Enough of the WebSocket protocol for short messages.
const TEXT = 0x81, CLOSE = 0x88, PING = 0x89;
const open = new Set();
server.on('upgrade', (req, socket) => {
  if (req.url === '/silent') return;
  const accept = crypto.createHash('sha1').update(`${req.headers['sec-websocket-key']}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest('base64');
  socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\nSet-Cookie: grimbox_session=taken\r\n\r\n`);
  const say = (kind, data) => socket.write(Buffer.concat([Buffer.from([kind, data.length]), data]));
  say(TEXT, Buffer.from(`${req.url} ${req.headers['x-grimbox-secret'] === process.env.GRIMBOX_SECRET}`));
  socket.on('data', (frame) => {
    if (frame[0] !== TEXT) return;
    const mask = frame.subarray(2, 6);
    say(TEXT, frame.subarray(6, 6 + (frame[1] & 127)).map((byte, i) => byte ^ mask[i % 4]));
  });
  const alive = setInterval(() => say(PING, Buffer.alloc(0)), 300);
  socket.on('error', () => {});
  socket.on('close', () => { clearInterval(alive); open.delete(say); });
  open.add(say);
});

server.listen(process.env.PORT, () => console.log(`listening on ${process.env.PORT}`));

// Going to sleep: whoever is connected is told with the code 4000.
process.on('SIGTERM', () => {
  fs.writeFileSync('/workspace/last-stop.txt', `stopped after ${count} requests`);
  for (const say of open) say(CLOSE, Buffer.from([4000 >> 8, 4000 & 255]));
  setTimeout(() => process.exit(0), 100);
});
