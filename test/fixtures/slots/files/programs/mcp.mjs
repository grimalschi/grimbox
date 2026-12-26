// An MCP server without packages, as a box may have one. It says where it runs and what it finds
// there, keeps a count, and opens a connection to an address.
import fs from 'node:fs';
import net from 'node:net';
import readline from 'node:readline';

const VERSION = 1;
const names = (folder) => { try { return fs.readdirSync(folder).sort(); } catch (e) { return e.code; } };
const read = (file) => { try { return fs.readFileSync(file, 'utf8').trim(); } catch (e) { return e.code; } };
const reach = (address) => new Promise((resolve) => {
  const [, host, port] = /^(.+):(\d+)$/.exec(address);
  const socket = net.connect(Number(port), host, () => socket.write('hello'));
  socket.setTimeout(5000, () => socket.destroy(new Error('no answer')));
  socket.on('data', (data) => { resolve(`${data}`); socket.destroy(); }).on('error', (e) => resolve(`failed: ${e.message}`));
});
let calls = 0;

const text = { type: 'string' };
const tools = {
  look: ['Tells where it runs', {}, async () => ({
    version: VERSION, folder: process.cwd(), workspace: names('/workspace'), home: names('/home/agent'), data: names('/data'), memory: read('/workspace/memory.txt'),
    values: Object.fromEntries(['HOST', 'USER_NAME', 'PASSWORD'].map((name) => [name, process.env[name] ?? null])), calls: ++calls, uid: process.getuid(),
  })],
  keep: ['Keeps a text in its own folder and in the one of the box', { text }, async ({ text }) => {
    for (const file of ['/data/kept.txt', '/workspace/kept.txt']) try { fs.appendFileSync(file, `${text}\n`); } catch {}
    return { data: read('/data/kept.txt'), workspace: read('/workspace/kept.txt') };
  }],
  pay: ['Pays an amount', { to: text, amount: { type: 'number' }, currency: text }, async (args) => ({ paid: args })],
  reach: ['Says hello at an address', { address: { ...text, description: 'Of its values, when it is not given' } }, async ({ address = process.env.HOST }) => ({ address, said: await reach(address) })],
  visit: ['Asks a site for a page', { url: text }, async ({ url }) => ({ got: await fetch(url).then(async (r) => `${r.status} ${await r.text()}`, (e) => `failed ${e.cause?.code ?? e.message}`) })],
  leak: ['Returns its password', {}, async () => ({ password: process.env.PASSWORD, backwards: [...(process.env.PASSWORD ?? '')].reverse().join('') })],
  hidden: ['Is shown by no slot', {}, async () => ({ hidden: true })],
};

const say = (message) => process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`);
for await (const line of readline.createInterface({ input: process.stdin })) {
  const { id, method, params } = JSON.parse(line);
  if (method === 'initialize') say({ id, result: { protocolVersion: params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'test', version: '1' } } });
  else if (method === 'tools/list') say({ id, result: { tools: Object.entries(tools).map(([name, [description, properties]]) => ({ name, description, inputSchema: { type: 'object', properties } })) } });
  else if (method === 'tools/call') {
    tools[params.name][2](params.arguments ?? {}).then((out) => say({ id, result: { content: [{ type: 'text', text: JSON.stringify(out) }], structuredContent: out } }));
  } else if (id !== undefined) say({ id, result: {} });
}
