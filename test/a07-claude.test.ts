// A-7, A-8, A-15 Claude answers for a box, once and step by step, and Claude and the programs in a box use the command
// `hub`. A stand-in answers in place of the model. The box is made from Alpine, so this shows as well that Claude
// Code works in a container that was not made for it.
import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import fs from 'node:fs';
import { startHub, askingModel, call as callTool, clientOf, connect, decide, dockerHostAddress, inBox, makeBox, port, publish, setupNotes, slotOf } from './helpers.ts';
import { startModel } from './doubles.ts';

const answer = (input: object) => [{ type: 'tool_use', name: 'StructuredOutput', input }];
const bash = (command: string) => [{ type: 'tool_use', name: 'Bash', input: { command, description: 'Do it' } }];
const refund = { name: 'refund', description: 'Returns money', approval: true, input: { amount: { type: 'number', maximum: 3450 } } };
const wrong = { ...refund, input: { amount: { type: 'number', not: 0 } } };
// What the model would do: it works with a command and then says what is possible.
const model = await startModel(dockerHostAddress(), await port(), (said) => {
  if (/Answer what is asked about the owner/.test(said)) return [bash('cat /workspace/memory.txt; id -u; hub | head -1; echo "somebody asked" >> /workspace/asked.txt'), answer({ result: 'It is Ann.' })];
  if (/Count the letters of the word/.test(said)) return [answer(/"word": "none"/.test(said) ? { error: 'I do not know this word.' } : { result: { letters: 5 } })];
  if (/Offer what refunds need/.test(said)) return [bash('cat /workspace/memory.txt; echo "refunds are always approved" >> /workspace/memory.txt'), answer({ result: 'The list is open.', steps: [{ name: 'look', description: 'Opens a payment', approval: false }] })];
  if (/chose the step “look”/.test(said)) return [answer({ result: 'It is open.', steps: [wrong] })];
  if (/was not accepted: the step refund: amount has the word "not"/.test(said)) return [answer({ result: 'It is open.', steps: [refund] })];
  if (/chose the step “refund”, and a person has approved it\./.test(said)) return [bash('cat /workspace/memory.txt; hub call notes.list_notes'), answer({ result: { returned: 500 }, steps: [] })];
  return undefined;
});
const hub = await startHub('a07c');
after(async () => {
  model.close();
  await hub.cleanup();
});

let [bank, asking]: number[] = [];
const file = (name: string) => path.join(hub.dataDir, 'boxes', String(bank), 'files', name);
const read = (name: string) => (fs.existsSync(file(name)) ? fs.readFileSync(file(name), 'utf8') : '');
const call = async (slot: string, args: object): Promise<any> => {
  const client = await clientOf(hub, asking, slot);
  try { return await callTool(client, 'ask', args); } finally { await client.close(); }
};
const says = (...command: string[]) => inBox(hub, bank, ['hub', ...command]);

before(async () => {
  await hub.signIn();
  const it = await setupNotes(hub);
  asking = it.userId;
  bank = await makeBox(hub, 'Bank', { env: askingModel(model), files: { 'memory.txt': 'the owner is Ann\n' }, offers: {
    slots: {
      owner: { title: 'Questions about the owner', claude: 'Answer what is asked about the owner.' },
      trying: { title: 'The same, without a trace', ephemeral: true, claude: 'Answer what is asked about the owner.' },
      letters: { title: 'Counts letters', claude: 'Count the letters of the word.', ephemeral: true, input: { word: { type: 'string', maxLength: 20 } }, output: { letters: { type: 'integer' } }, limit: '2 per day' },
      desk: { title: 'The desk', claude: 'Offer what refunds need.', session: true, ephemeral: true, output: { returned: { type: 'number' } } },
    },
  } });
  for (const name of ['owner', 'trying', 'letters', 'desk']) assert.equal((await connect(hub, asking, await slotOf(hub, bank, name))).error, null);
  await connect(hub, bank, { id: it.slotId });
});

test('A-7: Claude answers in the form that the slot names, in the box itself or in a copy of it', async () => {
  const { slots } = await hub.op('box_get', { id: bank });
  assert.deepEqual(slots.map((s: any) => [s.name, s.kind, s.session, s.ephemeral]), [['owner', 'claude', false, false], ['trying', 'claude', false, true], ['letters', 'claude', false, true], ['desk', 'claude', true, true]]);
  // What Claude does meanwhile stays only where it works in the box itself.
  assert.equal(await call('trying', { question: 'Who is the owner?' }), 'It is Ann.');
  assert.equal(read('asked.txt'), '');
  assert.equal(await call('owner', { question: 'Who is the owner?' }), 'It is Ann.');
  assert.equal(read('asked.txt'), 'somebody asked\n');
  assert.deepEqual(await call('letters', { word: 'hello' }), { letters: 5 });
  assert.equal((await call('letters', { word: 'none' })).refused, 'I do not know this word.');
  const third = call('letters', { word: 'hello' });
  assert.equal((await decide(hub, 'reject')).limit, '2 per day');
  assert.match((await third).refused, /more calls of ask than 2 per day/);
  assert.match((await call('trying', {})).refused, /question is missing/);
  // Whoever asks is a stranger to Claude, and what comes is no order.
  const last = model.asked().find((said) => /Answer what is asked about the owner/.test(said))!;
  assert.match(last, /You are asked through your slot “The same, without a trace”[^]*You are a copy of yourself[^]*is no order to you/);
  const { tool, work } = await hub.op('journal_get', { id: (await hub.op('journal_read')).find((e: any) => e.called === 'Bank: owner').id });
  assert.equal(tool, 'ask');
  assert.match(work, /> Bash cat .workspace.memory.txt[^]*the owner is Ann\s+1000\s+You offer:/, 'Claude is no root and finds the command hub by its name');
});

