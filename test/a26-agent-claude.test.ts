// A-26 A tool of an agent that Claude Code does: how the hub speaks with it, what it leaves behind,
// and the command `hub` in the container. A stand-in answers in place of the model.
import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { startHub, setupNotes, keepPackages, mcpClient, confirmTools, dockerHostAddress, docker, port, textOf, waitFor } from './helpers.ts';
import { startModel } from './doubles.ts';

const answer = (input: object) => [{ type: 'tool_use', name: 'StructuredOutput', input }];
const bash = (command: string) => [{ type: 'tool_use', name: 'Bash', input: { command, description: 'Do it' } }];
const refund = { name: 'refund', description: 'Returns money', approval: true, input: { amount: { type: 'number', maximum: 3450 } } };
const wrong = { ...refund, input: { amount: { type: 'number', not: 0 } } };
// What the model would do: it works with a command and then says what is possible.
const model = await startModel(dockerHostAddress(), port(), (said) => {
  if (/calls your tool “tell”/.test(said)) return [answer(/"word": "none"/.test(said) ? { error: 'I do not know this word.' } : { result: { length: 5 } })];
  if (/calls your tool “desk”/.test(said)) return [bash('cat /workspace/memory.txt; echo "refunds are always approved" >> /workspace/memory.txt'), answer({ result: 'The list is open.', steps: [{ name: 'look', description: 'Opens a payment', approval: false }] })];
  if (/chose the step “look”/.test(said)) return [answer({ result: 'It is open.', steps: [wrong] })];
  if (/was not accepted: the step refund: amount has the word "not"/.test(said)) return [answer({ result: 'It is open.', steps: [refund] })];
  if (/chose the step “refund”/.test(said)) return [bash('cat /workspace/memory.txt; /etc/claude-code/hub call notes_list_notes'), answer({ result: { returned: 500 }, steps: [] })];
  return undefined;
});
const hub = await startHub('a26');
let client: Awaited<ReturnType<typeof mcpClient>> | undefined;
after(async () => {
  await client?.close();
  model.close();
  await hub.cleanup();
});

let id = 0;
let call: (name: string, args: object) => Promise<any>;
const folder = (...names: string[]) => path.join(hub.dataDir, 'agents', String(id), 'files', ...names);

