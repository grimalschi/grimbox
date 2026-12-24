// A-28 The browser of an agent for the admin, who signs in to sites in it. The browsers and the containers
// are real, the sites are banks that stand in for real ones.
import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import { execFile, spawnSync } from 'node:child_process';
import http from 'node:http';
import path from 'node:path';
import { promisify } from 'node:util';
import { chromium, type Browser, type Page } from 'playwright';
import { startHub, buildInterface, exampleFiles, keepPackages, dockerHostAddress, docker, port, sleep, waitFor, PASSWORD } from './helpers.ts';
import { startBank } from './doubles.ts';

buildInterface();
const host = dockerHostAddress();
const bank = await startBank(host, port());
const shop = await startBank(host, port());
const hub = await startHub('a28');
let browser: Browser;
let page: Page;
after(async () => {
  await browser?.close();
  for (const it of [bank, shop]) it.close();
  await hub.cleanup();
});

let id = 0;
const SETTINGS = () => `${hub.url}/manage/agents/${id}`;
const button = (name: string) => page.getByRole('button', { name, exact: true });
const windows = () => hub.containers().filter((c) => c.includes('-window-'));
const closed = (ms?: number) => waitFor('the container of the window to go', () => !windows().length, ms);
// The browser that the agent itself uses. Nobody waits for it in silence: the bank has to answer meanwhile.
const own = async (...args: string[]) => (await promisify(execFile)('docker', ['exec', `${hub.prefix}agent-${id}`, 'agent-browser', ...args])).stdout.trim();
const title = async (url: string) => { await own('open', `${url}/in`); return own('get', 'title'); };

// The admin opens the browser, where an address can be typed at once.
async function open(): Promise<void> {
  await page.getByRole('link', { name: 'Browser', exact: true }).click();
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

before(async () => {
  await hub.signIn();
  ({ id } = await hub.op('agent_create', { name: 'Bank', template: 'minimal', idle_s: 300, stop_s: 15 }));
  await waitFor('the agent to run', async () => {
    const { state, error } = await hub.op('agent_get', { id });
    assert.equal(error, null);
    return state === 'running';
  }, 400_000);
  keepPackages(path.join(hub.dataDir, 'agents', String(id), 'files'), 'minimal');
  browser = await chromium.launch();
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, permissions: ['clipboard-read', 'clipboard-write'] });
  page = await context.newPage();
  page.setDefaultTimeout(20_000);
  await page.goto(SETTINGS());
  await page.fill('input[name=password]', PASSWORD);
  await button('Sign in').click();
});

test('HA-31: the agent has the session that was saved, and never the password', async () => {
  assert.equal(await title(bank.url), 'Sign in');
  await own('eval', 'window.kept = "as it was"');
  await open();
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

  // The browser of the agent is still where it was, and signed in to both. What a page keeps is there too,
  // also that of the first site, which was no longer open.
  assert.equal(await own('eval', 'window.kept'), '"as it was"');
  assert.deepEqual([await title(bank.url), await title(shop.url)], ['Incoming payments', 'Incoming payments']);
  assert.equal(bank.themes.at(-1), 'dark');
  await sleep(6000);
  for (const secret of ['open sesame', 'Zażółć & 100%']) {
    const { stdout, status } = spawnSync('grep', ['-rlaF', secret, hub.dataDir], { encoding: 'utf8' });
    assert.deepEqual([stdout, status], ['', 1], 'neither the agent nor the hub has the password');
  }
  assert.ok(!hub.output().includes('open sesame'));
});

test('HA-31: it opens with the session of the agent, which stays as it is without a save', async () => {
  // The agent has a sign-in that the admin did not make.
  await own('cookies', 'clear');
  await own('open', `${shop.url}/login`);
  await own('fill', 'input[name=password]', 'open sesame');
  await own('click', 'button');
  await own('wait', 'ul');
  await sleep(6000);
  await open();
  await visits(shop, () => type(`${shop.url}/in`));
  await until(bank, () => go(`${bank.url}/login`));
  await visits(bank, () => type('open sesame'));
  await button('Cancel').click();
  await closed();
  assert.equal(page.url(), SETTINGS());
  assert.deepEqual([await title(shop.url), await title(bank.url)], ['Incoming payments', 'Sign in']);

  // What was saved is there when it is opened again at once. Whoever closes the last page has another,
  // and is still signed in. A page that asks something does not keep the session from being saved.
  const { x, y } = await (async () => { await open(); return (await page.getByTestId('screen').boundingBox())!; })();
  await until(bank, () => type(`${bank.url}/login`));
  await visits(bank, () => type('open sesame'));
  await save();
  await open();
  await visits(bank, () => type(`${bank.url}/in`));
  assert.equal(await waitFor('the page', () => bank.themes.at(-1)), 'dark');
  await page.mouse.click(x + 256, y + 21);
  await sleep(4000);
  await visits(shop, () => type(`${shop.url}/in`));
  await until(shop, () => go(`${shop.url}/ask`));
  await save();
  assert.deepEqual([await title(shop.url), await title(bank.url)], ['Incoming payments', 'Incoming payments']);

  // Where the admin signs out, the agent is signed out too.
  await open();
  await until(bank, () => type(`${bank.url}/logout`));
  await save();
  assert.deepEqual([await title(shop.url), await title(bank.url)], ['Incoming payments', 'Sign in']);
  assert.equal(await own('eval', 'localStorage.length'), '0');

  // After a reset the agent is signed out everywhere, and nothing is left of what its browser kept.
  await open();
  await button('Reset session and close').click();
  await button('Reset').click();
  await page.getByText('Session reset').waitFor();
  assert.equal(page.url(), SETTINGS());
  await closed();
  assert.equal(await title(shop.url), 'Sign in');
  assert.doesNotMatch(await own('cookies'), /key\d+=/);
  await open();
  await until(shop, () => type(`${shop.url}/in`));
  await button('Cancel').click();
  await closed();
});

