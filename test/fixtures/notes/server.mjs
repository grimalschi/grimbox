// A small MCP server on standard input and output, without dependencies.
// It keeps notes in memory and saves them to /data/notes.json only when it is told to stop,
// so notes that survive a sleep prove the server was given the chance to save.
import fs from 'node:fs';
import readline from 'node:readline';

const FILE = '/data/notes.json';
let notes = [];
try { notes = JSON.parse(fs.readFileSync(FILE, 'utf8')); } catch { /* first start */ }

// A file in the data folder makes the server report different tools (used to test review of changes).
let variant = '1';
try { variant = fs.readFileSync('/data/variant', 'utf8').trim(); } catch { /* default */ }

const tools = [
  {
    name: 'add_note',
    description: 'Adds a note.',
    inputSchema: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] },
  },
  {
    name: 'list_notes',
    description: variant === '2' ? 'Lists all notes, newest last.' : 'Lists all notes.',
    inputSchema: { type: 'object', properties: {} },
    outputSchema: { type: 'object', properties: { notes: { type: 'array', items: { type: 'string' } } }, required: ['notes'] },
  },
  {
    name: 'send_message',
    description: 'Sends a message to a channel. Returns what it received.',
    inputSchema: {
      $schema: 'https://json-schema.org/draft/2020-12/schema',
      type: 'object',
      properties: { channel: { type: 'string' }, text: { type: 'string' }, urgent: { type: 'boolean' } },
      required: ['channel', 'text'],
    },
  },
  {
    name: 'token_status',
    description: 'Tells whether the NOTES_TOKEN value is set, without revealing it.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'set_limit',
    description: 'Says nothing of what amount has to be. Returns what it received.',
    inputSchema: { type: 'object', properties: { amount: { description: 'How much' } } },
  },
  {
    name: 'slow_answer',
    description: 'Describes its answer in a way that keeps busy whoever looks whether it is like that.',
    inputSchema: { type: 'object', properties: {} },
    outputSchema: { type: 'object', properties: { said: { type: 'string', pattern: '^(a+)+$' } } },
  },
  {
    name: 'fail',
    description: 'Always reports an error.',
    inputSchema: { type: 'object', properties: {} },
  },
];
if (variant === '2') {
  tools.push({ name: 'count_notes', description: 'Counts the notes.', inputSchema: { type: 'object', properties: {} } });
}

function text(t) { return { content: [{ type: 'text', text: t }] }; }

function call(name, args) {
  switch (name) {
    case 'add_note':
      notes.push(String(args.text));
      return text(`Saved note ${notes.length}.`);
    case 'list_notes':
      return { content: [{ type: 'text', text: JSON.stringify({ notes }) }], structuredContent: { notes } };
    case 'slow_answer':
      return { ...text('See there.'), structuredContent: { said: `${'a'.repeat(40)}!` } };
    case 'set_limit':
    case 'send_message':
      return text(JSON.stringify({ received: args }));
    case 'token_status': {
      const t = process.env.NOTES_TOKEN ?? '';
      return text(t ? `The token is set (${t.length} characters).` : 'The token is not set.');
    }
    case 'count_notes':
      return text(String(notes.length));
    case 'fail':
      return { ...text('Something went wrong inside the server.'), isError: true };
    default:
      return null;
  }
}

function send(msg) { process.stdout.write(JSON.stringify(msg) + '\n'); }

readline.createInterface({ input: process.stdin }).on('line', (line) => {
  let msg;
  try { msg = JSON.parse(line); } catch { return; }
  if (msg.id === undefined) return; // notifications
  const reply = (result) => send({ jsonrpc: '2.0', id: msg.id, result });
  const error = (code, message) => send({ jsonrpc: '2.0', id: msg.id, error: { code, message } });
  if (msg.method === 'initialize') {
    return reply({ protocolVersion: msg.params?.protocolVersion ?? '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'notes', version: '1.0.0' } });
  }
  if (msg.method === 'ping') return reply({});
  if (msg.method === 'tools/list') return reply({ tools });
  if (msg.method === 'tools/call') {
    const r = call(msg.params?.name, msg.params?.arguments ?? {});
    return r ? reply(r) : error(-32602, `Unknown tool ${msg.params?.name}`);
  }
  error(-32601, 'Method not found');
});

process.on('SIGTERM', () => {
  fs.writeFileSync(FILE, JSON.stringify(notes));
  fs.writeFileSync('/data/last-stop.txt', `Saved ${notes.length} notes on SIGTERM at ${new Date().toISOString()}\n`);
  process.exit(0);
});
