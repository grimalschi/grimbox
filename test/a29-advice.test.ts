// A-29 Advice about approvals: while a call waits, boxes look into it, and what they say stands in the request. The admin
// decides. Claude in one of the boxes gives advice, for which a stand-in answers in place of the model, and a program in another.
import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { startHub, startBrowser, buildInterface, askingModel, call as callTool, clientOf, connect, dockerHostAddress, exampleFiles, inBox, makeBox, port, publish, setupNotes, sleep, slotOf, waitFor, waiting, PASSWORD, ROOT } from './helpers.ts';
import { startModel } from './doubles.ts';

buildInterface();

// It answers by what the text of the call says. A call that needs approval and a question to the admin it tries as well.
const PROGRAM = `import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
const { arguments: { text = '' }, ...call } = JSON.parse(fs.readFileSync(0, 'utf8'));
const hub = (...args) => { const { stdout, stderr, status } = spawnSync('hub', args, { encoding: 'utf8' }); return [status, (stdout + stderr).trim()]; };
const say = (verdict, why, details) => console.log(JSON.stringify({ verdict, why, details }));
console.error('looking into ' + text);
if (text === 'slow') setTimeout(() => say('approve', 'It took a while.'), 60_000);
else if (text === 'broken') { console.log('The register is closed.'); process.exitCode = 1; }
else if (text === 'odd') say('perhaps', 'Who knows.');
else if (text === 'asks') say('unsure', 'It asked.', JSON.stringify([hub('call', 'notes.add_note', '{"text":"mine"}'), hub('ask', 'calls', '{"tool":"notes.list_notes","limit":"50 per hour","why":"x"}'), hub('call', 'notes.list_notes'), hub('call', 'notes.list_notes'), hub('call', 'helper.ask')]));
else say('approve', 'It is in\\nthe register.\\u202e', process.env.TOKEN + ' ' + JSON.stringify(call));
`;
const SECRET = 'known-to-the-register';
const advice = (input: object) => [{ type: 'tool_use', name: 'StructuredOutput', input: { result: input } }];
const DETAILS = 'Payment 7 was made on Monday.\nThe bank has not sent it back.';
const model = await startModel(dockerHostAddress(), await port(), (said) => {
  if (/Look up the payment/.test(said)) return [[{ type: 'tool_use', name: 'Bash', input: { command: 'cat /workspace/payments.txt; echo seen > /workspace/seen.txt', description: 'Look' } }], advice({ verdict: 'reject', why: 'The money has not come back.', details: DETAILS })];
  return undefined;
});
const hub = await startHub('a29');
let s: Awaited<ReturnType<typeof setupNotes>>;
let [bank, register]: number[] = [];
let [refunds, entries]: { id: number }[] = [];

const CHECK = { title: 'Refund check', for: 'approvals', claude: 'Look up the payment and what the bank says.' };
const LOOK = { title: 'Register', for: 'approvals', run: 'node programs/look.mjs' };
const list = (): Promise<any[]> => hub.op('approval_list');
const advise = (...advisers: { id: number }[]) => hub.op('slot_advisers_set', { id: s.slotId, advisers: advisers.map(({ id }) => id) });
const add = async (text: string, by = s.userId) => {
  const client = await clientOf(hub, by, 'notes');
  try { return await callTool(client, 'add_note', { text }); } finally { await client.close(); }
};
// What stands in the only request once everybody who was asked has said something.
const said = () => waitFor('the advice', async () => { const [it] = await list(); return it?.advice.length && it.advice.every((one: any) => one.verdict || one.failed) && it; }, 60_000);
const decide = (id: number, decision: 'approve' | 'reject') => hub.op('approval_decide', { id, decision });
const entry = (id: number) => hub.op('journal_get', { id });

