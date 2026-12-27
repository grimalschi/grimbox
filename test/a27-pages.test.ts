// A-27 Pages: a small site that a program in the box serves, in a real browser.
import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import { startHub, buildInterface, inBox, makeBox, publish, waitFor, PASSWORD, ROOT } from './helpers.ts';

buildInterface();

const hub = await startHub('a27');
let browser: Browser;
let page: Page;
let box = 0;
let other = 0;
after(async () => {
  await browser?.close();
  await hub.cleanup();
});

// Two cases, one of which a click settles. A WebSocket, written by hand, says what goes on.
const SERVER = `import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
const FILE = '/workspace/cases.json';
const cases = () => JSON.parse(fs.readFileSync(FILE, 'utf8'));
const server = http.createServer(async (req, res) => {
  if (req.method === 'POST') { const all = cases(); all[new URL(req.url, 'http://x').searchParams.get('n')].state = 'settled'; fs.writeFileSync(FILE, JSON.stringify(all)); return res.end('ok'); }
  if (req.url === '/style.css') { res.setHeader('content-type', 'text/css'); return res.end('h1 { color: rgb(1, 2, 3); }'); }
  res.setHeader('content-type', 'text/html');
  res.setHeader('set-cookie', 'own=1');
  res.end(\`<!doctype html><link rel="stylesheet" href="style.css"><h1>Refunds</h1><p id="live"></p><ul>\${cases().map((c, n) => \`<li>\${c.name}: \${c.state} <button onclick="settle(\${n})">Settle</button></li>\`).join('')}</ul>
<script>
const settle = async (n) => { await fetch('?n=' + n, { method: 'POST' }); location.reload(); };
const socket = new WebSocket(location.href.replace('http', 'ws') + 'live');
socket.onmessage = ({ data }) => { document.getElementById('live').textContent = data; };
const tried = async (what) => { try { return await what(); } catch (e) { return 'kept out'; } };
window.probe = async () => [await tried(() => parent.location.href), await tried(() => document.cookie || 'no cookie'), await tried(() => localStorage.length), await tried(() => fetch('/api/session').then((r) => r.text()))];
</script>\`);
});
server.on('upgrade', (req, socket) => {
  const accept = crypto.createHash('sha1').update(req.headers['sec-websocket-key'] + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
  socket.write('HTTP/1.1 101 Switching Protocols\\r\\nUpgrade: websocket\\r\\nConnection: Upgrade\\r\\nSec-WebSocket-Accept: ' + accept + '\\r\\n\\r\\n');
  const text = Buffer.from('live from ' + process.pid);
  socket.write(Buffer.concat([Buffer.from([0x81, text.length]), text]));
  socket.on('error', () => {});
});
// Where Node would listen by itself for this name, which can be either address of the container.
server.listen(Number(process.env.PORT), 'localhost', () => console.log('ready with ' + cases().length));
`;
const OFFER = { pages: { refunds: { title: 'Refunds of the month', run: 'node programs/refunds.mjs', first: true } } };
const state = async () => (await hub.op('box_get', { id: box })).state;
const its = () => page.frameLocator('main iframe');
const cases = () => fs.readFileSync(path.join(hub.dataDir, 'boxes', String(box), 'files/cases.json'), 'utf8');

before(async () => {
  await hub.signIn();
  box = await makeBox(hub, 'Shop', { env: [{ name: 'ANTHROPIC_API_KEY', value: 'any' }], files: { 'programs/refunds.mjs': SERVER, 'cases.json': JSON.stringify([{ name: 'Ann', state: 'open' }, { name: 'Bob', state: 'open' }]) } });
  other = await makeBox(hub, 'Other');
  browser = await chromium.launch();
  page = await browser.newPage({ viewport: { width: 1600, height: 900 } });
  page.setDefaultTimeout(15_000);
});