test('HA-31: only the admin reaches it, and it leaves nothing behind', async () => {
  const start = async (): Promise<number> => (await hub.op('agent_browser_start', { id })).session;
  const session = await start();
  const [{ name, value }] = await page.context().cookies(`${hub.url}/api/`);
  const Cookie = `${name}=${value}`;
  const knock = (number: number, headers: http.OutgoingHttpHeaders) => new Promise((resolve) => {
    http.request({ port: hub.port, path: `/api/agent_browser_screen/${id}/${number}`, headers: { Connection: 'Upgrade', Upgrade: 'websocket', 'Sec-WebSocket-Version': '13', 'Sec-WebSocket-Key': 'dGhlIHNhbXBsZSBub25jZQ==', ...headers } })
      .on('upgrade', (_, socket) => { socket.destroy(); resolve(101); }).on('response', (res) => { res.resume(); resolve(res.statusCode); }).end();
  });
  assert.deepEqual(await Promise.all([
    knock(session, {}), knock(session, { Cookie, Origin: 'https://1.agents.example' }), knock(session, { Cookie, Origin: 'null' }), knock(session + 1, { Cookie, Origin: hub.url }), knock(session, { Cookie, Origin: hub.url }),
  ]), [403, 403, 403, 404, 101]);
  // Other containers could knock at it directly.
  const address = docker('inspect', windows()[0], '--format', '{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}');
  assert.equal((await fetch(`http://${address}:8080/`, { method: 'POST' })).status, 403);
  // It can read the home of the agent, where the session is, and has nothing else of it.
  const { Env, Mounts } = JSON.parse(docker('inspect', windows()[0], '--format', '{"Env": {{json .Config.Env}}, "Mounts": {{json .Mounts}}}'));
  assert.deepEqual(Mounts.map((m: any) => [m.Destination, m.RW]), [['/agent', false]]);
  assert.ok(!Env.some((e: string) => /SECRET|TOKEN/.test(e)));

  // Another one takes its place.
  const next = await start();
  await assert.rejects(hub.op('agent_browser_save', { id, session }), /The browser is closed/);
  await waitFor('the first to go', () => windows().length === 1);
  await hub.op('agent_browser_end', { id, session: next });
  await closed();

  // It goes with the agent when that is changed, and can be opened again.
  await open();
  await hub.op('agent_update', { id, idle_s: 200 });
  await page.getByTestId('over').getByText('The browser was closed.').waitFor();
  await closed();
  await button('Open it again').click();
  await page.waitForFunction(() => document.activeElement?.tagName === 'CANVAS');
  // Whoever leaves the page has closed it, and does not open it by coming back to this side.
  await page.getByRole('link', { name: 'Agents', exact: true }).first().click();
  await closed();
  await page.getByRole('link', { name: 'Manage' }).click();
  await sleep(1000);
  assert.deepEqual(windows(), []);

  // Nobody looks at this one.
  await start();
  await closed(45_000);
});

test('HA-31: an agent without such a browser is told what is missing', async () => {
  const { id: plain } = await hub.op('agent_create', { name: 'Plain', files: [{ path: 'Dockerfile', content: 'FROM oven/bun:1-slim\nCMD ["sleep", "infinity"]\n' }] });
  await assert.rejects(hub.op('agent_browser_start', { id: plain }), /The container of the agent has no Xvnc, matchbox-window-manager, google-chrome-stable\. The lines about the browser/);
  const { id: other } = await hub.op('agent_create', { name: 'Other', files: exampleFiles('agent') });
  await assert.rejects(hub.op('agent_browser_start', { id: other }), /has no bun, Xvnc/);
  await waitFor('nothing to be left', () => !windows().length);
});
