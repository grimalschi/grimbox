// A-16 Web interface, in a real browser (Chromium through Playwright): first password, scenario A-1
// from adding the server to issuing the key, a rule, a waiting approval request, the call in the journal.
import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import { startHub, mcpClient, textOf, ROOT } from './helpers.ts';

const hub = await startHub('a16');
let browser: Browser;
let page: Page;
before(async () => {
  browser = await chromium.launch();
  page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  page.on('dialog', (d) => d.accept());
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
  await step('sets the password on first start', async () => {
    await page.goto(hub.url);
    await page.getByRole('heading', { name: 'Set the admin password', exact: true }).waitFor();
    await page.fill('input[name=password]', 'browser-pass-1');
    await page.fill('input[name=repeat]', 'browser-pass-1');
    await page.click('button:has-text("Set password and continue")');
    await page.getByRole('heading', { name: 'Endpoints', exact: true }).waitFor();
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
    await page.locator('td', { hasText: 'Claude Code' }).waitFor();
  });

  await step('an MCP client lists and calls the tools with the key', async () => {
    const client = await mcpClient(`${hub.url}/mcp/assistant`, key);
    const names = (await client.listTools()).tools.map((x) => x.name).sort();
    assert.deepEqual(names, ['time_convert_time', 'time_get_current_time']);
    const r = await client.callTool({ name: 'time_get_current_time', arguments: { timezone: 'UTC' } });
    assert.match(textOf(r), /"timezone": "UTC"/);
    await client.close();
  });

  await step('sets a rule on a tool, sees the waiting request, finds the call in the journal', async () => {
    await page.click('nav >> text=Connections');
    await page.click('a:has-text("time")');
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
    assert.match(await card.innerText(), /\/approval\//);
    await page.locator('.nav .count').waitFor();
    await card.locator('button:has-text("Approve")').click();
    const r = await call;
    assert.match(textOf(r), /Asia\/Tokyo/);
    await client.close();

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
});
