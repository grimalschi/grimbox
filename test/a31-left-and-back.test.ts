// A-31 Left and back: in a real browser the admin goes from one agent to another and finds the first as it was
// left. A stand-in answers in place of the model.
import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import { startHub, buildInterface, dockerHostAddress, exampleFiles, port, sleep, waitFor, ROOT, PASSWORD } from './helpers.ts';
import { startModel } from './doubles.ts';

buildInterface();

const hub = await startHub('a31');
const model = await startModel(dockerHostAddress(), port());
let browser: Browser;
let page: Page;
const problems: string[] = [];
before(async () => {
  await hub.signIn();
  browser = await chromium.launch();
});
after(async () => {
  await browser?.close();
  model.close();
  await hub.cleanup();
});

const agents: Record<string, number> = {};
const listed = async (name: string) => (await hub.op('agent_list')).find((a: any) => a.name === name);
const address = async (name: string) => (await hub.op('secret_show', { kind: 'agent_address', id: agents[name] })).value;

const row = (name: string) => page.locator('aside [data-row]').filter({ hasText: name });
const go = async (name: string) => {
  await row(name).getByRole('link').click();
  await page.locator(`iframe[title=${name}]`).waitFor();
};
const elsewhere = () => page.getByRole('heading', { name: 'Schedule', level: 1 }).waitFor();
const leave = async () => {
  await page.locator('aside').getByRole('link', { name: 'Schedule' }).click();
  await elsewhere();
};
const inside = (name: string) => page.frameLocator(`iframe[title=${name}]`);
const inFrame = async <T>(name: string, fn: () => T): Promise<T> => (await (await page.locator(`iframe[title=${name}]`).elementHandle())!.contentFrame())!.evaluate(fn) as Promise<T>;
// The interfaces that are open, hidden ones too.
const open = () => page.locator('iframe').evaluateAll((all) => all.map((frame) => (frame as HTMLIFrameElement).title).sort().join(' '));
// Marks a page, which is gone from one that is loaded anew.
const mark = (name: string) => inFrame(name, () => { document.documentElement.dataset.mark = 'kept'; });
const isSame = (name: string) => inFrame(name, () => document.documentElement.dataset.mark === 'kept');
const field = () => inside('Messenger').getByLabel('Message', { exact: true });
const consoleShows = (text: string) => inside('Console').locator('.xterm-rows').getByText(text).first().waitFor();

