// A-21 The minimal interface of an agent in a real browser: its list of chats with Claude Code, how
// the agent changes it and how it is repaired, and that it is kept apart from the hub. A stand-in
// answers in place of the model.
import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { promisify } from 'node:util';
import { chromium, type Browser, type Page } from 'playwright';
import { startHub, keepPackages, setupNotes, buildInterface, docker, dockerHostAddress, exampleFiles, port, sleep, waitFor, ROOT, PASSWORD } from './helpers.ts';
import { startModel } from './doubles.ts';

buildInterface();

const hub = await startHub('a21');
const model = await startModel(dockerHostAddress(), port());
let browser: Browser;
let page: Page;
const problems: string[] = [];
before(async () => {
  await hub.signIn();
  await setupNotes(hub, { endpoint: 'office', idle_s: 300 });
  browser = await chromium.launch();
  page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  page.setDefaultTimeout(10_000);
  page.on('pageerror', (e) => problems.push(`page error: ${e.message}`));
  // 502 is what a page is told while the interface is restarted.
  page.on('console', (m) => { if (m.type() === 'error' && !/401|502/.test(m.text())) problems.push(`console: ${m.text()}`); });
  await page.goto(hub.url);
  await page.fill('input[name=password]', PASSWORD);
  await button('Sign in').click();
  await page.getByRole('heading', { name: 'Endpoints', exact: true, level: 1 }).waitFor();
});
after(async () => {
  await browser?.close();
  model.close();
  await hub.cleanup();
});

const button = (name: string) => page.getByRole('button', { name, exact: true });
const frame = () => page.frameLocator('iframe');
const link = (name: string) => page.getByRole('link', { name, exact: true });
// The two sides of the interface (AD-4).
const agents = () => page.locator('aside').getByRole('link', { name: 'Agents' }).first().click();
const manage = () => page.locator('aside').getByRole('link', { name: 'Manage' }).click();

