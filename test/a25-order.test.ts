// A-25 Order: the admin keeps the boxes in folders and in an order of their own, with the operations and, in a real
// browser, by dragging them.
import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { chromium, type Browser, type Page } from 'playwright';
import { startHub, buildInterface, waitFor, ROOT, PASSWORD, SMALL } from './helpers.ts';

buildInterface();

const hub = await startHub('a25');
let browser: Browser;
const problems: string[] = [];
before(async () => {
  await hub.signIn();
  browser = await chromium.launch();
});
after(async () => {
  await browser?.close();
  await hub.cleanup();
});

// The list in one line: Work(Clerk Bank()) Assistant
type Entry = { kind: 'box' | 'folder'; id: number; name: string; holds?: Entry[] };
const line = (entries: Entry[]): string => entries.map(({ name, holds }) => (holds ? `${name}(${line(holds)})` : name)).join(' ');
const kept = async () => line(await hub.op('folder_list'));
const becomes = async (expected: string) => {
  await waitFor(`the list to be ${expected}`, async () => (await kept()) === expected, 5000).catch(async (e) => assert.equal(await kept(), expected, e.message));
};

const boxes: Record<string, number> = {};
async function box(name: string): Promise<number> {
  boxes[name] = (await hub.op('box_create', { name, container: 'own', files: SMALL, sites: null })).id;
  return boxes[name];
}
const folder = async (name: string, more: object = {}): Promise<number> => (await hub.op('folder_create', { name, ...more })).id;

test('A-25: boxes and folders stand where they were put, and by name where nobody has put them', async () => {
  for (const name of ['clerk', 'Assistant', 'Doctor', 'Bank']) await box(name);
  assert.equal(await kept(), 'Assistant Bank clerk Doctor');

  const work = await folder(' Work ');
  const home = await folder('Home', { position: 0 });
  assert.equal(await kept(), 'Home() Assistant Bank clerk Doctor Work()');
  await hub.op('box_move', { id: boxes.Doctor, folder_id: home });
  await hub.op('box_move', { id: boxes.clerk, folder_id: work });
  await hub.op('box_move', { id: boxes.Bank, folder_id: work, position: 0 });
  await hub.op('folder_move', { id: work, folder_id: null, position: 1 });
  assert.equal(await kept(), 'Home(Doctor) Work(Bank clerk) Assistant');
  // The place is the one it has afterwards, wherever it was; one that is too far is the last.
  await hub.op('box_move', { id: boxes.Bank, folder_id: work, position: 1 });
  await hub.op('folder_move', { id: home, folder_id: null, position: 99 });
  assert.equal(await kept(), 'Work(clerk Bank) Assistant Home(Doctor)');
  // A new box comes last, and the one that is gone is gone from its folder.
  await box('Accountant');
  assert.equal(await kept(), 'Work(clerk Bank) Assistant Home(Doctor) Accountant');
  await hub.op('box_remove', { id: boxes.Accountant });

  // A folder can stand in another one, but not in itself.
  const clients = await folder('Clients', { folder_id: work, position: 1 });
  await hub.op('box_move', { id: boxes.Assistant, folder_id: clients });
  assert.equal(await kept(), 'Work(clerk Clients(Assistant) Bank) Home(Doctor)');
  for (const folder_id of [work, clients]) await assert.rejects(hub.op('folder_move', { id: work, folder_id }), /409 A folder cannot be put into itself/);
  await assert.rejects(hub.op('box_move', { id: boxes.Bank, folder_id: 99 }), /404 There is no such folder/);
  await assert.rejects(hub.op('box_move', { id: 99, folder_id: null }), /404 There is no such box/);
  await assert.rejects(folder('Lost', { folder_id: 99 }), /404 There is no such folder/);
  await assert.rejects(folder('Lost', { folder_id: 0 }), /404 There is no such folder/);
  for (const name of ['', '  ']) await assert.rejects(hub.op('folder_rename', { id: work, name }), /400 The folder needs a name/);
  assert.equal(await kept(), 'Work(clerk Clients(Assistant) Bank) Home(Doctor)', 'what was refused has changed nothing');

  // What a removed folder held takes its place, and everything outlasts a restart of the hub.
  await hub.op('folder_rename', { id: work, name: 'Office' });
  await hub.op('folder_remove', { id: clients });
  await hub.stop();
  await hub.start();
  await hub.signIn();
  assert.equal(await kept(), 'Office(clerk Assistant Bank) Home(Doctor)');
  for (const id of [work, home]) await hub.op('folder_remove', { id });
  assert.equal(await kept(), 'clerk Assistant Bank Doctor');
});

