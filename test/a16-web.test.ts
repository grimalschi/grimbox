// A-16 Web interface, in a real browser (Chromium through Playwright): signing in, scenario A-1 from
// adding the server to issuing the key, a rule, an approval request, the call in the journal, a function.
import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { chromium, type Browser, type Locator, type Page } from 'playwright';
import { startHub, mcpClient, textOf, buildInterface, ROOT, PASSWORD } from './helpers.ts';

buildInterface();

const hub = await startHub('a16');
let browser: Browser;
let page: Page;
const problems: string[] = [];
before(async () => {
  browser = await chromium.launch();
  page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  page.on('pageerror', (e) => problems.push(`page error: ${e.message}`));
  page.on('console', (m) => { if (m.type() === 'error' && !/401/.test(m.text())) problems.push(`console: ${m.text()}`); });
});
after(async () => {
  await browser?.close();
  await hub.cleanup();
});

async function failShot(name: string): Promise<void> {
  await page.screenshot({ path: path.join(ROOT, '.test-data', `a16-${name}.png`), fullPage: true }).catch(() => {});
}

const section = (name: string) => page.locator('aside').getByRole('link', { name }).click();
const heading = (name: string) => page.getByRole('heading', { name, exact: true, level: 1 });
const button = (name: string, inside: Page | Locator = page) => inside.getByRole('button', { name, exact: true });
const turnedOn = async (toggle: Locator) => (await toggle.getAttribute('aria-checked')) === 'true';
// Chooses one of the options of a list that opens when pressed.
async function choose(name: string, option: string): Promise<void> {
  await page.locator(`[data-name=${name}]`).click();
  await page.getByRole('option', { name: option, exact: true }).click();
}