before(async () => {
  await hub.signIn();
  s = await setupNotes(hub, { rules: { add_note: { approval: true }, list_notes: { limit: '1 per day' } } });
  [bank, register] = await Promise.all([
    makeBox(hub, 'Bank', { env: askingModel(model), files: { 'payments.txt': 'payment 7: Monday\n' }, offers: { slots: { 'refund-check': CHECK } } }),
    makeBox(hub, 'Office', { env: [{ name: 'TOKEN', value: SECRET, secret: true }], files: { 'programs/look.mjs': PROGRAM }, offers: { slots: { look: LOOK } } }),
  ]);
  [refunds, entries] = [await slotOf(hub, bank, 'refund-check'), await slotOf(hub, register, 'look')];
  await connect(hub, register, { id: s.slotId });
  // Another box that helps the program, and would need an approval for that.
  const helper = await makeBox(hub, 'Helper', { offers: { slots: { helper: { title: 'Helper', run: `hub call notes.add_note '{"text":"for another"}' 2>&1 || true`, input: {}, ephemeral: true } } } });
  await connect(hub, helper, { id: s.slotId });
  await connect(hub, register, await slotOf(hub, helper, 'helper'));
});
after(async () => { model.close(); await hub.cleanup(); });

test('SL-7: a slot for approvals says who gives the advice and nothing else, and no box is connected to it', async () => {
  const wrong: Record<string, [object, RegExp]> = {
    a: [{ ...CHECK, for: 'refunds' }, /for is approvals/], b: [{ ...CHECK, input: { x: { type: 'integer' } } }, /input is not known here/], c: [{ ...CHECK, approval: true }, /approval is not known here/],
    d: [{ ...CHECK, session: true }, /session is not known here/], e: [{ title: 'x', for: 'approvals', mcp: 'node x.mjs' }, /it does not say who gives the advice/], f: [{ ...CHECK, ephemeral: false }, /ephemeral cannot be false/],
  };
  const told = await publish(hub, bank, { slots: Object.fromEntries(Object.entries(wrong).map(([name, [slot]]) => [name, slot])) });
  for (const [name, [, why]] of Object.entries(wrong)) assert.match(told.split('\n').find((line) => line.startsWith(`slots.${name}:`))!, why);
  // It works in a copy whether that is said or not. From here on it is not.
  for (const slot of [{ ...CHECK, ephemeral: true }, CHECK]) {
    assert.match(await publish(hub, bank, { slots: { 'refund-check': slot } }), /^slots\.refund-check, “Refund check”: gives advice about calls that wait for approval, always in a copy of the box\n {2}nobody asks it yet\./m);
    assert.equal((await slotOf(hub, bank, 'refund-check')).ephemeral, true);
  }

  await assert.rejects(connect(hub, s.userId, refunds), /gives advice about approvals, so no box is connected to it/);
  await assert.rejects(advise({ id: s.slotId }), /Only a slot that says for: approvals/);
  await assert.rejects(advise({ id: 999_999 }), /Only a slot that says for: approvals/);
  await assert.rejects(hub.op('slot_advisers_set', { id: refunds.id, advisers: [entries.id] }), /gives advice itself/);
  // They stand in the order in which they were chosen.
  await advise(entries, refunds);
  assert.deepEqual((await slotOf(hub, s.boxId, 'notes')).advisers.map((it: any) => it.id), [entries.id, refunds.id]);
  await advise(refunds, entries, refunds);
  assert.deepEqual((await slotOf(hub, s.boxId, 'notes')).advisers.map((it: any) => [it.title, it.box.name]), [['Refund check', 'Bank'], ['Register', 'Office']]);
  assert.deepEqual([(await slotOf(hub, bank, 'refund-check')).advises.map((it: any) => it.name), (await slotOf(hub, bank, 'refund-check')).tools], [['notes'], []]);
  assert.match((await inBox(hub, bank, ['hub'])).out, /is asked about Notes of User: notes\./);
  // Neither the box of the slot nor the one that calls is told.
  for (const id of [s.boxId, s.userId]) assert.doesNotMatch((await inBox(hub, id, ['hub'])).out, /Refund|advice/i);
});