test('A-27: a page of a box', async (t) => {
  const step = (name: string, fn: () => Promise<void>) => t.test(name, async () => {
    try { await fn(); } catch (e) {
      await page.screenshot({ path: path.join(ROOT, '.test-data', `a27-${name.replace(/\W+/g, '-')}.png`) }).catch(() => {});
      throw e;
    }
  });
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  const heading = (name: string) => its().getByRole('heading', { name }).waitFor();
  const shown = () => page.frames().find((frame) => frame.url().includes('/page/'))!;

  await step('publishing tries the page, and says what is wrong with it', async () => {
    const said = await publish(hub, box, { pages: { ...OFFER.pages, broken: { title: 'Broken', run: 'node programs/none.mjs' } } });
    assert.match(said, /^pages\.refunds, “Refunds of the month”: it works\.$/m);
    assert.match(said, /^pages\.broken, “Broken”: it does NOT work\.\n[^]*Cannot find module/m);
    const { pages } = await hub.op('box_get', { id: box });
    assert.deepEqual(pages.map((p: any) => [p.name, p.first, !!p.error]), [['refunds', true, false], ['broken', false, true]]);
    assert.match(await publish(hub, box, OFFER), /^pages\.broken: off now\.$/m);
  });

  await step('the box opens with it, and it shows and changes what is in the box', async () => {
    await page.goto(`${hub.url}/boxes/${box}`);
    await page.getByLabel('Password').fill(PASSWORD);
    await button('Sign in').click();
    await heading('Refunds');
    await page.waitForURL(`${hub.url}/boxes/${box}/pages/refunds`);
    assert.equal(await its().locator('h1').evaluate((h) => getComputedStyle(h).color), 'rgb(1, 2, 3)', 'what it loads from its program is there');
    await its().getByText(/^live from \d+$/).waitFor();
    await its().getByRole('listitem').filter({ hasText: 'Ann' }).getByRole('button', { name: 'Settle' }).click();
    await its().getByText('Ann: settled').waitFor();
    assert.match(cases(), /"Ann","state":"settled"/);
    // It has the place of the chat.
    assert.equal(await page.getByLabel('Message', { exact: true }).isVisible(), false);
    assert.deepEqual([(await page.locator('main iframe').boundingBox())!.y, (await page.locator('main iframe').boundingBox())!.height], [0, 900]);
    // The panel is put away and brought back over it.
    assert.equal(await button('Show the chats').isVisible(), false);
    await button('Hide the chats').click();
    await button('Show the chats').click();
    await button('Hide the chats').waitFor();
  });

  await step('it is a stranger to the hub, and nobody else gets to it', async () => {
    // A box without a list reaches everything, so here only what is the hub's is kept from it.
    const kept = await shown().evaluate(() => (window as any).probe());
    assert.deepEqual(kept, ['kept out', 'kept out', 'kept out', 'kept out']);
    const answer = await fetch(shown().url());
    assert.match(answer.headers.get('content-security-policy')!, /^sandbox allow-scripts[^,]*, default-src [^,]*'unsafe-inline'/);
    assert.equal(answer.headers.get('set-cookie'), null);
    assert.equal((await fetch(shown().url().replace(/.\/$/, 'x/'))).status, 503, 'at an address that is a little different there is nothing');
    // It listens for its own container only, where another box finds nothing.
    const { out } = await inBox(hub, other, ['node', '-e', `const net = require('net'); let left = 100; for (let p = 8100; p < 8200; p++) { const s = net.connect({ host: process.argv[1], port: p, timeout: 3000 }); const over = (what) => { if (what) console.log('reached'); s.destroy(); if (!--left) console.log('done'); }; s.once('connect', () => over(true)).once('error', () => over()).once('timeout', () => over()); }`,
      (await inBox(hub, box, ['hostname', '-i'])).out.split(' ')[0]]);
    assert.equal(out, 'done');
  });

  await step('whoever comes back finds the page, until they turn to a chat', async () => {
    await page.getByRole('link', { name: 'Settings', exact: true }).last().click();
    await page.getByRole('heading', { name: 'Settings' }).first().waitFor();
    await page.getByRole('link', { name: 'Other' }).click();
    await page.getByText('What shall we do?').waitFor();
    await page.getByRole('link', { name: 'Shop' }).click();
    await heading('Refunds');
    await page.reload();
    await heading('Refunds');
    await page.getByRole('link', { name: 'New chat' }).click();
    await page.getByText('What shall we do?').waitFor();
    assert.equal(await page.locator('main iframe').count(), 0);
    await page.getByRole('link', { name: 'Other' }).click();
    await page.waitForURL(`${hub.url}/boxes/${other}/**`);
    await page.getByRole('link', { name: 'Shop' }).click();
    await page.waitForURL(`${hub.url}/boxes/${box}/chats/new`);
  });

  await step('it sleeps with its box when nobody uses it, and a click wakes both', async () => {
    await hub.op('box_update', { id: box, idle_s: 2 });
    await page.getByRole('link', { name: 'Refunds of the month' }).click();
    await heading('Refunds');
    const left = shown().url();
    // Another tab is in front of it, in which it goes on asking.
    await page.evaluate(() => { Object.defineProperty(document, 'hidden', { value: true }); document.dispatchEvent(new Event('visibilitychange')); });
    const asking = setInterval(() => void fetch(left).catch(() => {}), 300);
    await page.getByText('The box sleeps.').waitFor({ timeout: 40_000 });
    await waitFor('the box to sleep', async () => (await state()) === 'asleep');
    clearInterval(asking);
    assert.equal((await fetch(left)).status, 503, 'what the page asks for by itself wakes nobody');
    assert.equal(await state(), 'asleep');
    await page.getByRole('button', { name: /Wake it up/ }).click();
    await its().getByText('Ann: settled').waitFor();
    assert.equal(await state(), 'running');
    assert.notEqual(shown().url(), left);
  });

  await step('a new version is there at once for whoever looks at it, and a program that ends is told', async () => {
    await hub.op('box_update', { id: box, idle_s: 300 });
    await inBox(hub, box, ['sed', '-i', 's/>Refunds</>Money back</', '/workspace/programs/refunds.mjs']);
    await inBox(hub, box, ['hub', 'publish']);
    await heading('Money back');
    await inBox(hub, box, ['sh', '-c', 'kill $(ps -o pid,args | grep "[r]efunds.mjs" | awk "{print \\$1}")']);
    await page.getByText('The page does not work.').waitFor();
    await button('Try again').click();
    await heading('Money back');
  });

  await step('it fits a phone', async () => {
    await page.setViewportSize({ width: 390, height: 800 });
    await page.reload();
    await heading('Money back');
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await button('Show the chats').click();
    await page.getByRole('link', { name: 'Refunds of the month' }).click();
    await button('Show the boxes').click();
    await page.getByRole('link', { name: 'Other' }).waitFor();
    await page.mouse.click(380, 400);
  });

  await step('a page that is not published any more is gone', async () => {
    await publish(hub, box, {});
    await page.getByText('The page does not work.').waitFor();
    await page.setViewportSize({ width: 1600, height: 900 });
    assert.equal(await page.getByRole('region', { name: 'Pages' }).count(), 0);
  });
});
