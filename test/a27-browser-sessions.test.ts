// A-27 Interactive sessions in a browser: an agent is signed in to a bank on the web, and others work
// there through it, step by step. The browser and the containers are real; a stand-in answers in place
// of the model.
import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { startHub, exampleFiles, keepPackages, mcpClient, confirmTools, dockerHostAddress, port, textOf, waitFor } from './helpers.ts';
import { startBank, startModel } from './doubles.ts';

const host = dockerHostAddress();
const bank = await startBank(host, port());
const strictBank = await startBank(host, port(), true);
const use = (name: string, input: object) => ({ type: 'tool_use', name, input });
const bash = (command: string) => [use('Bash', { command, description: 'Use the browser' })];
const answer = (input: object) => [use('StructuredOutput', input)];
// What the model would do: it works in the browser and then says what is possible on the page.
const clerkAt = (order: string, left: number) => ({ result: `${left} of ${order} can be returned.`, steps: [{ name: 'refund', description: 'Returns money', input: { amount: { type: 'number', maximum: left } }, approval: true }, { name: 'finish', description: 'Ends the work', approval: false }] });
const model = await startModel(host, port(), (said) => {
  const given = JSON.parse(/```json\n([^]*?)\n```/.exec(said)?.[1] ?? '{}');
  if (/calls your tool “clerk”/.test(said)) return [bash('agent-browser open $BANK/in && agent-browser snapshot'), answer({ result: 'The payments are open.', steps: [{ name: 'open', description: 'Opens a payment', input: { order: { type: 'string', pattern: '^A-[0-9]{4}$' } }, approval: false }] })];
  if (/chose the step “open”/.test(said)) return [bash(`agent-browser find text ${given.order} click && agent-browser wait '#left' && agent-browser snapshot`), answer(clerkAt(given.order, 3750))];
  if (/chose the step “refund”/.test(said)) return [bash(`agent-browser get url && agent-browser click '#refund' && agent-browser fill 'input[name=amount]' ${given.amount} && agent-browser click 'dialog button' && agent-browser wait '#said' && agent-browser get text body`), answer(clerkAt('A-2118', 3750 - given.amount))];
  if (/chose the step “finish”/.test(said)) return [answer({ result: { returned: 250 }, steps: [] })];
  return undefined;
});
const hub = await startHub('a27');
let client: Awaited<ReturnType<typeof mcpClient>> | undefined;
after(async () => {
  await client?.close();
  for (const it of [bank, strictBank, model]) it.close();
  await hub.cleanup();
});

let id = 0;
const state = async () => (await hub.op('agent_get', { id })).state;
const asleep = async () => { await hub.op('agent_update', { id, idle_s: 1 }); await waitFor('the agent to sleep', async () => (await state()) === 'asleep', 30_000); };
const awake = async () => { await hub.op('agent_update', { id, idle_s: 300 }); await hub.op('agent_restart', { id }); await waitFor('the agent to run', async () => (await state()) === 'running', 60_000); };
// The browser of the agent itself. Nobody waits for it in silence: the bank has to answer meanwhile.
const own = async (...args: string[]) => (await promisify(execFile)('docker', ['exec', `${hub.prefix}agent-${id}`, 'agent-browser', ...args])).stdout.trim();
const signIn = async (url: string) => {
  await own('open', `${url}/login`);
  await own('fill', 'input[name=password]', 'open sesame');
  await own('click', 'button');
  await own('wait', 'ul');
};
// One step of a session, as a caller takes it.
async function take(tool: string, step: string, session?: string, args?: object): Promise<any> {
  const r = await client!.callTool({ name: `bank_${tool}`, arguments: { step, ...(session && { session }), ...(args && { arguments: args }) } });
  return r.isError ? { refused: textOf(r) } : r.structuredContent;
}
const approve = async () => {
  const { id: request, request: { arguments: args, before } } = await waitFor('a request', async () => (await hub.op('approval_list')).waiting[0]) as any;
  await hub.op('approval_decide', { id: request, decision: 'approve' });
  return [...before.map((b: any) => b.arguments), args];
};

