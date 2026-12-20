// A-14 Secrets stay away from agents: tool lists, the hub's error messages, results of code, the hub's own tools.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { startHub, mcpClient, setupNotes, setupFunction, textOf } from './helpers.ts';

const SECRET = 's3cr3t-value-XYZ';
const hub = await startHub('a14');
after(() => hub.cleanup());

const seen: string[] = [];
const keep = <T>(x: T): T => { seen.push(typeof x === 'string' ? x : JSON.stringify(x)); return x; };
let s: Awaited<ReturnType<typeof setupNotes>>;

test('A-14: a secret does not appear in anything an agent can obtain from an endpoint', async () => {
  await hub.signIn();
  s = await setupNotes(hub, { values: { NOTES_TOKEN: SECRET }, evalCode: true });
  const client = await mcpClient(s.endpointUrl, s.key);

  keep(await client.listTools());
  const status = keep(await client.callTool({ name: 'notes_token_status', arguments: {} }));
  assert.match(textOf(status), /The token is set \(16 characters\)/, 'the server received it');

  keep(await client.callTool({ name: 'notes_nope', arguments: {} }));
  keep(await client.callTool({ name: 'eval_code', arguments: { code: 'import os\nos.environ' } }));
  keep(await client.callTool({ name: 'eval_code', arguments: { code: 'import os\nos.getenv("NOTES_TOKEN")' } }));
  keep(await client.callTool({ name: 'eval_code', arguments: { code: 'open("/proc/self/environ").read()' } }));
  keep(await client.callTool({ name: 'eval_code', arguments: { code: 'r = await notes_token_status()\nr' } }));

  // The server now fails at start and prints the secret on its error output. The agent only learns
  // that the server could not start; what the hub keeps of that output has the secret masked (CON-2).
  await hub.op('server_update', { id: s.serverId, entrypoint: ['sh', '-c', 'echo "token is $NOTES_TOKEN" >&2; exit 3'] });
  const failed = keep(await client.callTool({ name: 'notes_token_status', arguments: {} }));
  assert.ok(failed.isError);
  assert.match(textOf(failed), /could not be started/);
  const inCode = keep(await client.callTool({ name: 'eval_code', arguments: { code: 'try:\n    await notes_token_status()\nexcept RuntimeError as e:\n    r = str(e)\nr' } }));
  assert.match(JSON.stringify(inCode), /could not be started/);
  const conn = await hub.op('connection_get', { id: s.connectionId });
  assert.match(conn.error, /token is \*{8}/, 'the admin sees the server output, with the secret masked');

  keep(await client.listTools());
  await client.close();
});

test('A-14: the hub\'s own tools give a mask in place of secrets and keys', async () => {
  const fn = await setupFunction(hub, 'with-secret', [{ name: 'SECRET', value: SECRET, secret: true }, { name: 'PRINT_SECRET', value: '1' }]);
  const admin = (await hub.op('endpoint_list')).find((e: any) => e.name === 'admin');
  const { key } = await hub.op('key_issue', { endpoint_id: admin.id, label: 'admin agent' });
  const agent = await mcpClient(`${hub.url}/mcp/admin`, key);
  const tool = async (name: string, args: Record<string, unknown> = {}) => keep(await agent.callTool({ name, arguments: args }));

  const tools = keep(await agent.listTools()).tools.map((t) => t.name);
  assert.ok(!tools.includes('secret_show'), 'the tool that shows secrets is off in a new hub (AD-11)');
  assert.match(textOf(await tool('secret_show', { kind: 'connection_value', id: s.connectionId, name: 'NOTES_TOKEN' })), /not available/);

  const detail = (await tool('connection_get', { id: s.connectionId })).structuredContent as any;
  assert.equal(detail.values.NOTES_TOKEN, '********');
  await tool('connection_list');
  await tool('server_get', { id: s.serverId });
  const endpoint = (await tool('endpoint_get', { id: s.endpointId })).structuredContent as any;
  assert.equal(endpoint.keys[0].key, '********');
  const fnDetail = (await tool('function_get', { id: fn })).structuredContent as any;
  assert.deepEqual(fnDetail.env.find((e: any) => e.name === 'SECRET'), { name: 'SECRET', value: '********', secret: true });
  assert.match(fnDetail.output, /my secret is \*{8}/, 'what the function printed is shown with its secret masked');
  await tool('function_list');

  // An agent that sets a secret through the hub's tools leaves no trace of it in the journal.
  await tool('connection_update', { id: s.connectionId, values: { NOTES_TOKEN: `${SECRET}-2` } });
  await tool('function_update', { id: fn, env: [{ name: 'SECRET', value: `${SECRET}-3`, secret: true }] });
  // What the function printed before its secret changed is still shown masked.
  assert.match(((await tool('function_get', { id: fn })).structuredContent as any).output, /my secret is \*{8}/);
  // Input that an operation refuses cannot be told from a secret, so the journal keeps none of it.
  assert.ok((await tool('function_create', { name: 'careless', kind: 'image', image: 'x', env: `SECRET=${SECRET}` })).isError);
  const journal = await tool('journal_read', { limit: 200 });
  assert.match(textOf(journal), /connection_update/);
  const refused = (JSON.parse(textOf(journal)) as any[]).find((e) => e.tool === 'function_create' && e.outcome !== 'ok');
  assert.deepEqual(refused.arguments, {}, 'the refused input is not kept');
  await tool('approval_list');

  for (const text of seen) assert.ok(!text.includes(SECRET), `secret leaked in: ${text.slice(0, 300)}`);
  for (const text of seen) assert.ok(!text.includes(s.key) && !text.includes(key), `key leaked in: ${text.slice(0, 300)}`);

  // The admin can turn the tool on; then the agent is shown the secret.
  const own = (await hub.op('connection_list')).find((c: any) => c.server === null);
  await hub.op('tool_enable', { connection_id: own.id, names: ['secret_show'] });
  const shown = await agent.callTool({ name: 'secret_show', arguments: { kind: 'connection_value', id: s.connectionId, name: 'NOTES_TOKEN' } });
  assert.deepEqual(shown.structuredContent, { value: `${SECRET}-2` });
  assert.deepEqual((await agent.callTool({ name: 'secret_show', arguments: { kind: 'function_value', id: fn, name: 'SECRET' } })).structuredContent, { value: `${SECRET}-3` });
  assert.deepEqual((await agent.callTool({ name: 'secret_show', arguments: { kind: 'key', id: endpoint.keys[0].id } })).structuredContent, { value: s.key });
  await agent.close();
});