test('A-16: the admin works through the web interface', async (t) => {
  const step = (name: string, fn: () => Promise<void>) => t.test(name, async () => {
    try { await fn(); } catch (e) { await failShot(name.replace(/\W+/g, '-')); throw e; }
  });
  await step('signs in with the password', async () => {
    await page.goto(hub.url);
    await heading('Sign in').waitFor();
    await page.fill('input[name=password]', 'not the password');
    await button('Sign in').click();
    await page.getByRole('alert').filter({ hasText: 'The password is not correct' }).waitFor();
    await page.fill('input[name=password]', PASSWORD);
    await button('Sign in').click();
    await heading('Endpoints').waitFor();
    // DEP-8: the files of the page are sent compressed, and as they are to whoever does not accept that.
    const file = await page.locator('script[src]').getAttribute('src');
    const [small, plain] = await Promise.all(['gzip', 'identity'].map((accepts) => fetch(`${hub.url}${file}`, { headers: { 'Accept-Encoding': accepts } })));
    assert.deepEqual([small.headers.get('content-encoding'), plain.headers.get('content-encoding')], ['gzip', null]);
    assert.equal(await small.text(), await plain.text());
    // AD-4: the sections of this side, three of them under the heading MCP.
    assert.deepEqual(await page.locator('aside nav a').allInnerTexts(), ['Agents', 'Functions', 'Mailboxes', 'Endpoints', 'Connections', 'Servers', 'Journal', 'Settings']);
    assert.equal(await page.locator('aside nav > div').first().innerText(), 'MCP');
  });

  await step('adds an image server', async () => {
    await section('Servers');
    await page.getByRole('link', { name: 'New server' }).first().click();
    await page.fill('input[name=server-name]', 'Time');
    await page.fill('input[name=image]', 'mcp/time');
    await button('Add server').click();
    await heading('Time').waitFor();
  });

  await step('creates a connection; its tools arrive turned off', async () => {
    await page.getByRole('link', { name: 'New connection' }).click();
    await heading('New connection').waitFor();
    // Opened from the page of the server, the form has that server chosen.
    await page.fill('input[name=name]', 'time');
    await button('Create and read tools').click();
    await heading('time').waitFor({ timeout: 60_000 });
    const item = page.locator('[data-tool=get_current_time]');
    await item.waitFor();
    await item.getByText('New', { exact: true }).waitFor();
    const toggle = item.getByRole('switch');
    assert.equal(await turnedOn(toggle), false);
    assert.equal(await toggle.isDisabled(), true, 'cannot be enabled before confirming');
  });

  await step('confirms and enables the tools', async () => {
    await page.getByRole('button', { name: /^Confirm all/ }).click();
    await page.locator('[data-tool=get_current_time]').getByText('New', { exact: true }).waitFor({ state: 'detached' });
    await button('Enable all').click();
    await page.locator('[data-tool=get_current_time] [role=switch][aria-checked=true]').waitFor();
    assert.ok(await turnedOn(page.locator('[data-tool=convert_time]').getByRole('switch')));
  });

  let key = '';
  await step('creates an endpoint, attaches the connection, issues a key', async () => {
    await section('Endpoints');
    await button('New endpoint').first().click();
    const dialog = page.getByRole('dialog');
    await dialog.locator('input[name=name]').fill('assistant');
    await button('Create endpoint', dialog).click();
    await heading('assistant').waitFor();
    assert.equal(await page.getByTestId('endpoint-url').innerText(), `${hub.url}/mcp/assistant`);
    await button('Attach connection').click();
    await choose('connection', 'time (Time)');
    assert.equal(await dialog.locator('input[name=prefix]').inputValue(), 'time_');
    await button('Attach', dialog).click();
    await page.getByText('time_get_current_time', { exact: true }).waitFor();
    await button('Issue key').click();
    await dialog.locator('input[name=label]').fill('Claude Code');
    await button('Issue key', dialog).click();
    key = await page.getByTestId('issued-key').innerText();
    assert.match(key, /^gbk_/);
    await button('Done', dialog).click();
    // The key is listed masked; the admin can see it again at any time (EP-4).
    const row = page.locator('tr', { hasText: 'Claude Code' });
    await row.locator('code', { hasText: '********' }).waitFor();
    await button('Show', row).click();
    await row.locator('code', { hasText: key }).waitFor();
  });

  await step('an MCP client lists and calls the tools with the key', async () => {
    const client = await mcpClient(`${hub.url}/mcp/assistant`, key);
    const names = (await client.listTools()).tools.map((x) => x.name).sort();
    assert.deepEqual(names, ['time_convert_time', 'time_get_current_time']);
    const r = await client.callTool({ name: 'time_get_current_time', arguments: { timezone: 'UTC' } });
    assert.match(textOf(r), /"timezone": "UTC"/);
    await client.close();
  });

  await step('sets a rule on a tool, decides the requests that come, finds the calls in the journal', async () => {
    await section('Connections');
    await page.getByRole('link', { name: 'time', exact: true }).click();
    await page.locator('[data-tool=get_current_time]').click();
    const rules = page.getByTestId('tool-detail').getByTestId('rules-form');
    await rules.getByRole('switch').click();
    await button('Save rules', rules).click();
    await page.locator('[data-tool=get_current_time]').getByText('Approval', { exact: true }).waitFor();
    await page.keyboard.press('Escape');
    await page.getByTestId('tool-detail').waitFor({ state: 'detached' });

    const client = await mcpClient(`${hub.url}/mcp/assistant`, key);
    const call = (timezone: string) => client.callTool({ name: 'time_get_current_time', arguments: { timezone } });
    // AP-8: a request comes up in the corner of the page that is open, the one that waits longest first.
    const corner = page.getByRole('region', { name: 'Approval request' });
    const first = call('Asia/Tokyo');
    await corner.getByText('"Asia/Tokyo"').waitFor({ timeout: 10_000 });
    assert.match(await corner.innerText(), /^Claude Code wants to call\s+get_current_time\s+of time\s/);
    const second = call('Europe/Paris');
    await corner.getByText('1 more').waitFor({ timeout: 10_000 });
    await button('Approve', corner).click();
    assert.match(textOf(await first), /Asia\/Tokyo/);
    // One that is put off waits in the list, on the side of the agents.
    await corner.getByText('"Europe/Paris"').waitFor();
    await button('Later', corner).click();
    await corner.waitFor({ state: 'detached' });
    await page.locator('aside').getByRole('link', { name: 'Agents: 1 approval waiting' }).click();
    await page.getByText('No agents yet').waitFor();
    assert.equal(await page.locator('aside').getByTestId('count').innerText(), '1');
    await section('Approvals');
    const card = page.getByTestId('approval');
    assert.match(await card.innerText(), /get_current_time[^]*Europe\/Paris/);
    await card.getByRole('button', { name: 'Copy approve address' }).waitFor();
    await button('Reject', card).click();
    assert.match(textOf(await second), /^Rejected/);
    await client.close();
    // Requests stay listed after they ended.
    const ended = page.getByTestId('approvals-ended');
    await ended.locator('tr', { hasText: 'Europe/Paris' }).getByText('Rejected', { exact: true }).waitFor();
    await ended.locator('tr', { hasText: 'Asia/Tokyo' }).getByText('Approved', { exact: true }).waitFor();

    // The other side opens where it was left.
    await section('Manage');
    await heading('time').waitFor();
    await section('Journal');
    await page.fill('input[name=search]', 'Tokyo');
    // The rejected call is not among what is found.
    await page.getByTestId('journal-row').filter({ hasText: 'Rejected' }).waitFor({ state: 'detached' });
    const row = page.getByTestId('journal-row').filter({ hasText: 'get_current_time' }).first();
    const text = await row.innerText();
    assert.match(text, /Claude Code/);
    assert.match(text, /Approved/);
    assert.match(text, /Succeeded/);
    await row.click();
    await page.getByTestId('journal-detail').filter({ hasText: 'Asia/Tokyo' }).waitFor();
    await page.keyboard.press('Escape');
    await page.getByTestId('journal-detail').waitFor({ state: 'detached' });
  });

  await step('creates a function and opens its address', async () => {
    await section('Functions');
    await page.getByRole('link', { name: 'New function' }).first().click();
    await page.fill('input[name=function-name]', 'hello');
    await button('Create function').click();
    const address = page.getByTestId('function-url');
    await address.waitFor({ timeout: 120_000 });
    assert.equal(await address.innerText(), `${hub.url}/fn/hello/`);
    assert.equal(await (await fetch(`${hub.url}/fn/hello/`)).text(), 'Hello from a function.\n');
    await page.getByText('Running', { exact: true }).waitFor();

    // CON-11: the function can be chosen as the approval function of a connection.
    await section('Connections');
    await page.getByRole('link', { name: 'time', exact: true }).click();
    await choose('approval-function', 'hello');
    await page.locator('[data-sonner-toast]').getByText('Saved', { exact: true }).waitFor();
    await hub.signIn();
    assert.equal((await hub.op('function_list'))[0].approves_for[0], 'time');
  });

  await step('renames a connection; the endpoint keeps the names of its tools', async () => {
    await section('Connections');
    await page.getByRole('link', { name: 'time', exact: true }).click();
    await button('More').click();
    await page.getByRole('menuitem', { name: 'Rename' }).click();
    const dialog = page.getByRole('dialog');
    await dialog.locator('input[name=name]').fill('clock');
    await button('Rename', dialog).click();
    await heading('clock').waitFor();
    await section('Endpoints');
    await page.getByRole('link', { name: 'assistant', exact: true }).click();
    await page.getByText('time_get_current_time', { exact: true }).first().waitFor();
    // EP-3: the admin changes the prefix of the attachment.
    await button('Change prefix').click();
    const popover = page.locator('[data-slot=popover-content]');
    await popover.locator('input[name=prefix]').fill('clock_');
    await button('Save', popover).click();
    await page.getByText('clock_get_current_time', { exact: true }).first().waitFor();
    await popover.waitFor({ state: 'detached' });
  });

  await step('duplicates a connection', async () => {
    await section('Connections');
    await page.getByRole('link', { name: 'clock', exact: true }).click();
    await heading('clock').waitFor();
    await button('More').click();
    await page.getByRole('menuitem', { name: 'Duplicate' }).click();
    const dialog = page.getByRole('dialog');
    assert.equal(await dialog.locator('input[name=name]').inputValue(), 'clock_2');
    await button('Duplicate', dialog).click();
    await heading('clock_2').waitFor();
    assert.equal(await turnedOn(page.locator('[data-tool=get_current_time]').getByRole('switch')), true);
    await page.getByText('Not in any endpoint').waitFor();
  });

  await step('no page is longer than the window', async () => {
    await page.setViewportSize({ width: 1280, height: 400 });
    // The rest of a row opens it as its name does.
    for (const [name, what] of [['Endpoints', 'Attach connection'], ['Functions', 'Save function']]) {
      await section(name);
      const cell = page.locator('main table td').filter({ has: page.locator('code') }).first();
      const { width, height } = (await cell.boundingBox())!;
      await cell.click({ position: { x: width - 6, y: height / 2 } });
      await button(what).first().waitFor();
    }
    assert.deepEqual(await page.evaluate(() => [document.documentElement.scrollHeight, document.querySelector('main > div')!.scrollHeight > 400]), [400, true]);
    await page.setViewportSize({ width: 1280, height: 900 });
  });

  await step('sees the hub itself among the connections, with the operations as its tools', async () => {
    await section('Connections');
    await page.getByRole('link', { name: 'grimbox', exact: true }).click();
    await heading('grimbox').waitFor();
    await page.getByText('The hub itself', { exact: true }).first().waitFor();
    await page.locator('[data-tool=connection_create]').waitFor();
    assert.equal(await turnedOn(page.locator('[data-tool=secret_show]').getByRole('switch')), false, 'the tool that shows secrets is off');
    assert.equal(await page.getByRole('button', { name: 'More' }).count(), 0, 'the hub itself cannot be removed');
  });

  assert.deepEqual(problems, [], 'the pages raised no errors');
});
