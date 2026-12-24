// front.ts stands before the hub of a worktree. Such a hub is looked at through a link that lets a browser
// in by a cookie, for example one of bb. The interface of an agent is kept apart from the pages of the hub,
// and a frame that is kept apart sends no cookie, so it would stay empty. Here, and only here, it is not.
import http from 'node:http';
import net from 'node:net';
import zlib from 'node:zlib';

const [front, hub] = [process.env.FRONT_PORT, process.env.GRIMBOX_PORT].map(Number);

// What keeps it apart (HA-7) stands at the frame, in a script of the web interface, and in the policy that
// comes with the interface of the agent.
const APART = 'allow-scripts allow-forms allow-popups';
const notApart = (text: string) => text.replaceAll(APART, `${APART} allow-same-origin`);
const SCRIPT = /^\/assets\/[^?]+\.js$/;
// The scripts as they were changed. What is in one never changes, only its name.
const scripts = new Map<string, Buffer>();

const server = http.createServer((req, res) => {
  const isScript = req.method === 'GET' && SCRIPT.test(req.url!);
  const headers = { ...req.headers, ...(isScript && { 'accept-encoding': 'identity' }) };
  // The hub is asked at the address at which it was asked here, so that it can still tell its addresses apart.
  const out = http.request({ host: req.socket.localAddress, port: hub, method: req.method, path: req.url, headers }, async (answer) => {
    const policy = answer.headers['content-security-policy'];
    if (policy) answer.headers['content-security-policy'] = notApart(String(policy));
    if (!isScript || answer.statusCode !== 200) {
      res.writeHead(answer.statusCode!, answer.headers);
      return void answer.pipe(res);
    }
    const parts: Buffer[] = [];
    for await (const part of answer) parts.push(part);
    if (!scripts.has(req.url!)) scripts.set(req.url!, zlib.gzipSync(notApart(Buffer.concat(parts).toString())));
    const script = scripts.get(req.url!)!;
    const { 'transfer-encoding': _, ...given } = answer.headers;
    res.writeHead(200, { ...given, 'content-encoding': 'gzip', 'content-length': script.length });
    res.end(script);
  });
  out.on('error', () => {
    if (!res.headersSent) res.writeHead(502, { 'content-type': 'text/plain' });
    res.end('The hub does not answer.');
  });
  res.on('close', () => { if (!res.writableFinished) out.destroy(); });
  req.pipe(out);
});

// A WebSocket is passed on as it is.
server.on('upgrade', (req, socket, head) => {
  const inner = net.connect(hub, req.socket.localAddress, () => {
    const lines = [`${req.method} ${req.url} HTTP/1.1`];
    for (let i = 0; i < req.rawHeaders.length; i += 2) lines.push(`${req.rawHeaders[i]}: ${req.rawHeaders[i + 1]}`);
    inner.write(`${lines.join('\r\n')}\r\n\r\n`);
    inner.write(head);
    inner.pipe(socket).pipe(inner);
  });
  for (const [one, other] of [[inner, socket], [socket, inner]] as net.Socket[][]) {
    one.on('error', () => other.destroy());
    one.on('close', () => other.destroySoon());
  }
});

server.listen(front);