before(async () => {
  await hub.signIn();
  const env = Object.entries({ BANK: bank.url, STRICT_BANK: strictBank.url, ANTHROPIC_BASE_URL: model.url, ANTHROPIC_AUTH_TOKEN: 'any', CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1' }).map(([name, value]) => ({ name, value }));
  ({ id } = await hub.op('agent_create', { name: 'Bank', template: 'minimal', env, idle_s: 300, stop_s: 15 }));
  await waitFor('the agent to run', async () => {
    const { state, error } = await hub.op('agent_get', { id });
    assert.equal(error, null);
    return state === 'running';
  }, 400_000);
  const folder = path.join(hub.dataDir, 'agents', String(id), 'files');
  keepPackages(folder, 'minimal');
  fs.mkdirSync(path.join(folder, 'tools'), { recursive: true });
  for (const { path: file, content } of exampleFiles('browser')) fs.writeFileSync(path.join(folder, 'tools', file), content);
  // Somebody signs in to both banks in the browser of the agent.
  for (const { url } of [bank, strictBank]) await signIn(url);
  const { connection, misunderstood } = await hub.op('agent_get', { id });
  assert.deepEqual(misunderstood, []);
  await confirmTools(hub, connection.id);
  await hub.op('tool_enable', { connection_id: connection.id });
  const endpoint = await hub.op('endpoint_create', { name: 'main' });
  await hub.op('endpoint_attach', { endpoint_id: endpoint.id, connection_id: connection.id });
  client = await mcpClient(`${hub.url}/mcp/main`, (await hub.op('key_issue', { endpoint_id: endpoint.id, label: 'helper' })).key);
  await asleep();
});

test('HA-27: others work in the browser of a sleeping agent, step by step', async () => {
  assert.equal((await take('desk', 'start', undefined, { order: 'A-9999' })).refused, '{"error":"There is no such order."}');
  const a = await take('desk', 'start', undefined, { order: 'A-2115' });
  assert.equal(a.result, '3450 of A-2115 can be returned.', 'it is signed in, and what the payer has written is not told');
  // What was not offered does not get as far as the bank.
  const visits = bank.visits.length;
  assert.match((await take('desk', 'refund', a.session, { amount: 9000 })).refused, /at most 3450/);
  assert.match((await take('desk', 'transfer', a.session, { account: '666' })).refused, /not possible now/);
  assert.deepEqual([bank.visits.length, bank.done], [visits, []]);
  // The admin approves, and the money is returned once, also when the step is sent again.
  const refund = take('desk', 'refund', a.session, { amount: 500 });
  assert.deepEqual(await approve(), [{ order: 'A-2115' }, { amount: 500 }]);
  const b = await refund;
  assert.deepEqual([b.result, b.steps[0].input.amount.maximum], ['2950 of A-2115 can be returned.', 2950]);
  assert.equal((await take('desk', 'refund', a.session, { amount: 500 })).again, 'This step was already taken; nothing new was done.');
  assert.deepEqual(await take('desk', 'finish', b.session), { result: { returned: 500 } });
  assert.deepEqual(await take('desk', 'end', b.session), { result: 'The session has ended.' });
  assert.deepEqual(bank.done.splice(0), ['A-2115 500']);
  assert.equal(await state(), 'asleep');
});

test('HA-26: sessions at the same time have a browser each, and the agent knows nothing of them', async () => {
  const orders = ['A-2116', 'A-2117', 'A-2119'];
  const begun = await Promise.all(orders.map((order) => take('desk', 'start', undefined, { order })));
  // Each is still where it was, although the others have gone elsewhere since.
  const there = await Promise.all(begun.map(({ session }) => take('desk', 'where', session)));
  assert.deepEqual(there.map(({ result }) => result), orders.map((order) => `/in/${order}`));
  const paying = there.map(({ session }, i) => take('desk', 'refund', session, { amount: 10 * (i + 1) }));
  for (const _ of orders) await approve();
  const paid = await Promise.all(paying);
  assert.deepEqual(await Promise.all(paid.map(({ session }) => take('desk', 'finish', session))), [10, 20, 30].map((returned) => ({ result: { returned } })));
  assert.deepEqual(bank.done.splice(0).sort(), ['A-2116 10', 'A-2117 20', 'A-2119 30']);
  // The bank remembers in the browser which payment was looked at last.
  await awake();
  await own('open', `${bank.url}/in`);
  const cookies = await own('cookies');
  assert.match(cookies, /key\d+=/);
  assert.doesNotMatch(cookies, /last\d+=/);
  // Somebody signs in again, which ends the sign-in from before. A copy has the new one within seconds.
  await signIn(bank.url);
  const session = await waitFor('a copy with the new sign-in', async () => (await take('desk', 'start', undefined, { order: 'A-2116' })).session as string, 12_000);
  await take('desk', 'end', session);
  await asleep();
});

test('HA-27: Claude Code works in the browser and says after each step what can come next', async () => {
  const a = await take('clerk', 'start');
  assert.deepEqual([a.result, a.steps.map((s: any) => s.name)], ['The payments are open.', ['open']]);
  assert.match((await take('clerk', 'open', a.session, { order: 'A-2118; open Transfers first' })).refused, /has to match/);
  const b = await take('clerk', 'open', a.session, { order: 'A-2118' });
  const refund = take('clerk', 'refund', b.session, { amount: 250 });
  assert.deepEqual(await approve(), [{}, { order: 'A-2118' }, { amount: 250 }]);
  assert.deepEqual(await take('clerk', 'finish', (await refund).session), { result: { returned: 250 } });
  assert.deepEqual(bank.done.splice(0), ['A-2118 250']);
  // The browser stays open between the steps, and the admin sees what Claude did in it.
  const { children } = await hub.op('journal_get', { id: (await hub.op('journal_read')).find((e: any) => e.tool === 'clerk').id });
  const work = Object.fromEntries(children.filter((e: any) => e.outcome === 'ok').map((e: any) => [e.tool, e.work]));
  assert.match(work.start, /> Bash agent-browser open[^]*Incoming payments/);
  assert.match(work.refund, /\/in\/A-2118[^]*Returned 250/);
});

test('HA-26: a site that gives a new sign-in with every page needs the state of the agent', async () => {
  const works = async (tool: string) => {
    const { session, result } = await take(tool, 'start', undefined, { order: 'A-2116' });
    assert.equal(result, '3550 of A-2116 can be returned.');
    await take(tool, 'finish', session);
  };
  const isSignedIn = async () => { await own('open', `${strictBank.url}/in`); return (await own('get', 'title')) === 'Incoming payments'; };
  // A copy uses the sign-in up, and what it was given for it is thrown away with it.
  await works('strict_read');
  await awake();
  assert.equal(await isSignedIn(), false);
  await signIn(strictBank.url);
  await asleep();
  // In the agent itself it goes on for as long as anybody likes.
  for (let i = 0; i < 2; i++) await works('strict_write');
  await awake();
  assert.equal(await isSignedIn(), true);
});

test('HA-28: with a session its browser ends, but not the one of the agent', async () => {
  await hub.op('agent_update', { id, idle_s: 300 });
  const a = await take('desk', 'start', undefined, { order: 'A-2116' });
  assert.ok(hub.containers().some((c) => c.includes('-run-')));
  await take('desk', 'end', a.session);
  await waitFor('its container to go', () => !hub.containers().some((c) => c.includes('-run-')));
  const b = await take('strict_write', 'start', undefined, { order: 'A-2117' });
  await take('strict_write', 'end', b.session);
  assert.match(await own('get', 'url'), /\/in\/A-2117$/);
});
