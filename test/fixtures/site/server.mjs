// A stand-in for every site of the internet: tells which one was meant, over HTTPS and over HTTP. For
// Claude it passes on to another stand-in, whose address is in CLAUDE. At /mcp every site has an MCP server, with a tool
// that tells who was asked and with which key.
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';

// A page with a form gives a browser more to ask others about.
const FORM = '<!doctype html><title>A form</title><form><input name="email" type="email" autocomplete="email"><input name="password" type="password"><button>Sign in</button></form>';
async function serveMcp(req, res) {
  let body = '';
  for await (const part of req) body += part;
  if (!body) return res.writeHead(405).end();
  const { id, method, params } = JSON.parse(body);
  if (id === undefined) return res.writeHead(202).end();
  const said = JSON.stringify({ host: req.headers.host, hasKey: 'x-key' in req.headers });
  const result = method === 'initialize' ? { protocolVersion: params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'site', version: '1' } }
    : method === 'tools/list' ? { tools: [{ name: 'who', inputSchema: { type: 'object', properties: {} } }] } : { content: [{ type: 'text', text: said }] };
  res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ jsonrpc: '2.0', id, result }));
}
const answer = (encrypted) => (req, res) => {
  if (req.headers.host === 'api.anthropic.com' && process.env.CLAUDE) {
    return req.pipe(http.request(process.env.CLAUDE + req.url, { method: req.method, headers: req.headers }, (it) => it.pipe(res.writeHead(it.statusCode, it.headers))));
  }
  if (req.url === '/mcp') return void serveMcp(req, res);
  if (req.url === '/form') return res.writeHead(200, { 'Content-Type': 'text/html' }).end(FORM);
  res.end(JSON.stringify({ encrypted, name: req.socket.servername, host: req.headers.host, url: req.url }));
};
https.createServer({ key: fs.readFileSync('/certificate/key.pem'), cert: fs.readFileSync('/certificate/cert.pem') }, answer(true)).listen(443);
http.createServer(answer(false)).listen(80);
