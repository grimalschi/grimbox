// A-24 The web interface, in a real browser: signing in, a new box and its settings, what waits for a decision, and the
// journal. Chats, tasks, connections, mail and sites have tests of their own.
import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import path from 'node:path';
import { chromium, type Browser, type Locator, type Page } from 'playwright';
import { startHub, buildInterface, inBox, isUp, setupNotes, waitFor, ROOT, PASSWORD } from './helpers.ts';

buildInterface();

const hub = await startHub('a24');
let browser: Browser;
let page: Page;
const problems: string[] = [];
before(async () => {
  await hub.signIn();
  browser = await chromium.launch();
  page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  page.setDefaultTimeout(15_000);
  page.on('pageerror', (e) => problems.push(`page error: ${e.message}`));
  // Before the sign-in the hub answers nothing, and of a box that was just removed it knows nothing any more.
  // Chromium notices when the networks of other tests come and go. The page asks again then.
  page.on('console', (m) => { if (m.type() === 'error' && !/401|ERR_NETWORK_CHANGED/.test(m.text()) && !/\/api\/box_get$/.test(m.location().url)) problems.push(`console: ${m.text()} ${m.location().url}`); });
});
after(async () => {
  await browser?.close();
  await hub.cleanup();
});

const section = (name: string) => page.locator('aside').getByRole('link', { name }).click();
const panel = () => page.getByRole('navigation', { name: 'The box' });
const part = (name: string) => panel().getByRole('link', { name }).click();
const heading = (name: string) => page.getByRole('heading', { name, exact: true, level: 1 });
const button = (name: string, inside: Page | Locator = page) => inside.getByRole('button', { name, exact: true });
const at = () => new URL(page.url()).pathname;
const toast = (text: string) => page.locator('[data-sonner-toast]').getByText(text).last().waitFor();