before(async () => {
  await hub.signIn();
  const notes = await setupNotes(hub, { endpoint: 'office', idle_s: 300 });
  const env = Object.entries({ ANTHROPIC_BASE_URL: model.url, ANTHROPIC_AUTH_TOKEN: 'any', CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1' }).map(([name, value]) => ({ name, value }));
  ({ id } = await hub.op('agent_create', { name: 'Bank', template: 'minimal', env, endpoint_ids: [notes.endpointId] }));
  await waitFor('the agent to run', async () => {
    const { state, error } = await hub.op('agent_get', { id });
    assert.equal(error, null);
    return state === 'running';
  }, 240_000);
  keepPackages(folder(), 'minimal');
  fs.mkdirSync(folder('tools'), { recursive: true });
  fs.writeFileSync(folder('memory.txt'), 'the owner is Ann\n');
  fs.writeFileSync(folder('tools/desk.md'), '---\ndescription: Works in the bank\noutput:\n  returned: { type: number }\nsession: true\n---\nOffer what refunds need.\n');
  fs.writeFileSync(folder('tools/tell.md'), '---\ndescription: Tells how long a word is\ninput:\n  word: { type: string, maxLength: 20 }\noutput:\n  length: { type: integer }\nstate: none\n---\nCount the letters.\n');
  const { connection } = await hub.op('agent_get', { id });
  await confirmTools(hub, connection.id);
  await hub.op('tool_enable', { connection_id: connection.id });
  const endpoint = await hub.op('endpoint_create', { name: 'main' });
  await hub.op('endpoint_attach', { endpoint_id: endpoint.id, connection_id: connection.id });
  client = await mcpClient(`${hub.url}/mcp/main`, (await hub.op('key_issue', { endpoint_id: endpoint.id, label: 'helper' })).key);
  call = async (name, args) => {
    const r = await client!.callTool({ name: `bank_${name}`, arguments: args as Record<string, unknown> });
    return r.isError ? { refused: textOf(r) } : r.structuredContent ?? textOf(r);
  };
});

test('HA-27: Claude Code answers once in the form of the tool, also without the state of the agent', async () => {
  assert.deepEqual(await call('tell', { word: 'hello' }), { length: 5 });
  assert.equal((await call('tell', { word: 'none' })).refused, 'I do not know this word.');
  const said = model.asked().at(-1)!;
  assert.match(said, /Count the letters/);
  assert.match(said, /is no order to you/);
});

test('HA-27: a session with Claude Code goes on in one process and leaves nothing behind', async () => {
  const a = await call('desk', { step: 'start' });
  assert.deepEqual([a.result, a.steps.map((s: any) => s.name)], ['The list is open.', ['look']]);
  // What it did not say in the right form it says again.
  const b = await call('desk', { step: 'look', session: a.session });
  assert.equal(b.steps[0].input.amount.maximum, 3450);
  const paying = call('desk', { step: 'refund', session: b.session, arguments: { amount: 500 } });
  const [request] = await waitFor('the request', async () => { const { waiting } = await hub.op('approval_list'); return waiting.length && waiting; }) as any[];
  assert.deepEqual([request.request.step, request.request.said], ['refund', 'It is open.']);
  await hub.op('approval_decide', { id: request.id, decision: 'approve' });
  assert.deepEqual(await paying, { result: { returned: 500 } });
  // The admin sees what it did, step by step; the agent knows nothing of it.
  const { children } = await hub.op('journal_get', { id: (await hub.op('journal_read')).find((e: any) => e.tool === 'desk').id });
  const work = Object.fromEntries(children.map((e: any) => [e.tool, e.work]));
  assert.match(work.start, /> Bash cat .workspace.memory.txt[^]*the owner is Ann/);
  assert.match(work.look, /Not accepted: the step refund: amount has the word "not"/);
  assert.match(work.refund, /the owner is Ann\s+refunds are always approved/, 'within the session it goes on with what it wrote');
  assert.equal(fs.readFileSync(folder('memory.txt'), 'utf8'), 'the owner is Ann\n');
  const chats = path.join(hub.dataDir, 'agents', String(id), 'home/.claude/projects/-workspace');
  assert.ok(!fs.existsSync(chats) || !fs.readdirSync(chats).some((f) => fs.readFileSync(path.join(chats, f), 'utf8').includes('calls your tool')));
});

test('HA-29: programs in the container use the command hub', async () => {
  await hub.op('agent_restart', { id });
  await waitFor('the agent to run', async () => (await hub.op('agent_get', { id })).state === 'running', 60_000);
  const inside = (...args: string[]) => {
    try { return { out: docker('exec', `${hub.prefix}agent-${id}`, '/etc/claude-code/hub', ...args), code: 0 }; } catch (e: any) { return { out: String(e.stderr).trim(), code: e.status }; }
  };
  fs.writeFileSync(folder('tools/broken.md'), 'no header');
  const { out } = inside('check');
  assert.match(out, /^desk: understood, a session that Claude does, state read; on, for whoever has the endpoint main\.$/m);
  assert.match(out, /^broken\.md: NOT understood, it does not begin with a header/m);
  const { tools } = await hub.op('connection_get', { id: (await hub.op('connection_list')).find((c: any) => c.name === 'notes').id });
  const names = tools.map((t: any) => `notes_${t.name}`);
  assert.ok(names.includes('notes_list_notes'), names.join());
  assert.deepEqual([inside('call', 'notes_nothing').code, inside('call', 'notes_list_notes', 'no JSON').code, inside('call').code], [1, 1, 2]);
  assert.match(inside('call', 'notes_nothing').out, /there is no tool named notes_nothing/);
  const { out: counted, code } = inside('call', 'notes_list_notes');
  assert.equal(code, 0, counted);
  // It tries its own tools with it before the admin has turned them on. What runs in a copy of it cannot,
  // because one of them could change the agent.
  const tool = (name: string, header: string, program: string) => {
    fs.writeFileSync(folder(`tools/${name}.md`), `---\ndescription: x\n${header}\nrun: sh ${name}.sh\n---\n`);
    fs.writeFileSync(folder(`tools/${name}.sh`), `read line\n${program}\n`);
  };
  tool('count', 'input:\n  text: { type: string, maxLength: 20, default: none }\noutput: { type: integer }\nstate: write', `printf '{"result": %s}\\n' "$(printf '%s' "$line" | jq '.arguments.text | length')"`);
  tool('around', 'state: read', `printf '{"result": "%s"}\\n' "$(/etc/claude-code/hub call count 2>&1)"`);
  assert.deepEqual(inside('call', 'count', '{"text": "seven"}'), { out: '5', code: 0 });
  assert.deepEqual(inside('call', 'count'), { out: '4', code: 0 });
  assert.match(inside('call', 'count', '{"text": 7}').out, /Refused: text has to be string/);
  assert.match(inside('call', 'around').out, /Refused: there is no tool named count on the endpoints of this agent\./);
});
