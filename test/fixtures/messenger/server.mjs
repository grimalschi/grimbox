// An MCP server that needs a person to sign in first (see signin.mjs). Without dependencies.
import fs from 'node:fs';
import readline from 'node:readline';

const SESSION = '/data/session.json';

function session() {
  try { return JSON.parse(fs.readFileSync(SESSION, 'utf8')); } catch { return null; }
}

const tools = [
  {
    name: 'whoami',
    description: 'Tells which account the messenger is signed in to.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'send',
    description: 'Sends a message to a contact.',
    inputSchema: { type: 'object', properties: { to: { type: 'string' }, text: { type: 'string' } }, required: ['to', 'text'] },
  },
];

function call(name, args) {
  const s = session();
  if (!s) return { content: [{ type: 'text', text: 'Not signed in. The admin has to sign in on the page of this connection.' }], isError: true };
  if (name === 'whoami') return { content: [{ type: 'text', text: `Signed in as ${s.account} since ${s.at}.` }] };
  if (name === 'send') return { content: [{ type: 'text', text: `Sent to ${args.to} from ${s.account}: ${args.text}` }] };
  return null;
}

function send(msg) { process.stdout.write(JSON.stringify(msg) + '\n'); }

readline.createInterface({ input: process.stdin }).on('line', (line) => {
  let msg;
  try { msg = JSON.parse(line); } catch { return; }
  if (msg.id === undefined) return;
  const reply = (result) => send({ jsonrpc: '2.0', id: msg.id, result });
  const error = (code, message) => send({ jsonrpc: '2.0', id: msg.id, error: { code, message } });
  if (msg.method === 'initialize') {
    return reply({ protocolVersion: msg.params?.protocolVersion ?? '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'messenger', version: '1.0.0' } });
  }
  if (msg.method === 'ping') return reply({});
  if (msg.method === 'tools/list') return reply({ tools });
  if (msg.method === 'tools/call') {
    const r = call(msg.params?.name, msg.params?.arguments ?? {});
    return r ? reply(r) : error(-32602, `Unknown tool ${msg.params?.name}`);
  }
  error(-32601, 'Method not found');
});

process.on('SIGTERM', () => process.exit(0));