test('A-24: the admin works through the web interface', async (t) => {
  const step = (name: string, fn: () => Promise<void>) => t.test(name, async () => {
    try { await fn(); } catch (e) {
      await page.screenshot({ path: path.join(ROOT, '.test-data', `a24-${name.replace(/\W+/g, '-')}.png`) }).catch(() => {});
      throw e;
    }
  });
  let office = 0;
  const box = () => hub.op('box_get', { id: office });

  await step('signs in with the password', async () => {
    // A page whose looks did not come is loaded once more. Without them a question could not be answered.
    await page.route('**/*.css', (route) => route.abort(), { times: 1 });
    await page.goto(hub.url);
    await heading('Sign in').waitFor();
    assert.match(problems.splice(0).join('\n'), /^console: Failed to load resource: net::ERR_FAILED \S+\.css$/);
    await page.fill('input[name=password]', 'not the password');
    await button('Sign in').click();
    await page.getByRole('alert').filter({ hasText: 'The password is not correct' }).waitFor();
    await page.fill('input[name=password]', PASSWORD);
    await button('Sign in').click();
    await page.getByText('No boxes yet').waitFor();
    assert.deepEqual(await page.locator('aside nav').last().locator('a').allInnerTexts(), ['Approvals', 'Schedule', 'Journal', 'Settings']);
  });

  await step('gets the page in the form that its browser takes', async () => {
    // The files are sent compressed, and as they are to whoever does not accept that.
    const file = await page.locator('script[src]').getAttribute('src');
    const [small, plain] = await Promise.all(['gzip', 'identity'].map((accepts) => fetch(`${hub.url}${file}`, { headers: { 'Accept-Encoding': accepts } })));
    assert.deepEqual([small.headers.get('content-encoding'), plain.headers.get('content-encoding')], ['gzip', null]);
    assert.equal(await small.text(), await plain.text());
    // It is in no frame of another page. Whoever offers another protocol is answered as others are.
    const answer = await new Promise<http.IncomingMessage>((resolve) => { http.get(hub.url, { headers: { Connection: 'Upgrade, HTTP2-Settings', Upgrade: 'h2c', 'HTTP2-Settings': '' } }, resolve); });
    answer.resume();
    assert.equal(answer.statusCode, 200);
    assert.match(String(answer.headers['content-security-policy']), /default-src 'self';.*frame-ancestors 'none'/);
  });

  await step('makes a box and changes what it is made from', async () => {
    await button('New box').click();
    const dialog = page.getByRole('dialog');
    await dialog.locator('input[name=box-name]').fill('Office');
    await dialog.getByRole('radio', { name: 'Of your own' }).check();
    await button('Create box', dialog).click();
    // One of your own begins on the standard one, and is not built before it is as it is wanted.
    await page.waitForURL(/\/boxes\/\d+\/settings$/);
    office = Number(at().split('/')[2]);
    const content = page.locator('textarea[name=file-content]');
    await waitFor('the Dockerfile', async () => (await content.inputValue()).includes('\nFROM standard\n'));
    assert.deepEqual([(await box()).container, (await box()).files], ['standard', []]);
    await content.fill('FROM node:24-alpine');
    await button('Add variable').click();
    await page.fill('input[name=env-name-0]', 'KEY');
    await page.fill('input[name=env-value-0]', 'open-sesame');
    await page.getByRole('checkbox', { name: 'Secret' }).click();
    await button('Save box').click();
    await toast('Box saved');
    await isUp(hub, office);
    assert.deepEqual([(await box()).files, (await box()).env], [[{ path: 'Dockerfile', content: 'FROM node:24-alpine' }], [{ name: 'KEY', value: '********', secret: true }]]);
    assert.equal((await inBox(hub, office, ['sh', '-c', 'echo $KEY; ls /etc/alpine-release'])).out, 'open-sesame\n/etc/alpine-release');
    // What is secret is shown when it is asked for.
    await page.reload();
    const value = page.locator('input[name=env-value-0]');
    assert.equal(await value.inputValue(), '********');
    await button('Show').click();
    await waitFor('the value', async () => (await value.inputValue()) === 'open-sesame');
  });

  await step('chooses what a box may do in the hub', async () => {
    await part('Connections');
    await button('Connect').click();
    const dialog = page.getByRole('dialog');
    await dialog.getByRole('radio', { name: /^The hub itself/ }).click();
    await button('Connect', dialog).click();
    const row = page.locator('[data-connection=grimbox]');
    // A request that is lost on the way is made once more.
    await page.route('**/api/connection_get', (route) => route.abort(), { times: 1 });
    await row.getByRole('button', { name: 'What it may do: grimbox' }).click();
    const shows = (name: string) => dialog.getByRole('checkbox', { name: `Show ${name}`, exact: true });
    assert.deepEqual([await shows('box_list').isChecked(), await shows('secret_show').isChecked()], [true, false]);
    assert.match(problems.splice(0).join('\n'), /^console: Failed to load resource: net::ERR_FAILED \S+\/api\/connection_get$/);
    await shows('folder_create').click();
    await dialog.getByRole('checkbox', { name: 'Approval for folder_create' }).click();
    await button('Save', dialog).click();
    await dialog.waitFor({ state: 'detached' });
    const [{ id }] = (await box()).connections;
    assert.deepEqual((await hub.op('connection_get', { id })).operations.filter((it: any) => it.approval), [{ name: 'folder_create', description: (await hub.op('connection_get', { id })).operations.find((it: any) => it.name === 'folder_create').description, on: true, approval: true }]);
  });

  await step('decides about what waits, in the corner of whatever page is open and in the list', async () => {
    const call = (name: string) => inBox(hub, office, ['hub', 'call', 'grimbox.folder_create', JSON.stringify({ name })]);
    const corner = page.getByRole('region', { name: 'Approval request' });
    // The one that waits longest comes first.
    const first = call('First');
    await corner.getByText('"First"').waitFor();
    assert.match(await corner.innerText(), /^Office wants to call\s+folder_create\s+of grimbox\s/);
    const second = call('Second');
    await corner.getByText('1 more').waitFor();
    await button('Approve', corner).click();
    assert.match((await first).out, /"id":/);
    // One that is put off waits in the list.
    await corner.getByText('"Second"').waitFor();
    await button('Later', corner).click();
    await corner.waitFor({ state: 'detached' });
    assert.equal(await page.locator('aside').getByTestId('count').innerText(), '1');
    await section('Approvals');
    const card = page.getByTestId('approval');
    assert.match(await card.innerText(), /folder_create[^]*for Office[^]*Second/);
    await button('Reject', card).click();
    assert.match((await second).err, /Rejected/);
    await page.getByText('Nothing is waiting').waitFor();
  });

  await step('finds in the journal what was done', async () => {
    await page.getByRole('link', { name: 'journal', exact: true }).click();
    const rows = page.getByTestId('journal-row');
    await rows.filter({ hasText: 'Second' }).filter({ hasText: 'Rejected' }).waitFor();
    assert.equal(await rows.count(), 2, 'those that needed approval');
    await page.fill('input[name=search]', 'First');
    await rows.filter({ hasText: 'Second' }).waitFor({ state: 'detached' });
    assert.match(await rows.first().innerText(), /Office[^]*folder_create[^]*grimbox[^]*Approved/);
    await rows.first().click();
    const detail = page.getByTestId('journal-detail');
    await detail.getByText('"name": "First"').waitFor();
    await page.keyboard.press('Escape');
    await detail.waitFor({ state: 'detached' });
    // A box has a journal of its own: what it asked others for, and what others asked it for.
    const notes = await setupNotes(hub);
    await hub.op('connection_call', { id: notes.connectionId, tool: 'list_notes' });
    await page.goto(`${hub.url}/boxes/${notes.boxId}/journal`);
    await rows.filter({ hasText: 'list_notes' }).filter({ hasText: 'The admin' }).waitFor();
    assert.equal(await rows.count(), 2);
    // The other one says what it offers since it has published that.
    await rows.filter({ hasText: 'publish' }).click();
    await detail.getByText('What it did').click();
    await detail.getByText(/^slots\.notes, “Notes”: add_note, list_notes/).waitFor();
    await page.keyboard.press('Escape');
    await detail.waitFor({ state: 'detached' });
    await page.locator('aside [data-row]').getByRole('link', { name: 'Office' }).click();
    await page.waitForURL(/\/chats\/new$/);
    await part('Journal');
    await rows.filter({ hasText: 'folder_create' }).first().waitFor();
    assert.equal(await rows.count(), 2);
  });

  await step('puts the panel of a box away, and finds it over the page on a phone', async () => {
    await part('Settings');
    await button('Hide the chats').click();
    await panel().waitFor({ state: 'hidden' });
    await button('Show the chats').click();
    await panel().waitFor();
    // No page is longer or wider than the window.
    const size = () => page.evaluate(() => [document.documentElement.scrollWidth, document.documentElement.scrollHeight]);
    await page.setViewportSize({ width: 1280, height: 400 });
    assert.deepEqual(await size(), [1280, 400]);
    await page.setViewportSize({ width: 390, height: 800 });
    await page.reload();
    for (const name of ['Tasks', 'Connections', 'Journal', 'Settings', 'New chat']) {
      await button('Show the chats').click();
      assert.match(await panel().innerText(), /^Office\n/, 'it says whose it is');
      await part(name);
      await heading(name).waitFor();
      await panel().waitFor({ state: 'hidden' });
      assert.deepEqual(await size(), [390, 800], name);
    }
    // It is out of the way as well when one chooses what is open already.
    await button('Show the chats').click();
    await part('New chat');
    await panel().waitFor({ state: 'hidden' });
    for (const name of ['Approvals', 'Schedule', 'Journal', 'Settings']) {
      await button('Show the boxes').click();
      await section(name);
      await heading(name).waitFor();
      await page.locator('aside').waitFor({ state: 'hidden' });
      assert.deepEqual(await size(), [390, 800], name);
    }
    await page.setViewportSize({ width: 1280, height: 900 });
  });

  await step('changes how long is waited, removes a box and signs out', async () => {
    await page.goto(`${hub.url}/boxes/${office}/settings`);
    await button('Remove').click();
    await page.getByRole('alertdialog').getByRole('button', { name: 'Remove' }).click();
    await toast('Box removed');
    assert.ok(!(await hub.op('box_list')).some((it: any) => it.id === office));
    await section('Settings');
    await page.locator('input[name=approval-wait]').fill('30');
    await button('Save').click();
    await waitFor('the settings', async () => (await hub.op('settings_get')).approval_wait_s === 1800);
    await button('Sign out').last().click();
    await heading('Sign in').waitFor();
  });

  assert.deepEqual(problems, [], 'the pages raised no errors');
});
