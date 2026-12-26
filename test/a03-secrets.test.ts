// A-3, AD-11 Secrets stay with the hub: they are in no list of tools, in no error and in nothing that the hub itself
// tells a box.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { startHub, awake, call, clientOf, connect, setupNotes, textOf } from './helpers.ts';

const SECRET = 's3cr3t-value-XYZ';
const hub = await startHub('a03');
after(() => hub.cleanup());

const seen: string[] = [];
const keep = <T>(x: T): T => { seen.push(JSON.stringify(x)); return x; };
let s: Awaited<ReturnType<typeof setupNotes>>;

test('A-3: a secret does not appear in anything that whoever is connected can obtain', async () => {
  await hub.signIn();
  s = await setupNotes(hub, { values: { NOTES_TOKEN: SECRET } });
  const client = await s.client();
  keep(await client.listTools());
  assert.match(textOf(keep(await client.callTool({ name: 'token_status', arguments: {} }))), /The token is set \(16 characters\)/, 'the server received it');
  keep(await client.callTool({ name: 'nope', arguments: {} }));

  // The server now fails at start and prints the secret on its error output. The caller only learns
  // that the server could not start; what the hub keeps of that output has the secret masked.
  await s.restrict({}, { mcp: 'echo "token is $NOTES_TOKEN" >&2; exit 3' });
  assert.match(keep(await call(client, 'token_status')).refused, /could not be started/);
  const { error, output } = await hub.op('connection_get', { id: s.connectionId });
  assert.match(error, /token is \*{8}/, 'the admin sees the server output, with the secret masked');
  assert.match(output, /token is \*{8}/);
  await client.close();
});

test('AD-11: the hub gives a box a mask in place of secrets', async () => {
  await hub.op('box_update', { id: s.boxId, env: [{ name: 'SECRET', value: SECRET, secret: true }, { name: 'PLAIN', value: 'seen' }] });
  const { id } = await connect(hub, s.userId, { id: 0 });
  const box = await clientOf(hub, s.userId, 'grimbox');
  const tool = async (name: string, args: object = {}) => keep(await call(box, name, args));
  const tools = async () => keep(await box.listTools()).tools.map((t) => t.name);
  assert.ok(!(await tools()).some((name) => /_(show|set|create|update|remove|decide)$/.test(name)), 'at first it can only look');
  assert.match((await tool('secret_show', { kind: 'connection_value', id: s.connectionId, name: 'NOTES_TOKEN' })).refused, /there is no tool named secret_show/);

  const all = (await hub.op('connection_get', { id })).operations.map((op: any) => op.name);
  await hub.op('connection_operations_set', { id, on: all.filter((name: string) => name !== 'secret_show') });
  assert.equal((await tools()).length, all.length - 1);
  assert.equal((await tool('connection_get', { id: s.connectionId })).values.NOTES_TOKEN, '********');
  await tool('slot_list');
  const { env } = await tool('box_get', { id: s.boxId });
  assert.deepEqual(env, [{ name: 'SECRET', value: '********', secret: true }, { name: 'PLAIN', value: 'seen', secret: false }]);

  // Whoever sets a secret through the tools of the hub leaves no trace of it in the journal. Input that an operation
  // refuses cannot be told from a secret, so the journal keeps none of it.
  await tool('connection_update', { id: s.connectionId, values: { NOTES_TOKEN: `${SECRET}-2` } });
  await tool('box_update', { id: s.boxId, env: [{ name: 'SECRET', value: `${SECRET}-3`, secret: true }] });
  assert.match((await tool('box_create', { name: 'careless', env: `SECRET=${SECRET}` })).refused, /must be array/);
  const journal: any[] = JSON.parse(await tool('journal_read', { limit: 200 }));
  assert.deepEqual(journal.find((e) => e.tool === 'box_create').arguments, {}, 'the refused input is not kept');
  assert.deepEqual(journal.find((e) => e.tool === 'connection_update').arguments.values, { NOTES_TOKEN: '********' });
  // The mask stands for a value only where that value is: it is neither lost nor shown by a change.
  for (const variable of [{ name: 'RENAMED', value: '********', secret: true }, { name: 'SECRET', value: '********', secret: false }]) {
    assert.match((await tool('box_update', { id: s.boxId, env: [variable] })).refused, new RegExp(`Enter the value of ${variable.name}`));
  }
  // A server has the variables of its box too, and what it says of them is masked as well.
  await awake(hub, s.boxId);
  await s.restrict({}, { mcp: 'echo "the key of the box is $SECRET" >&2; exit 3' });
  assert.match((await hub.op('connection_get', { id: s.connectionId })).error, /the key of the box is \*{8}/);
  for (const text of seen) assert.ok(!text.includes(SECRET), `secret leaked in: ${text.slice(0, 300)}`);

  // The admin can let it be shown; then it shows the secret.
  await hub.op('connection_operations_set', { id, on: all });
  assert.deepEqual(await call(box, 'secret_show', { kind: 'connection_value', id: s.connectionId, name: 'NOTES_TOKEN' }), { value: `${SECRET}-2` });
  assert.deepEqual(await call(box, 'secret_show', { kind: 'box_variable', id: s.boxId, name: 'SECRET' }), { value: `${SECRET}-3` });
  await box.close();
});