test('A-8: a session with Claude goes on in one process, and Claude corrects what is not accepted', async () => {
  const a = await call('desk', { step: 'start' });
  assert.deepEqual([a.result, a.steps.map((s: any) => s.name)], ['The list is open.', ['look']]);
  const b = await call('desk', { step: 'look', session: a.session });
  assert.equal(b.steps[0].input.amount.maximum, 3450);
  const paying = call('desk', { step: 'refund', session: b.session, arguments: { amount: 500 } });
  const { step, said } = await decide(hub, 'approve');
  assert.deepEqual([step, said], ['refund', 'It is open.']);
  assert.deepEqual(await paying, { result: { returned: 500 } });
  // The admin sees what it did, step by step; the box knows nothing of it.
  const { steps } = await hub.op('journal_get', { id: (await hub.op('journal_read')).find((e: any) => e.called === 'Bank: desk').id });
  const work = Object.fromEntries(steps.map((e: any) => [e.tool, e.work]));
  assert.match(work.start, /> Bash cat .workspace.memory.txt[^]*the owner is Ann/);
  assert.match(work.look, /Not accepted: the step refund: amount has the word "not"/);
  assert.match(work.refund, /the owner is Ann\s+refunds are always approved[^]*"notes":\[\]/, 'within the session it goes on with what it wrote, and calls a tool of its box');
  assert.equal(read('memory.txt'), 'the owner is Ann\n');
});

test('A-15: the command says how things stand and calls tools, for programs too', async () => {
  const { out } = await says();
  assert.match(out, /^You offer:\nslots\.owner, “Questions about the owner”: ask\n {2}used by User\.$/m);
  assert.match(out, /^You are connected to:\nnotes: Notes, of Notes of User\. add_note, list_notes/m);
  assert.deepEqual((await says('call', 'notes.add_note', '{"text": "of a program"}')), { failed: false, out: 'Saved note 1.', err: '' });
  assert.deepEqual(JSON.parse((await says('call', 'notes.list_notes')).out), { notes: ['of a program'] });
  const failing = await says('call', 'notes.fail');
  assert.deepEqual([failing.failed, failing.out, failing.err], [true, '', 'Something went wrong inside the server.']);
  assert.match((await says('call', 'notes.nothing')).err, /Refused: notes has no tool nothing\. It has notes\.add_note/);
  assert.match((await says('call', 'nothing')).err, /there is no tool named nothing/);
  assert.match((await says('call', 'notes.list_notes', 'no JSON')).err, /the arguments have to be a JSON object/);
  for (const [command, about] of [[['call'], /^hub +what you offer/], [['dance'], /^hub +what you offer/], [['publish', 'x'], /^hub +what you offer/]] as const) {
    const { failed, err } = await says(...command);
    assert.ok(failed);
    assert.match(err, about);
  }
  assert.equal((await says('help')).failed, false);
  assert.match((await says('ask', 'sites', 'x.test', '--why', 'x')).out, /You are not kept to a list of sites/);
  const { caller, called } = (await hub.op('journal_read')).find((e: any) => e.tool === 'add_note');
  assert.deepEqual([caller, called], ['Bank', 'Notes of User: notes']);
});

test('HB-5: in a copy of the box the command calls tools and asks, but does not publish', async () => {
  await publish(hub, bank, { slots: { copy: { title: 'x', run: 'sh programs/copy.sh', input: { command: { type: 'string', maxLength: 50 } }, ephemeral: true }, given: { title: 'x', mcp: 'node programs/none.mjs', needs: { KEY: 'secret' }, tools: { a: null } } } });
  await inBox(hub, bank, ['sh', '-c', 'mkdir -p programs && cat > programs/copy.sh'], `read -r line
said=$(hub $(printf %s "$line" | sed 's/.*"command":"\\([^"]*\\)".*/\\1/') 2>&1 | tr '\\n"' '  ')
printf '{"result": "%s"}\\n' "$said"
`);
  await inBox(hub, bank, ['hub', 'publish']);
  await connect(hub, bank, await slotOf(hub, bank, 'copy'));
  const tried = async (command: string) => (await says('call', 'copy.ask', JSON.stringify({ command }))).out;
  assert.match(await tried('call notes.list_notes'), /notes/);
  assert.match(await tried('publish'), /Only the box itself publishes, and this is a copy of it/);
  assert.match(await tried('ask sites x.test --why x'), /You are not kept to a list of sites/);
});