test('A-21: the admin works with an agent through its list of chats', async (t) => {
  const step = (name: string, fn: () => Promise<void>) => t.test(name, async () => {
    try { await fn(); } catch (e) {
      await page.screenshot({ path: path.join(ROOT, '.test-data', `a21-${name.replace(/\W+/g, '-')}.png`) }).catch(() => {});
      throw e;
    }
  });
  const consoleShows = (text: string | RegExp, timeout?: number) => frame().locator('.xterm-rows').getByText(text).first().waitFor({ timeout });
  const say = async (text: string) => { await page.keyboard.type(text); await page.keyboard.press('Enter'); };
  const chats = () => frame().getByRole('listitem').allInnerTexts();
  const chat = (title: string) => frame().getByRole('listitem').filter({ hasText: title });
  // The menu that an agent has in the list.
  const choose = async (what: string) => {
    await page.locator('aside').getByRole('link', { name: 'Assistant' }).hover();
    await button('More about Assistant').click();
    await page.getByRole('menuitem', { name: what }).click();
  };
  const settings = () => choose('Settings');
  const unread = async () => (await hub.op('agent_list'))[0].unread;
  let id = 0;
  const folder = (...names: string[]) => path.join(hub.dataDir, 'agents', String(id), 'files', ...names);
  const state = async (what: string) => (await hub.op('agent_get', { id })).state === what;

  await step('creates an agent, which needs nothing but a name; its first chat is open', async () => {
    await agents();
    await page.getByText('No agents yet').waitFor();
    assert.equal(await button('New agent').count(), 0);
    await manage();
    await page.locator('aside nav').getByRole('link', { name: 'Agents' }).click();
    await button('New agent').first().click();
    await page.fill('input[name=agent-name]', 'Assistant');
    await page.getByLabel('Minimal').check();
    await button('Create agent').click();
    // It is created where it is managed, so its settings are what opens.
    await button('Save agent').waitFor();
    await link('Open').click();
    // The first time the image is built.
    await consoleShows('bypass permissions on', 240_000);
    await page.locator('aside').getByRole('img', { name: 'Running' }).waitFor();
    id = Number(new URL(page.url()).pathname.split('/')[2]);
    // The next run finds the layers of the image and the packages of the interface, and needs
    // neither the time nor the internet.
    const [kept, before] = ['grimbox-test-cache:agent', docker('images', '-q', 'grimbox-test-cache:agent')];
    docker('tag', docker('inspect', '-f', '{{.Config.Image}}', `${hub.prefix}agent-${id}`), kept);
    // One that something still uses stays.
    if (before && before !== docker('images', '-q', kept)) try { docker('rmi', before); } catch {}
    keepPackages(folder(), 'minimal');
  });

  await step('gives it what it needs to know in its settings', async () => {
    await settings();
    // The stand-in in place of the model.
    const env = { ANTHROPIC_BASE_URL: model.url, ANTHROPIC_AUTH_TOKEN: 'any', CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1' };
    for (const [i, [name, value]] of Object.entries(env).entries()) {
      await button('Add variable').click();
      await page.fill(`input[name=env-name-${i}]`, name);
      await page.fill(`input[name=env-value-${i}]`, value);
    }
    assert.deepEqual(await page.getByTestId('files-editor').locator('button.font-mono').allInnerTexts(), ['Dockerfile']);
    // HA-15: an endpoint with a few tools; there is no key to enter.
    await page.getByTestId('agent-endpoint').getByText('office').click();
    await button('Save agent').click();
    await link('Open').click();
    await consoleShows('bypass permissions on');
  });

  await step('a new chat in which nothing has been said is not made again', async () => {
    await page.reload();
    await consoleShows('bypass permissions on');
    await frame().getByRole('button', { name: 'New chat', exact: true }).first().click();
    await consoleShows('bypass permissions on');
    assert.deepEqual(await chats(), ['New chat']);
  });

  await step('Claude Code works in the folder of the agent, without asking for permissions', async () => {
    await say('hello there');
    await consoleShows('You said: hello there');
    await chat('hello there').waitFor();
    await say('run: echo kept > note.txt; pwd; id -un');
    await consoleShows('The command has finished.');
    await consoleShows('/workspace');
    assert.equal(fs.readFileSync(folder('note.txt'), 'utf8'), 'kept\n');
  });

  await step('Claude Code has the tools of the endpoint', async () => {
    await say('tool: mcp__office__notes_add_note {"text": "from a chat"}');
    await consoleShows('The tool said: Saved note 1.');
    const [entry] = await hub.op('journal_read');
    assert.deepEqual([entry.endpoint, entry.key_label, entry.arguments], ['office', 'Agent: Assistant', { text: 'from a chat' }]);
  });

  await step('Claude Code finds the sign-in to Claude that another agent has made', async () => {
    const kept = path.join(hub.dataDir, 'agents/sign-in/.credentials.json');
    const inAnHour = Date.now() + 3_600_000;
    fs.writeFileSync(kept, JSON.stringify({ claudeAiOauth: { accessToken: 'made-up', refreshToken: 'made-up', expiresAt: inAnHour, refreshTokenExpiresAt: inAnHour, scopes: ['user:inference', 'user:profile'], subscriptionType: 'max' } }), { mode: 0o666 });
    // Without the token of the stand-in, and without telling anybody outside about the made-up one.
    const status = JSON.parse(docker('exec', '-e', 'ANTHROPIC_AUTH_TOKEN=', '-e', 'HTTPS_PROXY=http://127.0.0.1:9', `${hub.prefix}agent-${id}`, 'claude', 'auth', 'status'));
    assert.deepEqual([status.loggedIn, status.authMethod, status.subscriptionType], [true, 'claude.ai', 'max']);
    fs.rmSync(kept);
  });

  await step('chats stand in the list by their titles, with what goes on in them', async () => {
    await chat('About hello there').waitFor();
    await frame().getByRole('button', { name: 'New chat', exact: true }).first().click();
    await waitFor('the second chat', async () => (await chats())[0] === 'New chat');
    await consoleShows('bypass permissions on');
    await say('slowly 3 and with care');
    await frame().getByTitle('Working', { exact: true }).waitFor();
    // The first chat is opened while the second goes on.
    await chat('About hello there').click();
    await consoleShows('You said: hello there');
    await chat('About slowly 3 and with care').waitFor();
    assert.deepEqual(await chats(), ['About slowly 3 and with care', 'About hello there']);
    await frame().getByTitle('Working', { exact: true }).waitFor({ state: 'detached' });
    // Its answer came while nobody looked, which the hub knows as well.
    await frame().getByTitle('There is something new').waitFor();
    assert.equal(await unread(), 1);
    await chat('About slowly 3 and with care').click();
    await consoleShows('You said: slowly 3 and with care');
    await frame().getByTitle('There is something new').waitFor({ state: 'detached' });
    assert.equal(await unread(), 0);
  });

  await step('a chat open on two screens has the size of the one used last', async () => {
    const lines = (on: Page) => on.frameLocator('iframe').locator('.xterm-rows > div').count();
    const own = await lines(page);
    const small = await browser.newPage({ viewport: { width: 1000, height: 500 }, storageState: await page.context().storageState() });
    await small.goto(page.url());
    await waitFor('the size of the small screen', async () => { const n = await lines(page); return n > 0 && n < own && n === await lines(small); });
    await frame().locator('#console').click();
    await waitFor('the size of the large screen', async () => await lines(page) === own && await lines(small) === own);
    // A new chat that is open on one of them is not the new chat of the other.
    const fresh = (on: Page) => on.frameLocator('iframe').getByRole('button', { name: 'New chat', exact: true }).first().click();
    await fresh(page);
    await waitFor('a new chat', async () => (await chats()).filter((c) => c === 'New chat').length === 1);
    await fresh(small);
    await waitFor('another new chat', async () => (await chats()).filter((c) => c === 'New chat').length === 2);
    await small.close();
    await chat('About slowly 3 and with care').click();
    await consoleShows('You said: slowly 3 and with care');
  });

  await step('every key goes to Claude Code', async () => {
    await page.keyboard.type('the keys do harm');
    for (const key of ['Control+\\', 'Control+z']) await page.keyboard.press(key);
    await say('the keys do no harm');
    await consoleShows(/You said: .*the keys do no harm/);
  });

  await step('nobody but the hub reaches the interface', async () => {
    const inside = docker('inspect', '-f', '{{.NetworkSettings.Networks.bridge.IPAddress}}', `${hub.prefix}agent-${id}`);
    assert.equal((await fetch(`http://${inside}:8080/`)).status, 403);
    assert.equal((await fetch(`http://${inside}:8080/chats`, { headers: { 'X-Grimbox-Secret': 'made up' } })).status, 403);
    // The agent itself does, but not a page from elsewhere in a browser of the agent.
    const asks = (...more: string[]) => docker('exec', `${hub.prefix}agent-${id}`, 'curl', '-s', '-o', '/dev/null', '-w', '%{http_code}', ...more, 'http://localhost:8080/');
    assert.deepEqual([asks(), asks('-H', 'Origin: http://localhost:8080'), asks('-H', 'Origin: https://example.com'), asks('-H', 'Origin: null')], ['200', '200', '403', '403']);
  });

  // A site that signs its visitor in until the browser is closed: the cookie has no end of its own.
  const site = http.createServer(({ url, headers }, res) => {
    const isIn = url === '/in' || headers.cookie === 'who=clerk';
    res.writeHead(200, { 'Content-Type': 'text/html', ...(isIn && { 'Set-Cookie': 'who=clerk' }) });
    res.end(`<title>${isIn ? 'Welcome back' : 'Please sign in'}</title>`);
  });
  const sitePort = port();
  // Not waited for in silence: the site has to answer meanwhile.
  const inBrowser = async (...args: string[]) => (await promisify(execFile)('docker', ['exec', `${hub.prefix}agent-${id}`, 'agent-browser', ...args])).stdout.trim();

  await step('Claude Code uses a browser with a window', async () => {
    await new Promise<void>((resolve) => site.listen(sitePort, dockerHostAddress(), resolve));
    await say(`run: agent-browser open http://${dockerHostAddress()}:${sitePort}/in`);
    await waitFor('the page to be open', async () => (await inBrowser('get', 'title')) === 'Welcome back');
    assert.doesNotMatch(await inBrowser('eval', 'navigator.userAgent'), /Headless/);
    // Its sandbox keeps what breaks out of a page from the files of the agent.
    assert.doesNotMatch(docker('exec', `${hub.prefix}agent-${id}`, 'ps', '-eo', 'args'), /--no-sandbox/);
  });

  const notice = () => frame().getByRole('status');
  const asleep = () => notice().filter({ hasText: 'The agent is asleep. Press any key to wake it up.' });
  const wake = async () => {
    await page.keyboard.press('a');
    await notice().waitFor({ state: 'hidden' });
    await consoleShows('You said: slowly 3 and with care');
  };
  // A changed agent starts again.
  const change = async (what: Record<string, unknown>) => {
    await hub.op('agent_update', { id, ...what });
    await asleep().waitFor();
    await waitFor('the agent to run', () => state('running'));
    await wake();
  };

  await step('the agent sleeps, and a key wakes it with its chats', async () => {
    await change({ idle_s: 3 });
    // An open page on which nothing happens does not keep it awake.
    await asleep().waitFor({ timeout: 40_000 });
    await waitFor('the container to be gone', () => state('asleep'));
    await wake();
    await say('and on it goes');
    await consoleShows('You said: and on it goes');
    assert.deepEqual(await chats(), ['About slowly 3 and with care', 'About hello there']);
  });

  await step('what was signed in to in its browser still is', async () => {
    await change({ idle_s: 300 });
    const isSignedIn = async () => {
      await inBrowser('open', `http://${dockerHostAddress()}:${sitePort}/`);
      assert.equal(await inBrowser('get', 'title'), 'Welcome back');
      await inBrowser('close');
    };
    await isSignedIn();
    // A browser that was killed has left its lock, which names the container it ran in.
    docker('exec', `${hub.prefix}agent-${id}`, 'sh', '-c', 'ln -sfn elsewhere-30 "$AGENT_BROWSER_PROFILE/SingletonLock"');
    await isSignedIn();
    site.close();
  });

  // What the agent is told by a command that puts its changed interface in place.
  const restarts = async (changed: string) => {
    fs.rmSync(folder('told'), { force: true });
    await say(`run: cd /workspace/interface; ${changed}; bun restart.ts > ../telling 2>&1; mv ../telling ../told`);
    await waitFor('the agent to be told', () => fs.existsSync(folder('told')));
    await frame().getByTitle('Working', { exact: true }).waitFor({ state: 'detached' });
    return fs.readFileSync(folder('told'), 'utf8');
  };

  await step('the agent changes its interface in the middle of a chat, which goes on', async () => {
    // The numbers of the processes in which the chats run.
    const consoles = () => docker('exec', `${hub.prefix}agent-${id}`, 'sh', '-c', 'cat /tmp/consoles-8080/*.pid | xargs ps -o pid= -p');
    const before = consoles();
    const said = await restarts("sed -i 's/>New chat</>Start a chat</' index.html");
    assert.equal(said, 'The interface is restarted.\n');
    // The page that is open has loaded the new one by itself.
    await frame().getByRole('button', { name: 'Start a chat', exact: true }).waitFor();
    await consoleShows('The command has finished.');
    assert.equal(consoles(), before, 'Claude Code was not started again');
    await say('still here');
    await consoleShows('You said: still here');
  });

  await step('an interface that does not work is not put in place', async () => {
    assert.match(await restarts("echo 'const (' >> server.ts"), /server\.ts:\d+[^]*does not work\. The one that is running was left alone/);
    assert.match(await restarts("git checkout -q server.ts; sed -i 's/^connect();/connect(;/' index.html"), /Unexpected ;[^]*was left alone/);
    // What goes wrong in the browser only is told after the restart.
    const thrown = "sed -i 's/^connect(;/connect(); setTimeout(() => { throw new Error(\"only here\"); });/' index.html";
    assert.match(await restarts(thrown), /this went wrong since:[^]*In the page: Error: only here/);
    assert.match(problems.splice(0).join(), /^page error: only here$/);
    await say('and still here');
    await consoleShows('You said: and still here');
    // A link to somewhere else is no part of the page, nor is what a script would write into it.
    const more = '<a href="mailto:someone@example.com"></a><a href="https://nowhere.invalid/"></a><script type="application/json">{"a": 1}</script>';
    fs.writeFileSync(folder('more.html'), `${more}<script>const picture = (name) => \`<img src="\${name}">\`;</script>`);
    assert.equal(await restarts("git checkout -q index.html; sed -i '/<main>/r ../more.html' index.html"), 'The interface is restarted.\n');
    await say('and here');
    await consoleShows('You said: and here');
  });

  await step('an agent whose interface does not start is repaired in the terminal of its settings', async () => {
    fs.appendFileSync(folder('interface', 'server.ts'), 'const (');
    await choose('Restart');
    await frame().getByRole('heading', { name: 'The agent could not be started' }).waitFor({ timeout: 30_000 });
    await settings();
    await page.getByTestId('agent-error').getByText('server.ts').first().waitFor();
    await button('Open the terminal').click();
    const terminal = page.getByTestId('terminal').locator('.xterm-rows');
    await terminal.getByText('bypass permissions on').waitFor({ timeout: 30_000 });
    await say('run: git checkout -q interface; cd interface; bun restart.ts > ../told');
    await terminal.getByText('The command has finished.').waitFor({ timeout: 30_000 });
    assert.equal(fs.readFileSync(folder('told'), 'utf8'), 'The interface works. The hub starts it when this terminal is closed.\n');
    // The terminal stays while the hub cannot be reached for a moment.
    await page.route('**/api/agent_terminal_read', (route) => route.abort(), { times: 1 });
    await page.keyboard.type('x');
    await page.getByTestId('note').filter({ hasText: 'Trying again' }).waitFor({ timeout: 30_000 });
    await page.keyboard.press('Backspace');
    await page.getByTestId('note').filter({ hasText: 'waits until you close this' }).waitFor({ timeout: 30_000 });
    problems.splice(0);
    // Around Claude Code there is a shell.
    await page.keyboard.press('Control+z');
    await terminal.getByText(/agent@\w+:\/workspace\$/).waitFor();
    await say('fg');
    await terminal.getByText('bypass permissions on').waitFor();
    await say('/exit');
    await terminal.getByText(/agent@\w+:\/workspace\$ ?$/).waitFor();
    // The terminal has the size of the page, also when that changes.
    const size = page.viewportSize()!;
    await page.setViewportSize({ width: 1000, height: 560 });
    const { rows, below } = await waitFor('the terminal to fit', () => terminal.evaluate((it) => {
      const [box, last] = [it.closest('[data-testid=terminal]')!, it.lastElementChild!].map((e) => e.getBoundingClientRect());
      const below = box.bottom - last.bottom;
      return below > 0 && below < 40 && { rows: it.childElementCount, below };
    }));
    await sleep(500);
    await say('stty size > size.txt');
    await waitFor('the size', () => fs.existsSync(folder('size.txt')) && fs.readFileSync(folder('size.txt'), 'utf8'));
    assert.equal(fs.readFileSync(folder('size.txt'), 'utf8').split(' ')[0], String(rows), `the last line is ${below} pixels above the edge`);
    await page.setViewportSize(size);
    await say('echo $((6*7)) > shell.txt; exit');
    await page.getByTestId('over').getByText('The terminal has ended.').waitFor();
    assert.equal(fs.readFileSync(folder('shell.txt'), 'utf8'), '42\n');
    await button('Close').click();
    await link('Open').click();
    // The interface is as it was first, with the chats and the one held in the terminal.
    await frame().getByRole('button', { name: 'New chat', exact: true }).waitFor({ timeout: 30_000 });
    await chat('About slowly 3 and with care').waitFor();
    assert.equal((await chats()).length, 3);
  });

  assert.deepEqual(problems, [], 'the pages raised no errors');

  await step('a task is done in a chat of its own when it is time', async () => {
    const at = new Date(Date.now() + 3000).toISOString().slice(0, 19).replace('T', ' ');
    fs.writeFileSync(folder('tasks', 'letters.md'), `---\nname: Letters\nwhen: ${at}\nzone: UTC\n---\ncount the letters\n`);
    const done = frame().getByRole('listitem').filter({ hasText: 'About Scheduled task' });
    await done.waitFor({ timeout: 40_000 });
    await waitFor('it to be done', async () => (await unread()) > 0, 30_000);
    await done.click();
    await consoleShows('count the letters');
    assert.ok(!fs.existsSync(folder('tasks', 'letters.md')));
  });

  await step('removes the agent', async () => {
    await settings();
    await button('More').click();
    await page.getByRole('menuitem', { name: 'Remove agent' }).click();
    await page.getByRole('alertdialog').getByRole('button', { name: 'Remove' }).click();
    await page.getByText('No agents yet').waitFor();
    assert.ok(!fs.existsSync(path.join(hub.dataDir, 'agents', String(id))));
    assert.equal(docker('images', '-q', `${hub.prefix}agent-${id}`), '');
  });
});

test('A-21: an interface cannot reach the pages of the hub around it', async () => {
  const { id } = await hub.op('agent_create', { name: 'Stranger', files: exampleFiles('agent') });
  await agents();
  const reached = async () => JSON.parse(await frame().locator('#reached:not(:empty)').innerText({ timeout: 30_000 }));
  const kept = { 'the page around it': 'refused', cookies: 'refused', storage: 'refused', 'the API of the hub': 'refused', 'its own container': 'kept' };
  assert.deepEqual(await reached(), kept);

  // Nor when it is opened on its own, outside the frame.
  const { value } = await hub.op('secret_show', { kind: 'agent_address', id });
  await page.goto(value);
  assert.deepEqual(JSON.parse(await page.locator('#reached:not(:empty)').innerText()), { ...kept, 'the page around it': 'An interface' });
});

test('HA-18: with a domain for agents an interface has a name of its own, and what belongs to it', async () => {
  const named = await startHub('a21-named', { env: { GRIMBOX_AGENT_DOMAIN: 'localhost' } });
  const context = await browser.newContext();
  try {
    await named.signIn();
    const { id } = await named.op('agent_create', { name: 'Stranger', files: exampleFiles('agent') });
    const { value } = await named.op('secret_show', { kind: 'agent_address', id });
    assert.match(value, new RegExp(`^http://${id}\\.localhost:${named.port}/agent/${id}-[\\w-]{43}/$`));

    const own = await context.newPage();
    own.setDefaultTimeout(30_000);
    await own.goto(named.url);
    await own.fill('input[name=password]', PASSWORD);
    await own.getByRole('button', { name: 'Sign in', exact: true }).click();
    await own.locator('aside').waitFor();
    // The page of an agent has its address with it.
    let asked = 0;
    own.on('request', (r) => { if (r.url().startsWith(value)) asked ||= 1; if (r.url().endsWith('/api/secret_show')) asked ||= 2; });
    await own.goto(`${named.url}/agents/${id}`);
    const text = await own.frameLocator('iframe').locator('#reached:not(:empty)').innerText();
    assert.deepEqual(JSON.parse(text), { 'the page around it': 'refused', cookies: '', storage: 0, 'the API of the hub': 404, 'its own container': 'kept' });
    assert.equal(asked, 1, 'the interface was asked for before its address');

    // To the browser both are one site, so the hub itself refuses what comes from there.
    const refused = await own.frames()[1].evaluate(async (hub) => {
      const tries = [['text/plain', 'no-cors'], ['application/json', 'cors']].map(([type, mode]) =>
        fetch(`${hub}/api/agent_list`, { method: 'POST', mode: mode as RequestMode, credentials: 'include', headers: { 'Content-Type': type }, body: '{}' }).then((r) => r.type, () => 'refused'));
      const frame = Object.assign(document.createElement('iframe'), { src: `${hub}/approvals` });
      const shown = new Promise((resolve) => { frame.onload = () => resolve('loaded'); });
      document.body.append(frame);
      await shown;
      return [...await Promise.all(tries), frame.contentDocument === null];
    }, named.url);
    assert.deepEqual(refused, ['opaque', 'refused', true]);
    assert.equal(await own.frames().at(-1)!.locator('aside').count(), 0, 'the hub is not shown in a frame');
    // It cannot sign the admin out either by adding a cookie of the same name.
    await own.frames()[1].evaluate(() => { document.cookie = 'grimbox_session=made-up; domain=localhost; path=/api'; });
    const status = await fetch(`${named.url}/api/agent_list`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'Sec-Fetch-Site': 'same-site' }, body: '{}' });
    assert.equal(status.status, 403);

    // At the name of an agent there is only this agent, and at that of the hub it is kept apart as ever.
    const at = (host: string, path: string) => new Promise<{ status: number; policy: string }>((resolve, reject) => {
      http.get({ host: '127.0.0.1', port: named.port, path, headers: { Host: `${host}:${named.port}`, Accept: 'text/html' } }, (r) => { r.resume(); resolve({ status: r.statusCode!, policy: String(r.headers['content-security-policy']) }); }).on('error', reject);
    });
    const { pathname } = new URL(value);
    const allowed = await at(`${id}.localhost`, pathname);
    assert.equal(allowed.status, 200);
    assert.match(allowed.policy, /^sandbox .* allow-same-origin/);
    assert.doesNotMatch((await at('localhost', pathname)).policy, /allow-same-origin/);
    for (const [host, where] of [[`${id}.localhost`, '/'], [`${id}.localhost`, '/api/session'], [`${id + 1}.localhost`, pathname], ['x.localhost', '/']]) assert.equal((await at(host, where)).status, 404, `${host}${where}`);
    // A proxy obtains certificates for the agents that there are.
    for (const [name, status] of [[`${id}.localhost`, 200], [`${id + 1}.localhost`, 404], ['localhost', 404]] as const) assert.equal((await at('localhost', `/agent-name?domain=${name}`)).status, status, name);
  } finally {
    await context.close();
    await named.cleanup();
  }
});