test('A-25: the admin arranges the boxes by dragging them', async (t) => {
  let page: Page;
  const signedIn = async (at: string, options: object = {}) => {
    const page = await (await browser.newContext({ viewport: { width: 1280, height: 800 }, ...options })).newPage();
    page.setDefaultTimeout(10_000);
    page.on('pageerror', (e) => problems.push(`page error: ${e.message}`));
    await page.goto(hub.url + at);
    await page.fill('input[name=password]', PASSWORD);
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();
    await page.locator('aside [data-row]').first().waitFor();
    return page;
  };
  const step = (name: string, fn: () => Promise<void>) => t.test(name, async () => {
    try { await fn(); } catch (e) {
      await page?.screenshot({ path: path.join(ROOT, '.test-data', `a25-${name.replace(/\W+/g, '-')}.png`) }).catch(() => {});
      throw e;
    }
  });
  const rows = (on = page) => on.locator('aside [data-row]').evaluateAll((all) => all.map((row) => (row as HTMLElement).innerText.split('\n')[0]).join(' '));
  const row = (name: string, on = page) => on.locator('aside [data-row]').filter({ hasText: name }).first();
  const [dropLine, dropIn] = ['drop-line', 'drop-in'].map((mark) => () => page.getByTestId(mark));
  const nameField = () => page.locator('input[name=folder-name]');
  const at = () => new URL(page.url()).pathname;

  // Takes a row and holds it over another, so far down in it as `part` says of its height. To hover waits
  // until the row has come to rest.
  const carry = async (name: string, over: string, part: number) => {
    await row(name).hover({ position: { x: 70, y: 12 } });
    await page.mouse.down();
    await page.mouse.move(120, (await row(name).boundingBox())!.y + 20);
    await page.locator('html[data-dragging]').waitFor();
    await row(over).hover({ position: { x: 70, y: 30 * part } });
  };
  const drag = async (name: string, over: string, part: number, mark: () => ReturnType<typeof dropLine>) => {
    await carry(name, over, part);
    await mark().waitFor();
    await page.mouse.up();
  };
  const choose = async (name: string, ...items: string[]) => {
    // A menu that is still going away has the same entries as the next one.
    await page.getByRole('menu').first().waitFor({ state: 'detached' });
    await row(name).hover();
    await page.getByRole('button', { name: `More about ${name}`, exact: true }).click();
    for (const item of items) await page.getByRole('menuitem', { name: item, exact: true }).click();
  };

  const turn = async (name: string, isOpen: boolean) => {
    const folder = row(name).getByRole('button').first();
    if ((await folder.getAttribute('aria-expanded')) !== String(isOpen)) await folder.click();
  };
  const beginFolder = async () => {
    await page.locator('aside nav').first().hover();
    await page.getByRole('button', { name: 'New folder', exact: true }).click();
    await page.locator('input[name=folder-name]:focus').and(page.locator('[value="New folder"]')).waitFor();
  };

  await step('makes a folder and drags boxes into it', async () => {
    page = await signedIn('/schedule');
    assert.equal(await rows(), 'clerk Assistant Bank Doctor');
    await beginFolder();
    await page.keyboard.type('Work');
    await page.keyboard.press('Enter');
    await becomes('Work() clerk Assistant Bank Doctor');
    await page.getByText('No boxes inside').waitFor();
    await drag('Bank', 'Work', 0.5, dropIn);
    await drag('Doctor', 'Work', 0.5, dropIn);
    await becomes('Work(Bank Doctor) clerk Assistant');
    assert.equal(at(), '/schedule', 'the end of a drag opens nothing');
  });

  await step('gives them another order, in the folder and outside, with a line that shows the place', async () => {
    await drag('clerk', 'Doctor', 0.2, dropLine);
    await becomes('Work(Bank clerk Doctor) Assistant');
    await drag('Bank', 'Assistant', 0.8, dropLine);
    await becomes('Work(clerk Doctor) Assistant Bank');
    await drag('Assistant', 'Work', 0.1, dropLine);
    await becomes('Assistant Work(clerk Doctor) Bank');
    // Below the last row of a folder the pointer goes out of it to the left.
    await carry('Assistant', 'Doctor', 0.8);
    await dropLine().waitFor();
    const within = (await dropLine().boundingBox())!.x;
    await row('Doctor').hover({ position: { x: 10, y: 24 } });
    await waitFor('the line to begin farther to the left', async () => (await dropLine().boundingBox())!.x < within);
    // It is seen in its new place before the hub is told, and the next step looks at what the hub is told.
    await Promise.all([page.waitForRequest(/_move$/), page.mouse.up()]);
    await becomes('Work(clerk Doctor) Assistant Bank');
  });

  await step('changes nothing at the same place, beside the list or after Escape', async () => {
    const asked: unknown[] = [];
    page.on('request', (r) => { if (r.url().endsWith('_move')) asked.push([r.url(), r.postData()]); });
    await carry('Assistant', 'Assistant', 0.9);
    assert.equal(await dropLine().count(), 0);
    await page.mouse.up();
    await row('Bank').click();
    await page.getByLabel('Message', { exact: true }).waitFor();
    await carry('Assistant', 'Work', 0.5);
    await page.keyboard.press('Escape');
    await page.locator('html:not([data-dragging])').waitFor();
    await page.mouse.up();
    await carry('Assistant', 'Work', 0.5);
    await page.mouse.move(900, 400, { steps: 3 });
    await dropIn().waitFor({ state: 'detached' });
    await page.mouse.up();
    assert.deepEqual([asked, at()], [[], `/boxes/${boxes.Bank}/chats/new`]);
  });

  await step('closes a folder, which tells what is new in it and opens for what is held over it', async () => {
    const db = new DatabaseSync(path.join(hub.dataDir, 'grimbox.db'));
    for (const [i, name] of ['clerk', 'clerk', 'Doctor'].entries()) db.prepare('INSERT INTO chats (id, box_id, title, created_at, said_at, unseen) VALUES (?, ?, ?, 1, 1, 1)').run(`chat-${i}`, boxes[name], 'A chat');
    db.close();
    await row('Work').click();
    assert.equal(await rows(), 'Work Assistant Bank');
    await row('Work').getByRole('button', { name: 'Work 3 unread chats' }).waitFor();
    await carry('Assistant', 'Work', 0.5);
    await row('clerk').waitFor();
    await page.mouse.up();
    await becomes('Work(clerk Doctor Assistant) Bank');
    // It opens with the page of a box in it too, and is marked in its place while it is closed.
    await row('clerk').click();
    await row('Work').click();
    assert.equal(await rows(), 'Work Bank');
    await page.reload();
    await row('clerk').waitFor();
    await row('Work').click();
  });

  await step('drags a folder with everything in it, but not into itself', async () => {
    await beginFolder();
    await page.keyboard.type('All');
    // What was typed counts also when the admin goes on without Enter.
    await row('Bank').click();
    await becomes('All() Work(clerk Doctor Assistant) Bank');
    // A folder that is taken closes, and others come under the pointer where the list was scrolled. It goes
    // nowhere all the same, until the pointer does.
    await turn('Work', true);
    await page.setViewportSize({ width: 1280, height: 350 });
    const list = page.locator('aside nav').first();
    assert.ok(await list.evaluate((nav) => { nav.scrollTop = nav.scrollHeight; return nav.scrollTop > 30; }));
    await row('Work').hover({ position: { x: 70, y: 12 } });
    await page.mouse.down();
    await page.mouse.move(86, (await row('Work').boundingBox())!.y + 16);
    await waitFor('the list to be shorter', () => list.evaluate((nav) => nav.scrollTop === 0));
    await page.waitForTimeout(100);
    assert.equal(await page.locator('html[data-dragging]').count() + await dropIn().count() + await dropLine().count(), 1);
    await page.mouse.up();
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.waitForTimeout(100);
    assert.equal(await kept(), 'All() Work(clerk Doctor Assistant) Bank');
    await drag('Work', 'All', 0.5, dropIn);
    await becomes('All(Work(clerk Doctor Assistant)) Bank');
    await carry('All', 'All', 0.5);
    await page.waitForTimeout(100);
    assert.equal(await dropIn().count(), 0);
    await page.mouse.up();
    await drag('Work', 'Bank', 0.9, dropLine);
    await becomes('All() Bank Work(clerk Doctor Assistant)');
  });

  await step('does the same with the menus', async () => {
    await choose('Bank', 'Move to', 'All');
    await becomes('All(Bank) Work(clerk Doctor Assistant)');
    await choose('Bank', 'Move to', 'New folder');
    await nameField().waitFor();
    await page.keyboard.type('Money');
    await page.keyboard.press('Enter');
    await becomes('All(Money(Bank)) Work(clerk Doctor Assistant)');
    await choose('All', 'Move to');
    const refused = page.getByRole('menuitem', { disabled: true });
    await refused.first().waitFor();
    assert.deepEqual(await refused.allInnerTexts(), ['All', 'Money']);
    await page.keyboard.press('Escape');
    await page.keyboard.press('Escape');
    await choose('Money', 'Move to', 'No folder');
    await becomes('All() Work(clerk Doctor Assistant) Money(Bank)');
    await choose('Money', 'Rename');
    await nameField().waitFor();
    await page.keyboard.type('Nothing');
    await page.keyboard.press('Escape');
    await nameField().waitFor({ state: 'detached' });
    // A folder makes others in it, and boxes.
    await choose('All', 'New folder');
    await nameField().waitFor();
    await page.keyboard.type('Inner');
    await page.keyboard.press('Enter');
    await becomes('All(Inner()) Work(clerk Doctor Assistant) Money(Bank)');
    await choose('Inner', 'New box');
    await page.getByRole('dialog').getByLabel('Name').fill('Newcomer');
    await page.getByRole('button', { name: 'Create box' }).click();
    await becomes('All(Inner(Newcomer)) Work(clerk Doctor Assistant) Money(Bank)');
    await row('Newcomer').locator('[aria-current=page]').waitFor();
    await hub.op('box_remove', { id: Number(at().split('/')[2]) });
    await page.goto(`${hub.url}/schedule`);
    await choose('Inner', 'Remove');
    // An empty folder goes at once, another after a question.
    await choose('All', 'Remove');
    await becomes('Work(clerk Doctor Assistant) Money(Bank)');
    await choose('Money', 'Remove');
    await page.getByRole('alertdialog').getByRole('button', { name: 'Remove', exact: true }).click();
    await becomes('Work(clerk Doctor Assistant) Bank');
  });

  await step('puts it where the line is, also when the list has changed elsewhere meanwhile', async () => {
    await turn('Work', true);
    await waitFor('the list without them', async () => (await rows()) === 'Work clerk Doctor Assistant Bank', 6000);
    await carry('clerk', 'Bank', 0.8);
    const [{ id: work }] = await hub.op('folder_list');
    await hub.op('folder_remove', { id: work });
    await waitFor('the list without the folder', async () => (await rows()) === 'clerk Doctor Assistant Bank', 6000);
    await row('Assistant').hover({ position: { x: 70, y: 24 } });
    await dropLine().waitFor();
    await page.mouse.up();
    await becomes('Doctor Assistant clerk Bank');
    const again = await folder('Work', { position: 0 });
    for (const name of ['clerk', 'Doctor', 'Assistant']) await hub.op('box_move', { id: boxes[name], folder_id: again });
  });

  await step('shows a move before the hub has done it, and takes it back when the hub refuses', async () => {
    let answer = () => {};
    await page.route('**/api/box_move', async (route) => {
      await new Promise<void>((resolve) => { answer = resolve; });
      await route.fulfill({ status: 409, json: { error: 'It cannot be moved.' } });
    });
    await page.goto(`${hub.url}/schedule`);
    await row('Bank').waitFor();
    await turn('Work', true);
    await drag('Bank', 'clerk', 0.2, dropLine);
    await waitFor('the row in its new place', async () => (await rows()) === 'Work Bank clerk Doctor Assistant', 2000);
    // The list is read again meanwhile.
    await page.waitForResponse((r) => r.url().endsWith('/api/folder_list'));
    assert.equal(await rows(), 'Work Bank clerk Doctor Assistant');
    answer();
    await page.getByText('It cannot be moved.').waitFor();
    await waitFor('the row where it was', async () => (await rows()) === 'Work clerk Doctor Assistant Bank', 5000);
    await page.unroute('**/api/box_move');
  });

  await step('finds the same folders in another browser, where none is closed', async () => {
    await turn('Work', false);
    const other = await signedIn('/schedule');
    assert.equal(await rows(other), 'Work clerk Doctor Assistant Bank');
    await page.reload();
    await row('Bank').waitFor();
    assert.equal(await rows(), 'Work Bank');
  });

  await step('does it with a finger, which has to rest first', async () => {
    page = await signedIn('/schedule', { hasTouch: true, viewport: { width: 1280, height: 280 } });
    const client = await page.context().newCDPSession(page);
    const touch = (type: 'touchStart' | 'touchMove' | 'touchEnd', ...touchPoints: { x: number; y: number }[]) => client.send('Input.dispatchTouchEvent', { type, touchPoints });
    const scrolled = () => page.locator('aside nav').first().evaluate((list) => list.scrollTop);
    const middle = async (name: string) => { const { x, y } = (await row(name).boundingBox())!; return { x: x + 70, y: y + 15 }; };
    // One that moves at once scrolls the list.
    const from = await middle('clerk');
    await touch('touchStart', from);
    for (const up of [15, 30, 45, 60]) await touch('touchMove', { ...from, y: from.y - up });
    // It stops before it leaves, or the list would roll on.
    await page.waitForTimeout(150);
    await touch('touchEnd');
    await waitFor('the list to scroll', async () => (await scrolled()) > 0);
    assert.equal(await page.locator('html[data-dragging]').count(), 0);
    await page.locator('aside nav').first().evaluate((list) => { list.scrollTop = 0; });
    await touch('touchStart', from);
    await page.locator('html[data-dragging]').waitFor();
    const to = await middle('Work');
    for (const part of [0.5, 0.9, 1]) await touch('touchMove', { x: from.x, y: from.y + (to.y - 13 - from.y) * part });
    await dropLine().waitFor();
    assert.equal(await scrolled(), 0);
    await touch('touchEnd');
    await becomes('clerk Work(Doctor Assistant) Bank');
    assert.equal(at(), '/schedule');
  });

  assert.deepEqual(problems, [], 'the pages raised no errors');
});