test('A-29: what advisers say stands in the request, and the admin decides', async () => {
  const adding = add('payment 7');
  const { id, advice: given, request } = await said();
  assert.deepEqual(request, { who: 'User', slot: 'Notes of User: notes', tool: 'add_note', arguments: { text: 'payment 7' } });
  assert.deepEqual(given[0], { box: 'Bank', title: 'Refund check', verdict: 'reject', why: 'The money has not come back.', details: DETAILS });
  const { details, ...other } = given[1];
  assert.deepEqual(other, { box: 'Office', title: 'Register', verdict: 'approve', why: 'It is in the register.' }, 'the reason is one line without signs that nobody sees');
  // A secret of its box is masked. It is told what the tool says of itself.
  assert.match(details, /^\*{8} /);
  const told = JSON.parse(details.slice(9));
  assert.deepEqual([told.who, told.slot, told.tool, typeof told.description], ['User', 'Notes of User: notes', 'add_note', 'string']);
  assert.match(model.asked().find((it) => /Look up the payment/.test(it))!, /You are asked for advice through your slot “Refund check”[^]*from a stranger[^]*payment 7/);
  // Against the advice.
  await decide(id, 'approve');
  assert.equal(await adding, 'Saved note 1.');

  // The journal has it with the call, and what was done for it.
  const { advice, steps, approval } = await entry(id);
  assert.deepEqual([approval, steps.length, advice.map((it: any) => [it.called, it.outcome, it.said.verdict])], ['approved', 0, [['Bank: refund-check', 'ok', 'reject'], ['Office: look', 'ok', 'approve']]]);
  assert.match(advice[0].work, /> Bash cat .workspace.payments.txt[^]*payment 7: Monday/);
  assert.match(advice[1].work, /looking into payment 7/);
  for (const box_id of [bank, register]) assert.deepEqual((await hub.op('journal_read', { box_id, q: 'payment 7' })).map((it: any) => [it.id, it.steps]), [[id, 0]]);
  // It worked in a copy.
  assert.notEqual((await inBox(hub, bank, ['cat', 'seen.txt'])).failed, false);
});

test('A-29: nobody has to wait for advice, and with the request it ends', async () => {
  const adding = add('slow');
  const it = await waitFor('one of them', async () => { const [first] = await list(); return first?.advice[0]?.verdict && first; }, 60_000);
  assert.deepEqual(it.advice[1], { box: 'Office', title: 'Register' }, 'the other is at work');
  await decide(it.id, 'reject');
  assert.match((await adding).refused, /^Rejected: the call of add_note was not approved\.$/, 'whoever calls does not hear what was said');
  await waitFor('the other to end', () => !hub.containers().some((name) => name.includes('-run-')), 20_000);
  assert.deepEqual((await entry(it.id)).advice.map((one: any) => [one.outcome, one.reason]), [['ok', null], ['cancelled', 'The request ended before.']]);
});

test('A-29: an adviser whose box is busy says something once it is its turn', async () => {
  await advise(entries);
  // Four at a time look into something in copies of a box.
  const slow = ['slow', 'slow', 'slow', 'slow'].map((text) => add(text));
  await waitFor('four at work', () => hub.containers().filter((name) => name.includes('-run-')).length === 4, 30_000);
  const fifth = add('the fifth');
  const its = async () => (await list()).find((it) => it.request.arguments.text === 'the fifth');
  await waitFor('its request', its);
  await sleep(2000);
  assert.deepEqual((await its()).advice, [{ box: 'Office', title: 'Register' }], 'it waits for its turn');
  for (const { id, request } of await list()) if (request.arguments.text === 'slow') await decide(id, 'reject');
  await decide((await said()).id, 'reject');
  await Promise.all([...slow, fifth]);
});