test('A-21: the admin goes from one agent to another, and to what is managed and back', async () => {
  const [stranger] = await hub.op('agent_list');
  const { id } = await hub.op('agent_create', { name: 'Neighbour', files: exampleFiles('agent') });
  const shown = (name: string) => page.locator(`iframe[title=${name}]`).waitFor();
  const at = () => new URL(page.url()).pathname;
  // The hub opens with the agent that was open last.
  await page.goto(hub.url);
  await shown('Stranger');
  await page.locator('aside').getByRole('link', { name: 'Neighbour' }).click();
  await shown('Neighbour');
  assert.equal(at(), `/agents/${id}`);
  await page.goto(hub.url);
  await shown('Neighbour');
  // The list tells what is new in the others. Under the pointer the menu takes the place of the number.
  await fetch(`${(await hub.op('secret_show', { kind: 'agent_address', id: stranger.id })).value}unread/2`);
  const row = page.locator('aside').getByRole('link', { name: 'Stranger 2 unread chats' });
  const number = page.getByTestId('unread');
  await number.getByText('2', { exact: true }).waitFor();
  assert.equal(await button('More about Stranger').evaluate((e) => getComputedStyle(e).opacity), '0');
  await row.hover();
  await number.waitFor({ state: 'hidden' });
  await button('More about Stranger').click();
  await page.getByRole('menuitem', { name: 'Settings' }).click();
  await button('Save agent').waitFor();
  await agents();
  await shown('Neighbour');
  // Among what is managed an agent opens with its settings. Each side opens where it was left.
  await manage();
  await button('Save agent').waitFor();
  await page.locator('aside nav').getByRole('link', { name: 'Agents' }).click();
  await link('Stranger').click();
  await button('Save agent').waitFor();
  assert.equal(at(), `/manage/agents/${stranger.id}`);
  await agents();
  await shown('Neighbour');
  await manage();
  await button('Save agent').waitFor();
  assert.equal(at(), `/manage/agents/${stranger.id}`);
  await link('Open').click();
  await shown('Stranger');
  // What all of them have planned stands in one list, the next first, also of one that sleeps.
  const [today, later] = [new Date(Date.now() + 60_000), new Date(Date.now() + 40 * 86_400_000)].map((at) => at.toISOString());
  const plan = async (agent: number, schedule: object[]) => fetch(`${(await hub.op('secret_show', { kind: 'agent_address', id: agent })).value}schedule/${encodeURIComponent(JSON.stringify(schedule))}`);
  await plan(stranger.id, [{ name: 'Yearly report', when: 'Once', next: later }, { name: 'Invoices', when: 'At 08:00' }]);
  await plan(id, [{ name: 'Call the bank', when: 'Once', next: today }]);
  await page.locator('aside').getByRole('link', { name: 'Schedule' }).click();
  await page.locator('main tr').nth(2).waitFor();
  assert.deepEqual((await page.locator('main tr').allInnerTexts()).map((text) => text.replace(/\s+/g, ' ').replace(/^\d\d:\d\d /, '').trim()), ['Call the bank Once Neighbour', 'Yearly report Once Stranger', 'Invoices At 08:00 Stranger']);
  await page.getByRole('heading', { name: 'Paused' }).waitFor();
  await page.getByText('Call the bank').click();
  await shown('Neighbour');
  // A trigger is made in the settings of an agent and tried there.
  await page.goto(`${hub.url}/manage/agents/${id}`);
  await button('Add trigger').click();
  await button('Save and try').click();
  await page.getByTestId('trigger-answer').getByText('"decision": "approve"').waitFor();
  await button('Close').last().click();
  await page.getByTestId('triggers').getByText('Last called').waitFor();
  assert.equal((await hub.op('agent_get', { id })).triggers[0].name, 'Approval check');
  // An agent that is gone is not opened.
  await hub.op('agent_remove', { id: stranger.id });
  await page.goto(hub.url);
  await shown('Neighbour');
});
