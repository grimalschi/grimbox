// A-10 Sign-in through the terminal of a connection; the result survives sleep.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { startHub, clientOf, connect, inBox, makeBox, slotOf, textOf, exampleFiles, waitFor, buildInterface, PASSWORD } from './helpers.ts';

const hub = await startHub('a10');
after(() => hub.cleanup());
await hub.signIn();

test('A-10: the admin signs in through the terminal; the server works, also after sleeping', async () => {
  const programs = Object.fromEntries(exampleFiles('messenger').map(({ path, content }) => [`programs/${path}`, content]));
  const user = await makeBox(hub, 'User');
  const box = await makeBox(hub, 'Messenger', { files: programs, idle_s: 2, offers: { slots: { messenger: { title: 'Messenger', mcp: 'node programs/server.mjs', signin: 'node programs/signin.mjs', tools: { whoami: null, send: { approval: true } } } } } });
  const slot = await slotOf(hub, box, 'messenger');
  assert.deepEqual([slot.signin, slot.ephemeral], [true, true], 'what a sign-in leaves is a secret, so it works in a copy');
  const conn = await connect(hub, user, slot);
  const client = await clientOf(hub, user, 'messenger');

  const before = await client.callTool({ name: 'whoami', arguments: {} });
  assert.ok(before.isError);
  assert.match(textOf(before), /Not signed in/, 'the server says so itself');

  // The terminal works through operations: start, read what the command printed, write what is typed.
  const terminal = { connection_id: conn.id };
  let screen = '';
  let ended: string | undefined;
  const read = async () => {
    const r = await hub.op('signin_read', terminal);
    screen += r.output;
    if (r.ended) ended = r.message;
  };
  const shown = async <T>(what: string, find: () => T | undefined): Promise<T> => {
    const until = Date.now() + 60_000;
    for (;;) {
      const found = find();
      if (found) return found;
      if (ended !== undefined || Date.now() > until) throw new Error(`The terminal never showed ${what}: ${JSON.stringify(screen)} ${ended ?? ''}`);
      await read();
    }
  };
  await hub.op('signin_start', terminal);
  await shown('the account prompt', () => screen.includes('Phone number or account name:'));
  // Whoever starts it anew, after leaving the page for example, has a new one at once.
  screen = '';
  await hub.op('signin_start', terminal);
  await hub.op('signin_resize', { ...terminal, columns: 100, rows: 30 });
  await shown('the account prompt again', () => screen.includes('Phone number or account name:'));
  assert.equal((await hub.op('connection_get', { id: conn.id })).state, 'signing in');
  // A call that arrives during sign-in waits.
  const waitingCall = client.callTool({ name: 'whoami', arguments: {} });

  await hub.op('signin_write', { ...terminal, input: 'alice\r' });
  const code = (await shown('the code', () => /\x1b\[33m(\d{6})\x1b\[0m/.exec(screen) ?? undefined))[1];
  await hub.op('signin_write', { ...terminal, input: `${code}\r` });
  await shown('success', () => screen.includes('Signed in.'));
  while (ended === undefined) await read();
  assert.match(ended, /The sign-in has ended/);
  await assert.rejects(hub.op('signin_write', { ...terminal, input: 'x' }), /No sign-in is running/);

  const waited = await waitingCall;
  assert.match(textOf(waited), /Signed in as alice/, 'the waiting call ran after sign-in');

  await waitFor('the server to sleep', () => !hub.containers().some((name) => name.includes('conn-')), 30_000);
  const after = await client.callTool({ name: 'whoami', arguments: {} });
  assert.match(textOf(after), /Signed in as alice/);

  // A sign-in nobody finishes does not hold the connection: stopping the server ends it.
  await hub.op('signin_start', terminal);
  await waitFor('the sign-in to run', async () => (await hub.op('connection_get', { id: conn.id })).state === 'signing in');
  const started = Date.now();
  const restarted = await hub.op('connection_restart', { id: conn.id });
  assert.ok(Date.now() - started < 15_000);
  assert.notEqual((await hub.op('connection_get', { id: conn.id })).state, 'signing in');
  assert.equal(restarted.error, null);

  // The same, by a person in a real browser, on the page of the box.
  buildInterface();
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    await page.goto(hub.url);
    await page.fill('input[name=password]', PASSWORD);
    await page.click('button[type=submit]');
    await page.waitForSelector('aside');
    await page.goto(`${hub.url}/boxes/${user}/connections`);
    await page.getByTestId('connections').getByRole('button', { name: 'Sign in', exact: true }).click();
    const term = page.getByTestId('terminal');
    await term.locator('text=Phone number or account name').waitFor({ timeout: 30_000 });
    await term.click();
    await page.keyboard.type('bob\r');
    const browserCode = (await waitFor<RegExpExecArray>('the code on the screen', async () => /shows it here:\s*(\d{6})/.exec(await term.innerText()) ?? undefined))[1];
    await page.keyboard.type(`${browserCode}\r`);
    await page.getByRole('dialog').getByText('The sign-in has ended').waitFor({ timeout: 10_000 });
    await page.getByRole('button', { name: 'Done' }).click();
  } finally {
    await browser.close();
  }
  const bob = await client.callTool({ name: 'whoami', arguments: {} });
  assert.match(textOf(bob), /Signed in as bob/);
  await client.close();
});

test('CN-8: a box that publishes does not interrupt a sign-in to a server that does not start without it', async () => {
  const box = await makeBox(hub, 'Closed', { offers: { slots: { closed: { title: 'Closed', mcp: 'exit 1', signin: 'cat', tools: { any: null } } } } });
  const { id, error } = await connect(hub, box, await slotOf(hub, box, 'closed'));
  assert.ok(error);
  await hub.op('signin_start', { connection_id: id });
  const state = async () => (await hub.op('connection_get', { id })).state;
  // The box is held still for a moment, in which it is copied for that.
  await waitFor('the sign-in to run', () => hub.containers().some((name) => name.includes('conn-')));
  assert.match((await inBox(hub, box, ['hub', 'publish'])).out, /does NOT work/);
  assert.equal(await state(), 'signing in');
});