test('A-29: an adviser that fails says so, and asks the admin for nothing', async () => {
  await advise(entries);
  const about = async (text: string) => {
    const adding = add(text);
    const { id, advice: [one] } = await said();
    assert.equal((await list()).length, 1, 'no request brings about another');
    await decide(id, 'reject');
    await adding;
    return one;
  };
  assert.deepEqual(await about('broken'), { box: 'Office', title: 'Register', failed: 'The register is closed.' });
  assert.match((await about('odd')).failed, /verdict has to be one of/);
  const { verdict, details } = await about('asks');
  const [adding, asking, first, second, helped] = JSON.parse(details);
  assert.equal(verdict, 'unsure');
  assert.deepEqual([adding[0], asking[0], first[0], second[0]], [1, 1, 0, 1]);
  assert.match(adding[1], /^Refused: notes\.add_note needs approval, and the admin is asked for nothing while you give advice/);
  assert.match(asking[1], /^The admin waits for your advice/);
  assert.match(second[1], /^Refused: notes\.list_notes can be called 1 per day and has been/);
  assert.match(helped[1], /^Refused: notes\.add_note needs approval, and the admin is asked for nothing/, 'nor does whoever helps it');

  // It is not asked about a call of its own box.
  const own = add('of its own', register);
  const { id, advice } = await waiting(hub);
  assert.deepEqual(advice, []);
  await decide(id, 'reject');
  await own;
  // One that is not offered any more stays chosen and says so.
  await publish(hub, register, {});
  assert.equal((await slotOf(hub, s.boxId, 'notes')).advisers[0].title, null);
  assert.deepEqual(await about('gone'), { box: 'Office', title: 'look', failed: 'It is not offered any more.' });
  await publish(hub, register, { slots: { look: LOOK } });
});

test('A-29: of a session it is told the steps before, and the advice stands with the step', async () => {
  const [{ content }] = exampleFiles('answering').filter(({ path }) => path === 'desk.mjs');
  const desk = await makeBox(hub, 'Desk', { files: { 'programs/desk.mjs': content }, offers: { slots: { desk: { title: 'Desk', run: 'node programs/desk.mjs', session: true, ephemeral: true, input: { order: { type: 'string', maxLength: 10 } } } } } });
  const slot = await slotOf(hub, desk, 'desk');
  await connect(hub, s.userId, slot);
  await hub.op('slot_advisers_set', { id: slot.id, advisers: [entries.id] });
  const client = await clientOf(hub, s.userId, 'desk');
  const { session } = await callTool(client, 'ask', { step: 'start', arguments: { order: 'A-2115' } });
  assert.deepEqual(await list(), [], 'the beginning needs no approval');
  const refund = callTool(client, 'ask', { step: 'refund', session, arguments: { amount: 5 } });
  const { id, advice: [{ details }] } = await said();
  const told = JSON.parse(details.slice(9));
  assert.deepEqual([told.step, told.description, told.before, told.said], ['refund', 'Returns money for A-2115', [{ step: 'start', arguments: { order: 'A-2115' } }], '3450 of A-2115 can be returned.']);
  await decide(id, 'approve');
  assert.match((await refund).result, /^3445 of A-2115/);
  const { id: whole } = (await hub.op('journal_read', { box_id: register, q: 'A-2115' }))[0];
  const { steps, advice } = await entry(whole);
  assert.deepEqual([advice, steps.map((it: any) => [it.tool, it.advice.map((one: any) => one.said.verdict)])], [[], [['start', []], ['refund', ['approve']]]]);
  await client.close();
});

