// A-14 Secrets stay away from agents: tool lists, the hub's error messages, results of code.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { startHub, mcpClient, setupNotes, textOf } from './helpers.ts';

const SECRET = 's3cr3t-value-XYZ';
const hub = await startHub('a14');
after(() => hub.cleanup());

test('A-14: a secret does not appear in anything an agent can obtain', async () => {
  await hub.setup();
  const s = await setupNotes(hub, { values: { NOTES_TOKEN: SECRET }, evalCode: true });
  const client = await mcpClient(s.endpointUrl, s.key);
  const seen: string[] = [];
  const keep = (x: unknown) => { seen.push(typeof x === 'string' ? x : JSON.stringify(x)); return x; };

  keep(await client.listTools());
  const status = keep(await client.callTool({ name: 'notes_token_status', arguments: {} }));
  assert.match(textOf(status), /The token is set \(16 characters\)/, 'the server received it');

  keep(await client.callTool({ name: 'notes_nope', arguments: {} }));
  keep(await client.callTool({ name: 'eval_code', arguments: { code: 'import os\nos.environ' } }));
  keep(await client.callTool({ name: 'eval_code', arguments: { code: 'import os\nos.getenv("NOTES_TOKEN")' } }));
  keep(await client.callTool({ name: 'eval_code', arguments: { code: 'open("/proc/self/environ").read()' } }));
  keep(await client.callTool({ name: 'eval_code', arguments: { code: 'r = await notes_token_status()\nr' } }));

  // The server now fails at start and prints the secret on its error output. The admin may see
  // that output on the connection page; the agent only learns that the server could not start.
  const server = await hub.api.get(`/api/servers/${s.serverId}`);
  await hub.api.put(`/api/servers/${s.serverId}`, { ...server, entrypoint: ['sh', '-c', 'echo "token is $NOTES_TOKEN" >&2; exit 3'] });
  const failed = keep(await client.callTool({ name: 'notes_token_status', arguments: {} }));
  assert.ok((failed as any).isError);
  assert.match(textOf(failed), /could not be started/);
  const inCode = keep(await client.callTool({ name: 'eval_code', arguments: { code: 'try:\n    await notes_token_status()\nexcept RuntimeError as e:\n    r = str(e)\nr' } }));
  assert.match(JSON.stringify(inCode), /could not be started/);
  const conn = await hub.api.get(`/api/connections/${s.connectionId}`);
  assert.match(conn.error, new RegExp(SECRET), 'the admin sees the server output');

  keep(await client.listTools());
  for (const text of seen) assert.ok(!text.includes(SECRET), `secret leaked in: ${text.slice(0, 200)}`);
  await client.close();
});
