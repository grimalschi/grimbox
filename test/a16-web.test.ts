// A-16 Web interface, in a real browser (Chromium through Playwright): signing in, scenario A-1 from
// adding the server to issuing the key, a rule, an approval request, the call in the journal, a function.
import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import { startHub, mcpClient, textOf, ROOT, PASSWORD } from './helpers.ts';

const hub = await startHub('a16');
let browser: Browser;
let page: Page;
const problems: string[] = [];
before(async () => {
  browser = await chromium.launch();
  page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  page.on('dialog', (d) => d.accept());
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

test('A-16: the admin works through the web interface', async (t) => {
  const step = (name: string, fn: () => Promise<void>) => t.test(name, async () => {
    try { await fn(); } catch (e) { await failShot(name.replace(/\W+/g, '-')); throw e; }
  });
  await step('signs in with the password', async () => {
    await page.goto(hub.url);
    await page.getByRole('heading', { name: 'Sign in', exact: true }).waitFor();
    await page.fill('input[name=password]', 'not the password');
    await page.click('button:has-text("Sign in")');
    await page.locator('.error-box', { hasText: 'The password is not correct' }).waitFor();
    await page.fill('input[name=password]', PASSWORD);
    await page.click('button:has-text("Sign in")');
    await page.getByRole('heading', { name: 'Endpoints', exact: true }).waitFor();
    // AD-4: the sections, the first three under the heading MCP.
    assert.deepEqual(await page.locator('.nav a').allInnerTexts(), ['Endpoints', 'Connections', 'Servers', 'Functions', 'Approvals', 'Journal', 'Settings']);
    assert.equal(await page.locator('.nav-group').innerText(), 'MCP');
  });

  await step('adds an image server', async () => {
    await page.click('nav >> text=Servers');
    await page.click('text=New server');
    await page.fill('input[name=server-name]', 'Time');
    await page.fill('input[name=image]', 'mcp/time');
    await page.click('button:has-text("Add server")');
    await page.getByRole('heading', { name: 'Time', exact: true }).waitFor();
  });

  await step('creates a connection; its tools arrive turned off', async () => {
    await page.click('text=New connection');
    await page.selectOption('select[name=server]', { label: 'Time (image: mcp/time)' });
    await page.fill('input[name=name]', 'time');
    await page.click('button:has-text("Create and read tools")');
    await page.getByRole('heading', { name: 'time', exact: true }).waitFor({ timeout: 60_000 });
    const item = page.locator('[data-tool=get_current_time]');
    await item.waitFor();
    assert.equal(await item.locator('.badge').innerText(), 'new');
    assert.equal(await item.locator('input[type=checkbox]').isChecked(), false);
    assert.equal(await item.locator('input[type=checkbox]').isDisabled(), true, 'cannot be enabled before confirming');
  });

  await step('confirms and enables the tools', async () => {
    await page.click('button:has-text("Confirm all")');
    await page.locator('[data-tool=get_current_time] .badge').waitFor({ state: 'detached' });
    await page.click('button:has-text("Enable all")');
    await page.locator('[data-tool=get_current_time] input[type=checkbox]:checked').waitFor();
    assert.ok(await page.locator('[data-tool=convert_time] input[type=checkbox]').isChecked());
  });

  let key = '';
  await step('creates an endpoint, attaches the connection, issues a key', async () => {
    await page.click('nav >> text=Endpoints');
    await page.click('button:has-text("New endpoint")');
    await page.fill('input[name=name]', 'assistant');
    await page.click('button:has-text("Create endpoint")');
    await page.getByRole('heading', { name: 'assistant', exact: true }).waitFor();
    assert.equal(await page.getByTestId('endpoint-url').innerText(), `${hub.url}/mcp/assistant`);
    await page.click('button:has-text("Attach connection")');
    await page.selectOption('select[name=connection]', { label: 'time (Time)' });
    assert.equal(await page.inputValue('input[name=prefix]'), 'time_');
    await page.click('.modal button:has-text("Attach")');
    await page.locator('code', { hasText: 'time_get_current_time' }).waitFor();
    await page.click('button:has-text("Issue key")');
    await page.fill('input[name=label]', 'Claude Code');
    await page.click('.modal button:has-text("Issue key")');
    key = await page.getByTestId('issued-key').innerText();
    assert.match(key, /^gbk_/);
    await page.click('button:has-text("Done")');
    // The key is listed masked; the admin can see it again at any time (EP-4).
    const row = page.locator('tr', { hasText: 'Claude Code' });
    await row.locator('code', { hasText: '********' }).waitFor();
    await row.locator('button:has-text("Show")').click();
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

  await step('sets a rule on a tool, decides the waiting request, finds the call in the journal', async () => {
    await page.click('nav >> text=Connections');
    await page.getByRole('link', { name: 'time', exact: true }).click();
    await page.click('[data-tool=get_current_time]');
    await page.getByTestId('tool-detail').locator('text=Required for every call').click();
    await page.click('button:has-text("Save rules")');
    await page.locator('[data-tool=get_current_time]', { hasText: 'approval' }).waitFor();

    const client = await mcpClient(`${hub.url}/mcp/assistant`, key);
    const call = client.callTool({ name: 'time_get_current_time', arguments: { timezone: 'Asia/Tokyo' } });

    await page.click('nav >> text=Approvals');
    const card = page.getByTestId('approval');
    await card.waitFor({ timeout: 10_000 });
    assert.match(await card.innerText(), /get_current_time/);
    assert.match(await card.innerText(), /Asia\/Tokyo/);
    assert.match(await card.innerText(), /Copy approve address/);
    await page.locator('.nav .count').waitFor();
    await card.getByRole('button', { name: 'Approve', exact: true }).click();
    const r = await call;
    assert.match(textOf(r), /Asia\/Tokyo/);
    await client.close();
    // AP-8: the request stays listed after it ended.
    const ended = page.getByTestId('approvals-ended');
    await ended.locator('tr', { hasText: 'get_current_time' }).locator('.badge', { hasText: 'approved' }).waitFor();

    await page.click('nav >> text=Journal');
    await page.fill('input[name=search]', 'Tokyo');
    const row = page.getByTestId('journal-row').filter({ hasText: 'get_current_time' }).first();
    await row.waitFor();
    const text = await row.innerText();
    assert.match(text, /Claude Code/);
    assert.match(text, /approved/);
    assert.match(text, /Succeeded/);
    await row.click();
    await page.locator('.detail-cell', { hasText: 'Asia/Tokyo' }).waitFor();
  });

  await step('creates a function and opens its address', async () => {
    await page.click('nav >> text=Functions');
    await page.click('text=New function');
    await page.fill('input[name=function-name]', 'hello');
    await page.click('button:has-text("Create function")');
    const address = page.getByTestId('function-url');
    await address.waitFor({ timeout: 120_000 });
    assert.equal(await address.innerText(), `${hub.url}/fn/hello/`);
    assert.equal(await (await fetch(`${hub.url}/fn/hello/`)).text(), 'Hello from a function.\n');
    await page.locator('.badge', { hasText: 'Running' }).waitFor();

    // CON-11: the function can be chosen as the approval function of a connection.
    await page.click('nav >> text=Connections');
    await page.getByRole('link', { name: 'time', exact: true }).click();
    await page.selectOption('select[name=approval-function]', { label: 'hello' });
    await page.locator('.toast').getByText('Saved', { exact: true }).waitFor();
    await hub.signIn();
    assert.equal((await hub.op('function_list'))[0].approves_for[0], 'time');
  });

  await step('sees the hub itself among the connections, with the operations as its tools', async () => {
    await page.click('nav >> text=Connections');
    await page.getByRole('link', { name: 'grimbox', exact: true }).click();
    await page.getByRole('heading', { name: 'grimbox', exact: true }).waitFor();
    await page.locator('.badge', { hasText: 'The hub itself' }).first().waitFor();
    await page.locator('[data-tool=connection_create]').waitFor();
    assert.equal(await page.locator('[data-tool=secret_show] input[type=checkbox]').isChecked(), false, 'the tool that shows secrets is off');
    assert.equal(await page.locator('button:has-text("Remove connection")').count(), 0);
  });

  assert.deepEqual(problems, [], 'the pages raised no errors');
});