test('A-29: a connection has advisers of its own, besides those of the slot', async () => {
  // Every box that uses the slot is looked at by the register, and one of them by the bank as well.
  await advise(entries);
  const clerk = await makeBox(hub, 'Clerk');
  const { id: connection } = await connect(hub, clerk, { id: s.slotId });
  const choose = (...advisers: { id: number }[]) => hub.op('connection_advisers_set', { id: connection, advisers: advisers.map(({ id }) => id) });
  await assert.rejects(choose({ id: s.slotId }), /Only a slot that says for: approvals/);
  const its = (await hub.op('box_get', { id: register })).connections.find((c: any) => c.slot.id === s.slotId);
  await assert.rejects(hub.op('connection_advisers_set', { id: its.id, advisers: [entries.id] }), /A box gives no advice about its own calls/);
  await choose(refunds);
  const askedAbout = async (by: number) => {
    const adding = add('payment 7', by);
    const { id, advice } = await said();
    await decide(id, 'reject');
    await adding;
    return advice.map((one: any) => one.title);
  };
  assert.deepEqual([await askedAbout(s.userId), await askedAbout(clerk)], [['Register'], ['Register', 'Refund check']]);
  // Chosen in both places it is asked once.
  await choose(refunds, entries);
  assert.deepEqual(await askedAbout(clerk), ['Register', 'Refund check']);
  // Without one of the slot it is asked about this box alone.
  await advise();
  await choose(refunds);
  const other = add('nobody looks');
  const { id, advice } = await waiting(hub);
  assert.deepEqual(advice, []);
  await decide(id, 'reject');
  await other;
  assert.deepEqual(await askedAbout(clerk), ['Refund check']);

  const { connections } = await hub.op('box_get', { id: clerk });
  assert.deepEqual([connections[0].has_approvals, connections[0].advisers.map((it: any) => it.title)], [true, ['Refund check']]);
  assert.deepEqual((await slotOf(hub, bank, 'refund-check')).advises.map((it: any) => [it.name, it.caller?.name]), [['notes', 'Clerk']]);
  assert.match((await inBox(hub, bank, ['hub'])).out, /is asked about Notes of User: notes, when Clerk calls it\./);
  assert.doesNotMatch((await inBox(hub, clerk, ['hub'])).out, /Refund|advice/i);

  // The hub itself has no slot, so what a box does there is looked at in this way only.
  const { id: own } = await connect(hub, clerk, { id: 0 });
  await hub.op('connection_operations_set', { id: own, on: ['folder_create'], approval: ['folder_create'] });
  await hub.op('connection_advisers_set', { id: own, advisers: [entries.id] });
  const making = inBox(hub, clerk, ['hub', 'call', 'grimbox.folder_create', '{"name":"Work"}']);
  const it = await said();
  assert.match(it.advice[0].details, /"slot":"grimbox","tool":"folder_create"/);
  await decide(it.id, 'reject');
  await making;
  // With the connection the choice is gone.
  await hub.op('connection_remove', { id: own });
  assert.deepEqual((await slotOf(hub, register, 'look')).advises.filter((it: any) => it.caller), []);
});