test('A-31: an interface that was left stays open for half a minute', async (t) => {
  const step = (name: string, fn: () => Promise<void>) => t.test(name, async () => {
    try { await fn(); } catch (e) {
      await page?.screenshot({ path: path.join(ROOT, '.test-data', `a31-${name.replace(/\W+/g, '-')}.png`) }).catch(() => {});
      throw e;
    }
  });

  await step('the agents run', async () => {
    const env = Object.entries({ ANTHROPIC_BASE_URL: model.url, ANTHROPIC_AUTH_TOKEN: 'any', CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1' }).map(([name, value]) => ({ name, value }));
    for (const [name, more] of Object.entries({ Messenger: { template: 'messenger', env }, Console: { template: 'minimal', env }, Plain: { files: exampleFiles('agent') } })) {
      agents[name] = (await hub.op('agent_create', { name, idle_s: 300, stop_s: 1, ...more })).id;
    }
    await waitFor('the agents to run', async () => (await hub.op('agent_list')).every((a: any) => { assert.equal(a.error, null); return a.state === 'running'; }), 240_000);
    // Wide enough for the files to stand beside the chat.
    page = await browser.newPage({ viewport: { width: 1500, height: 800 } });
    page.setDefaultTimeout(15_000);
    page.on('pageerror', (e) => problems.push(`page error: ${e.message}`));
    await page.clock.install();
    await page.goto(`${hub.url}/schedule`);
    await page.fill('input[name=password]', PASSWORD);
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();
    await go('Console');
    await consoleShows('bypass permissions on');
    await mark('Console');
  });

  await step('what was written and what was open is still there, and one writes on at once', async () => {
    await go('Messenger');
    await inside('Messenger').getByRole('button', { name: 'Files', exact: true }).click();
    await field().click();
    await page.keyboard.type('half a thou');
    await mark('Messenger');
    await go('Console');
    assert.ok(await isSame('Console'));
    // What is typed goes to the one that is shown.
    await waitFor('the keyboard to be there', () => inFrame('Console', () => document.hasFocus() && document.activeElement !== document.body));
    await page.keyboard.type('hello from here');
    await consoleShows('hello from here');
    await page.keyboard.press('Enter');
    await consoleShows('You said: hello from here');
    await go('Messenger');
    assert.ok(await isSame('Messenger'));
    await inside('Messenger').getByRole('complementary', { name: 'Files' }).waitFor();
    await waitFor('the caret to be back', () => inFrame('Messenger', () => document.hasFocus() && document.activeElement!.matches('textarea')));
    await page.keyboard.type('ght');
    assert.equal(await field().inputValue(), 'half a thought');
  });

  await step('what comes while it is hidden is new, until one is back', async () => {
    const ways: Record<string, () => Promise<void>> = { Messenger: () => go('Console'), Console: leave };
    for (const [name, goAway] of Object.entries(ways)) {
      await go(name);
      if (name === 'Messenger') await field().fill('slowly 2 and with care');
      else await page.keyboard.type('slowly 2 and with care');
      await page.keyboard.press('Enter');
      await waitFor('it to be at work', async () => (await listed(name)).at_work);
      await goAway();
      await waitFor('the answer to be counted', async () => (await listed(name)).unread === 1);
      await go(name);
      assert.ok(await isSame(name));
      await inside(name).getByText('You said: slowly 2 and with care').first().waitFor();
      await waitFor('it to be seen', async () => (await listed(name)).unread === 0);
    }
  });

  await step('no key reaches one that is hidden', async () => {
    await leave();
    await go('Plain');
    // It has the keyboard from a click into it and not from the hub.
    await waitFor('the keyboard to be there', () => inFrame('Plain', () => document.hasFocus()));
    await page.getByRole('button', { name: 'New folder', exact: true }).focus();
    await inside('Plain').locator('#reached:not(:empty)').click();
    await inFrame('Plain', () => { addEventListener('keydown', () => { document.documentElement.dataset.mark = 'a key'; }); });
    await mark('Plain');
    // A click on a link of the hub would take the keyboard from the interface by itself.
    await page.goBack();
    await elsewhere();
    await page.keyboard.press('Escape');
    await go('Plain');
    assert.ok(await isSame('Plain'));
    await waitFor('the keyboard to be back', () => inFrame('Plain', () => document.hasFocus()));
    await page.keyboard.press('Escape');
    assert.equal(await isSame('Plain'), false);
  });

  await step('what is written to an agent that sleeps reaches it, although one has gone meanwhile', async () => {
    await go('Messenger');
    await field().waitFor();
    await mark('Messenger');
    // It is changed elsewhere, so that the page finds it asleep.
    await hub.op('agent_update', { id: agents.Messenger, idle_s: 1 });
    await inside('Messenger').getByText('The agent is asleep.').waitFor();
    await waitFor('it to sleep', async () => (await listed('Messenger')).state === 'asleep');
    await field().fill('good morning');
    await page.keyboard.press('Enter');
    await go('Plain');
    await waitFor('the answer to be counted', async () => (await listed('Messenger')).unread === 1);
    await go('Messenger');
    assert.ok(await isSame('Messenger'));
    await inside('Messenger').getByText('You said: good morning').waitFor();
  });

  const plainIsThere = () => inside('Plain').locator('#reached:not(:empty)').waitFor({ timeout: 30_000 });
  // Much sooner than its time is over.
  const closes = (name: string) => waitFor('it to be closed', async () => !(await open()).includes(name), 10_000);
  // Until nothing is open but the one that is shown.
  const closeOthers = async (name: string) => {
    await page.clock.fastForward(31_000);
    await waitFor('the others to be closed', async () => (await open()) === name);
  };

  await step('one that does not know that it is hidden is kept, but not while its agent is at work', async () => {
    const says = (what: string) => address('Plain').then((at) => fetch(at + what));
    await go('Plain');
    await plainIsThere();
    await closeOthers('Plain');
    await mark('Plain');
    await leave();
    await go('Plain');
    // What the hub knew last does not count, also when it is left once more: the agent has ended its work since.
    const known = page.waitForResponse(async (r) => r.url().endsWith('/api/agent_list') && (await r.json()).some((a: any) => a.at_work));
    await says('busy');
    await known;
    await says('free');
    await leave();
    await page.waitForTimeout(1000);
    await go('Plain');
    assert.ok(await isSame('Plain'));
    await says('busy');
    await leave();
    await closes('Plain');
    await says('free');
  });

  await step('a page that stands in for an interface is not kept', async () => {
    const files = exampleFiles('agent').map((f) => (f.path === 'server.mjs' ? { ...f, content: 'process.exit(3);' } : f));
    agents.Broken = (await hub.op('agent_create', { name: 'Broken', files })).id;
    await waitFor('the failure', async () => (await listed('Broken')).error);
    await go('Broken');
    await inside('Broken').getByRole('heading', { name: 'The agent could not be started' }).waitFor();
    await leave();
    await closes('Broken');
  });

  await step('one whose agent is started again is opened anew', async () => {
    const choose = async (what: string) => {
      await row('Plain').hover();
      await page.getByRole('button', { name: 'More about Plain', exact: true }).click();
      await page.getByRole('menuitem', { name: what }).click();
    };
    const isAnother = () => waitFor('another page', async () => !(await isSame('Plain').catch(() => true)));
    await go('Plain');
    await plainIsThere();
    await mark('Plain');
    await choose('Restart');
    await isAnother();
    await plainIsThere();
    await leave();
    await choose('Restart');
    await closes('Plain');

    await go('Plain');
    await plainIsThere();
    await mark('Plain');
    await choose('Settings');
    await page.locator('input[name=idle]').fill('200');
    // One can be back before the change is made.
    await page.route('**/api/agent_update', async (route) => { await sleep(1000); await route.continue(); });
    await page.getByRole('button', { name: 'Save agent', exact: true }).click();
    await page.getByRole('link', { name: 'Open', exact: true }).click();
    assert.ok(await isSame('Plain'));
    await isAnother();
    await plainIsThere();
    // A change that does not start the agent again says so.
    assert.deepEqual(await hub.op('agent_update', { id: agents.Plain, sites_approval: false }), { restarted: false });
  });

  await step('after half a minute it is closed', async () => {
    await go('Console');
    await consoleShows('bypass permissions on');
    await closeOthers('Console');
    await mark('Console');
    for (let times = 0; times < 2; times++) {
      await leave();
      await page.clock.fastForward(25_000);
      assert.equal(await open(), 'Console');
      // The time begins anew when it is left again.
      await go('Console');
      assert.ok(await isSame('Console'));
    }
    await leave();
    await page.clock.fastForward(30_000);
    await waitFor('it to be closed', async () => (await open()) === '');
  });

  assert.deepEqual(problems, [], 'the pages raised no errors');
});
