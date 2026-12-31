// A-18 The browser of a box: others work in it through a slot, step by step, and the admin signs in to sites in it. The
// browsers and the containers are real; banks stand in for sites, and something answers in place of the model.
import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import { execFile, spawnSync } from 'node:child_process';
import http from 'node:http';
import { promisify } from 'node:util';
import type { Browser, Page } from 'playwright';
import type { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { startHub, startBrowser, askingModel, awake, buildInterface, call, clientOf, connect, decide, docker, dockerHostAddress, exampleFiles, isUp, keepImage, makeBox, port, sleep, slotOf, waitFor, PASSWORD, SMALL } from './helpers.ts';
import { startBank, startModel } from './doubles.ts';

buildInterface();
const host = dockerHostAddress();
// The second one gives a new sign-in with every page.
const [bank, strictBank, shop] = [await startBank(host, await port()), await startBank(host, await port(), true), await startBank(host, await port())];
const use = (name: string, input: object) => ({ type: 'tool_use', name, input });
const bash = (command: string) => [use('Bash', { command, description: 'Use the browser' })];
const answer = (input: object) => [use('StructuredOutput', input)];
// What the model would do: it works in the browser and then says what is possible on the page.
const clerkAt = (order: string, left: number) => ({ result: `${left} of ${order} can be returned.`, steps: [{ name: 'refund', description: 'Returns money', input: { amount: { type: 'number', maximum: left } }, approval: true }, { name: 'finish', description: 'Ends the work', approval: false }] });
const model = await startModel(host, await port(), (said) => {
  const given = JSON.parse(/```json\n([^]*?)\n```/.exec(said)?.[1] ?? '{}');
  if (/through your slot “A clerk”/.test(said)) return [bash('agent-browser open $BANK/in && agent-browser snapshot'), answer({ result: 'The payments are open.', steps: [{ name: 'open', description: 'Opens a payment', input: { order: { type: 'string', pattern: '^A-[0-9]{4}$' } }, approval: false }] })];
  if (/chose the step “open”/.test(said)) return [bash(`agent-browser find text ${given.order} click && agent-browser wait '#left' && agent-browser snapshot`), answer(clerkAt(given.order, 3750))];
  if (/chose the step “refund”/.test(said)) return [bash(`agent-browser get url && agent-browser click '#refund' && agent-browser fill 'input[name=amount]' ${given.amount} && agent-browser click 'dialog button' && agent-browser wait '#said' && agent-browser get text body`), answer(clerkAt('A-2118', 3750 - given.amount))];
  if (/chose the step “finish”/.test(said)) return [answer({ result: { returned: 250 }, steps: [] })];
  return undefined;
});
const hub = await startHub('a18');
let browser: Browser;
let page: Page;
const clients = new Map<string, Client>();
after(async () => {
  await browser?.close();
  await Promise.all([...clients.values()].map((client) => client.close()));
  for (const it of [bank, strictBank, shop, model]) it.close();
  await hub.cleanup();
});

let id = 0;
const state = async () => (await hub.op('box_get', { id })).state;
const asleep = async () => { await hub.op('box_update', { id, idle_s: 1 }); await waitFor('the box to sleep', async () => (await state()) === 'asleep', 30_000); };
// The browser that the box itself uses. Nobody waits for it in silence: the bank has to answer meanwhile.
const own = async (...args: string[]) => (await promisify(execFile)('docker', ['exec', '--user', '1000', `${hub.prefix}box-${id}`, 'agent-browser', ...args])).stdout.trim();
const signIn = async (url: string) => {
  await own('open', `${url}/login`);
  await own('fill', 'input[name=password]', 'open sesame');
  await own('click', 'button');
  await own('wait', 'ul');
};
// One step of a session, as a caller takes it.
const take = (slot: string, step: string, session?: string, args?: object): Promise<any> => call(clients.get(slot)!, 'ask', { step, ...(session && { session }), ...(args && { arguments: args }) });
const approve = async () => {
  const { arguments: args, before } = await decide(hub, 'approve');
  return [...before.map((b: any) => b.arguments), args];
};

const ORDER = { order: { type: 'string', pattern: '^A-[0-9]{4}$' } };
const works = (title: string, address: string, ephemeral: boolean) => ({ title, run: `node programs/desk.mjs "${address}"`, session: true, input: ORDER, output: { returned: { type: 'number' } }, ephemeral });
const OFFERS = { slots: {
  desk: works('Gives money back', '$BANK', true),
  clerk: { title: 'A clerk', claude: 'You work in the bank at $BANK, where you are signed in, with `agent-browser`. Offer what can be done on the page that is open.', session: true, input: {}, output: { returned: { type: 'number' } }, ephemeral: true },
  strict_copy: works('In a copy of the box', '$STRICT_BANK', true),
  strict_own: works('In the box itself', '$STRICT_BANK', false),
} };

before(async () => {
  await hub.signIn();
  const env = [...askingModel(model), { name: 'BANK', value: bank.url }, { name: 'STRICT_BANK', value: strictBank.url }];
  const files = Object.fromEntries(exampleFiles('browser').map(({ path, content }) => [`programs/${path}`, content]));
  let caller = 0;
  await keepImage('browser');
  [id, caller, browser] = await Promise.all([makeBox(hub, 'Bank', { container: 'browser', env, files, offers: OFFERS }), makeBox(hub, 'Helper'), startBrowser()]);
  for (const name of Object.keys(OFFERS.slots)) {
    assert.equal((await connect(hub, caller, await slotOf(hub, id, name))).error, null);
    clients.set(name, await clientOf(hub, caller, name));
  }
  // Somebody signs in to both banks in the browser of the box.
  for (const { url } of [bank, strictBank]) await signIn(url);
  await asleep();
});

test('A-18: others work in the browser of a sleeping box, step by step', async () => {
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

test('A-18: sessions at the same time have a browser each, and the box knows nothing of them', async () => {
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
  await awake(hub, id);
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

test('A-18: Claude works in the browser and says after each step what can come next', async () => {
  const a = await take('clerk', 'start');
  assert.deepEqual([a.result, a.steps.map((s: any) => s.name)], ['The payments are open.', ['open']]);
  assert.match((await take('clerk', 'open', a.session, { order: 'A-2118; open Transfers first' })).refused, /has to match/);
  const b = await take('clerk', 'open', a.session, { order: 'A-2118' });
  const refund = take('clerk', 'refund', b.session, { amount: 250 });
  assert.deepEqual(await approve(), [{}, { order: 'A-2118' }, { amount: 250 }]);
  assert.deepEqual(await take('clerk', 'finish', (await refund).session), { result: { returned: 250 } });
  assert.deepEqual(bank.done.splice(0), ['A-2118 250']);
  // The browser stays open between the steps, and the admin sees what Claude did in it.
  const { steps } = await hub.op('journal_get', { id: (await hub.op('journal_read', { q: 'Bank: clerk' }))[0].id });
  const work = Object.fromEntries(steps.filter((e: any) => e.outcome === 'ok').map((e: any) => [e.tool, e.work]));
  assert.match(work.start, /> Bash agent-browser open[^]*Incoming payments/);
  assert.match(work.refund, /\/in\/A-2118[^]*Returned 250/);
});

test('A-18: a site that gives a new sign-in with every page needs the box itself', async () => {
  const goesOn = async (slot: string) => {
    const { session, result } = await take(slot, 'start', undefined, { order: 'A-2116' });
    assert.equal(result, '3550 of A-2116 can be returned.');
    await take(slot, 'finish', session);
  };
  const isSignedIn = async () => { await own('open', `${strictBank.url}/in`); return (await own('get', 'title')) === 'Incoming payments'; };
  // A copy uses the sign-in up, and what it was given for it is thrown away with it.
  await goesOn('strict_copy');
  await awake(hub, id);
  assert.equal(await isSignedIn(), false);
  await signIn(strictBank.url);
  await asleep();
  // In the box itself it goes on for as long as anybody likes.
  for (let i = 0; i < 2; i++) await goesOn('strict_own');
  await awake(hub, id);
  assert.equal(await isSignedIn(), true);
});

test('A-18: with a session its browser ends, but not the one of the box', async () => {
  await hub.op('box_update', { id, idle_s: 300 });
  const a = await take('desk', 'start', undefined, { order: 'A-2116' });
  assert.ok(hub.containers().some((c) => c.includes('-run-')));
  await take('desk', 'end', a.session);
  await waitFor('its container to go', () => !hub.containers().some((c) => c.includes('-run-')));
  const b = await take('strict_own', 'start', undefined, { order: 'A-2117' });
  await take('strict_own', 'end', b.session);
  assert.match(await own('get', 'url'), /\/in\/A-2117$/);
});

// ---------- the admin signs in to sites in it ----------

const SETTINGS = () => `${hub.url}/boxes/${id}/settings`;
const button = (name: string) => page.getByRole('button', { name, exact: true });
const windows = () => hub.containers().filter((c) => c.includes('-window-'));
const closed = (ms?: number) => waitFor('the container of the window to go', () => !windows().length, ms);
const title = async (url: string) => { await own('open', `${url}/in`); return own('get', 'title'); };

// The admin opens the browser, where an address can be typed at once.
async function openWindow(): Promise<void> {
  await page.getByRole('link', { name: 'Open its browser' }).click();
  await page.waitForFunction(() => document.activeElement?.tagName === 'CANVAS');
  await sleep(1000);
}
// Does something after which a field of the site waits for what is typed.
async function until(site: typeof bank, fn: () => Promise<unknown>): Promise<void> {
  const before = site.ready();
  await fn();
  await waitFor('a field that waits', () => site.ready() > before);
  await sleep(300);
}
const type = async (text: string) => { await page.keyboard.type(text); await page.keyboard.press('Enter'); };
const go = async (url: string) => { await page.keyboard.press('Control+l'); await sleep(300); await type(url); };
async function visits(site: typeof bank, fn: () => Promise<unknown>): Promise<void> {
  const before = site.visits.length;
  await fn();
  await waitFor('the bank to let them in', () => site.visits.length > before);
}
const save = async () => {
  await button('Save session and close').click();
  await page.getByText('Session saved').waitFor();
  assert.equal(page.url(), SETTINGS());
  await closed();
};

test('BR-2: the box has the session that was saved, and never the password', async () => {
  await awake(hub, id);
  await own('cookies', 'clear');
  bank.tried.splice(0);
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, permissions: ['clipboard-read', 'clipboard-write'] });
  page = await context.newPage();
  page.setDefaultTimeout(20_000);
  await page.goto(SETTINGS());
  await page.fill('input[name=password]', PASSWORD);
  await button('Sign in').click();
  assert.equal(await title(bank.url), 'Sign in');
  await own('eval', 'window.kept = "as it was"');
  await openWindow();
  await until(bank, () => type(`${bank.url}/login`));
  // What is pasted arrives as it is. The site sees a browser that no program drives.
  await page.evaluate(() => navigator.clipboard.writeText('Zażółć & 100%'));
  await until(bank, async () => { await page.keyboard.press('Control+v'); await sleep(500); await page.keyboard.press('Enter'); });
  await visits(bank, () => type('open sesame'));
  assert.deepEqual(bank.tried, [{ password: 'Zażółć & 100%', isDriven: 'false' }, { password: 'open sesame', isDriven: 'false' }]);
  // In the same page they go on to another site, and sign in there in a window that it opens.
  await until(shop, () => go(`${shop.url}/login`));
  await until(shop, async () => { await page.keyboard.press('Tab'); await page.keyboard.press('Tab'); await page.keyboard.press('Enter'); });
  await visits(shop, () => type('somebody'));
  await save();

  // The browser of the box is still where it was, and signed in to both. What a page keeps is there too,
  // also that of the first site, which was no longer open.
  assert.equal(await own('eval', 'window.kept'), '"as it was"');
  assert.deepEqual([await title(bank.url), await title(shop.url)], ['Incoming payments', 'Incoming payments']);
  assert.equal(bank.themes.at(-1), 'dark');
  await sleep(6000);
  for (const secret of ['open sesame', 'Zażółć & 100%']) {
    const { stdout, status } = spawnSync('grep', ['-rlaF', secret, hub.dataDir], { encoding: 'utf8' });
    assert.deepEqual([stdout, status], ['', 1], 'neither the box nor the hub has the password');
  }
  assert.ok(!hub.output().includes('open sesame'));
});

test('BR-2: it opens with the session of the box, which stays as it is without a save', async () => {
  // The box has a sign-in that the admin did not make.
  await own('cookies', 'clear');
  await own('open', `${shop.url}/login`);
  await own('fill', 'input[name=password]', 'open sesame');
  await own('click', 'button');
  await own('wait', 'ul');
  await sleep(6000);
  await openWindow();
  await visits(shop, () => type(`${shop.url}/in`));
  await until(bank, () => go(`${bank.url}/login`));
  await visits(bank, () => type('open sesame'));
  await button('Cancel').click();
  await closed();
  assert.equal(page.url(), SETTINGS());
  assert.deepEqual([await title(shop.url), await title(bank.url)], ['Incoming payments', 'Sign in']);

  // What was saved is there when it is opened again at once. Whoever closes the last page has another,
  // and is still signed in. A page that asks something does not keep the session from being saved.
  const { x, y } = await (async () => { await openWindow(); return (await page.getByTestId('screen').boundingBox())!; })();
  await until(bank, () => type(`${bank.url}/login`));
  await visits(bank, () => type('open sesame'));
  await save();
  await openWindow();
  await visits(bank, () => type(`${bank.url}/in`));
  assert.equal(await waitFor('the page', () => bank.themes.at(-1)), 'dark');
  // Chrome ends with its last page and is started again. It is told from the one before by what it calls itself.
  const [its] = windows();
  const chrome = () => docker('exec', its, 'sh', '-c', 'curl -s http://127.0.0.1:9333/json/version || true');
  const first = chrome();
  await page.mouse.click(x + 256, y + 21);
  await waitFor('another Chrome', () => { const now = chrome(); return !!now && now !== first; });
  await sleep(2000);
  await visits(shop, () => type(`${shop.url}/in`));
  await until(shop, () => go(`${shop.url}/ask`));
  await save();
  assert.deepEqual([await title(shop.url), await title(bank.url)], ['Incoming payments', 'Incoming payments']);

  // Where the admin signs out, the box is signed out too.
  await openWindow();
  await until(bank, () => type(`${bank.url}/logout`));
  await save();
  assert.deepEqual([await title(shop.url), await title(bank.url)], ['Incoming payments', 'Sign in']);
  assert.equal(await own('eval', 'localStorage.length'), '0');

  // After a reset the box is signed out everywhere, and nothing is left of what its browser kept.
  await openWindow();
  await button('Reset session and close').click();
  await button('Reset').click();
  await page.getByText('Session reset').waitFor();
  assert.equal(page.url(), SETTINGS());
  await closed();
  assert.equal(await title(shop.url), 'Sign in');
  assert.doesNotMatch(await own('cookies'), /key\d+=/);
  await openWindow();
  await until(shop, () => type(`${shop.url}/in`));
  await button('Cancel').click();
  await closed();
});

test('BR-2: only the admin reaches it, and it leaves nothing behind', async () => {
  const start = async (): Promise<number> => (await hub.op('box_browser_start', { id })).session;
  const session = await start();
  const [{ name, value }] = await page.context().cookies(`${hub.url}/api/`);
  const Cookie = `${name}=${value}`;
  const knock = (number: number, headers: http.OutgoingHttpHeaders) => new Promise((resolve) => {
    http.request({ port: hub.port, path: `/api/box_browser_screen/${id}/${number}`, headers: { Connection: 'Upgrade', Upgrade: 'websocket', 'Sec-WebSocket-Version': '13', 'Sec-WebSocket-Key': 'dGhlIHNhbXBsZSBub25jZQ==', ...headers } })
      .on('upgrade', (_, socket) => { socket.destroy(); resolve(101); }).on('response', (res) => { res.resume(); resolve(res.statusCode); }).end();
  });
  assert.deepEqual(await Promise.all([
    knock(session, {}), knock(session, { Cookie, Origin: 'https://1.boxes.example' }), knock(session, { Cookie, Origin: 'null' }), knock(session + 1, { Cookie, Origin: hub.url }), knock(session, { Cookie, Origin: hub.url }),
  ]), [403, 403, 403, 404, 101]);
  // Its screen is reached through the hub alone, and not by other containers.
  const address = docker('inspect', windows()[0], '--format', '{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}');
  await assert.rejects(fetch(`http://${address}:5905/`));
  // It can read the home of the box, where the session is, and has nothing else of it.
  const { Env, Mounts } = JSON.parse(docker('inspect', windows()[0], '--format', '{"Env": {{json .Config.Env}}, "Mounts": {{json .Mounts}}}'));
  assert.deepEqual(Mounts.map((m: any) => [m.Destination, m.RW]).sort(), [['/box', false], ['/opt/grimbox', false]]);
  assert.ok(!Env.some((e: string) => /SECRET|TOKEN/.test(e)));

  // Another one takes its place.
  const next = await start();
  await assert.rejects(hub.op('box_browser_save', { id, session }), /The browser is closed/);
  await waitFor('the first to go', () => windows().length === 1);
  await hub.op('box_browser_end', { id, session: next });
  await closed();

  // It goes with the box when that is changed, and can be opened again.
  await openWindow();
  await hub.op('box_update', { id, env: [] });
  await page.getByTestId('over').getByText('The browser was closed.').waitFor();
  await closed();
  await button('Open it again').click();
  await page.waitForFunction(() => document.activeElement?.tagName === 'CANVAS');
  // Whoever leaves the page has closed it.
  await page.getByRole('link', { name: 'Schedule' }).click();
  await closed();

  // Nobody looks at this one.
  await start();
  await closed(45_000);
});

test('BR-2: a box without such a browser is told what is missing', async () => {
  const { id: plain } = await hub.op('box_create', { name: 'Plain', container: 'own', files: SMALL });
  await isUp(hub, plain);
  await assert.rejects(hub.op('box_browser_start', { id: plain }), /The container of the box has no bun, Xvnc, matchbox-window-manager, google-chrome-stable\. The admin can give it the container with a browser\./);
  await waitFor('nothing to be left', () => !windows().length);
});