test('A-29: in a browser the admin chooses who gives advice, and reads it', async () => {
  await advise();
  const browser = await startBrowser();
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  page.setDefaultTimeout(20_000);
  try {
    await page.goto(`${hub.url}/boxes/${s.boxId}/connections`);
    await page.getByLabel('Password').fill(PASSWORD);
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();
    const from = page.getByTestId('advice-from');
    await from.getByText('Nobody gives you advice').waitFor();
    await from.getByRole('button', { name: 'Choose who gives advice about notes' }).click();
    const dialog = page.getByRole('dialog');
    await dialog.getByText('Refund check').waitFor();
    assert.equal(await dialog.getByRole('checkbox').count(), 2, 'only what gives advice can be chosen');
    await dialog.getByText('Refund check').click();
    await dialog.getByRole('button', { name: 'Save' }).click();
    await from.getByRole('link', { name: 'Refund check, of Bank' }).click();
    await page.getByTestId('advises').getByRole('link', { name: 'Notes, of Notes of User', exact: true }).waitFor();
    await page.locator('[data-entry="refund-check"]').getByText('In a copy').waitFor();
    await page.screenshot({ path: path.join(ROOT, '.test-data', 'a29-adviser.png') });
    // With the connection of one box another is chosen, and that of the slot is only seen.
    const { id: clerk } = (await hub.op('box_list')).find((it: any) => it.name === 'Clerk');
    await hub.op('connection_advisers_set', { id: (await hub.op('box_get', { id: clerk })).connections[0].id, advisers: [] });
    await page.goto(`${hub.url}/boxes/${clerk}/connections`);
    await from.getByRole('link', { name: 'Refund check, of Bank' }).getByText('For every box').waitFor();
    await from.getByRole('button', { name: 'Choose who gives advice about notes' }).click();
    await dialog.getByText('Advice about Notes, called by Clerk').waitFor();
    const box = (name: string) => dialog.locator('label', { hasText: name }).getByRole('checkbox');
    await box('Refund check').waitFor();
    assert.deepEqual([await box('Refund check').isDisabled(), await box('Refund check').isChecked(), await box('Register').isChecked()], [true, true, false]);
    await page.screenshot({ path: path.join(ROOT, '.test-data', 'a29-choice.png') });
    await box('Register').click();
    await dialog.getByRole('button', { name: 'Save' }).click();
    await from.getByRole('link', { name: 'Register, of Office' }).waitFor();
    await page.screenshot({ path: path.join(ROOT, '.test-data', 'a29-connection.png') });
    assert.deepEqual((await hub.op('box_get', { id: clerk })).connections[0].advisers.map((it: any) => it.title), ['Register']);
    await from.getByRole('link', { name: 'Register, of Office' }).click();
    await page.getByTestId('advises').getByRole('link', { name: 'Notes, of Notes of User, called by Clerk' }).waitFor();
    // Another box is not offered to be connected to it.
    await page.goto(`${hub.url}/boxes/${s.userId}/connections`);
    await page.getByRole('button', { name: 'Connect', exact: true }).click();
    await page.getByTestId('slots-to-choose').getByText('Notes', { exact: true }).waitFor();
    assert.equal(await page.getByTestId('slots-to-choose').getByText('Refund check').count(), 0);
    await page.keyboard.press('Escape');

    const adding = add('in the browser');
    const corner = page.getByRole('region', { name: 'Approval request' });
    await corner.getByText('Would reject').waitFor({ timeout: 60_000 });
    assert.match(await corner.innerText(), /Refund check, of Bank\s+The money has not come back\./);
    // The details open with a click, and stay open while the page asks again.
    const details = corner.getByText('The bank has not sent it back.');
    assert.equal(await details.isVisible(), false);
    await corner.getByText('Details', { exact: true }).click();
    await details.waitFor();
    await page.waitForTimeout(3500);
    assert.ok(await details.isVisible());
    await page.screenshot({ path: path.join(ROOT, '.test-data', 'a29-corner.png') });
    await corner.getByRole('button', { name: 'Later' }).click();
    await page.goto(`${hub.url}/approvals`);
    const card = page.getByTestId('approval');
    await card.getByText('Would reject').waitFor();
    await card.getByRole('button', { name: 'Reject' }).click();
    await adding;
    await page.goto(`${hub.url}/boxes/${bank}/journal`);
    await page.getByTestId('journal-row').filter({ hasText: 'in the browser' }).click();
    const its = page.getByTestId('journal-advice');
    await its.getByText('Would reject').waitFor();
    await its.getByText('Details', { exact: true }).click();
    await its.getByText('The bank has not sent it back.').waitFor();
    await page.screenshot({ path: path.join(ROOT, '.test-data', 'a29-journal.png') });
  } catch (e) {
    await page.screenshot({ path: path.join(ROOT, '.test-data', 'a29-failed.png') }).catch(() => {});
    throw e;
  } finally {
    await browser.close();
  }
});
