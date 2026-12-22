// A-13 Sign-in through the terminal of a connection; the result survives sleep.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { startHub, mcpClient, textOf, exampleFiles, waitFor, buildInterface, PASSWORD, confirmTools } from './helpers.ts';

const hub = await startHub('a13');
after(() => hub.cleanup());

test('A-13: the admin signs in through the terminal; the server works, also after sleeping', async () => {
  await hub.signIn();
  const server = await hub.op('server_create', {
    name: 'Messenger', kind: 'files', files: exampleFiles('messenger'),
    signin: ['node', '/app/signin.mjs'], idle_s: 2, stop_s: 3,
  });
  const conn = await hub.op('connection_create', { name: 'messenger', server_id: server.id, values: {} });
  await confirmTools(hub, conn.id);
  await hub.op('tool_enable', { connection_id: conn.id });
  const ep = await hub.op('endpoint_create', { name: 'chat' });
  await hub.op('endpoint_attach', { endpoint_id: ep.id, connection_id: conn.id, prefix: '' });
  const { key } = await hub.op('key_issue', { endpoint_id: ep.id, label: 'agent' });
  const client = await mcpClient(`${hub.url}/mcp/chat`, key);

  const before = await client.callTool({ name: 'whoami', arguments: {} });
  assert.ok(before.isError);
  assert.match(textOf(before), /Not signed in/, 'the server says so itself (SI-5)');

  // SI-2: the terminal works through operations: start, read what the command printed, write what is typed.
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
  // A call that arrives during sign-in waits (SI-3).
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

  await waitFor('the server to sleep', () => hub.containers().length === 0, 30_000);
  const after = await client.callTool({ name: 'whoami', arguments: {} });
  assert.match(textOf(after), /Signed in as alice/);

  // A sign-in nobody finishes does not hold the connection: stopping the server ends it.
  await hub.op('signin_start', terminal);
  await waitFor('the sign-in to run', async () => (await hub.op('connection_get', { id: conn.id })).state === 'signing in');
  const started = Date.now();
  const restarted = await hub.op('connection_restart', { id: conn.id });
  assert.ok(Date.now() - started < 15_000);
  assert.notEqual(restarted.state, 'signing in');
  assert.equal(restarted.error, null);

  // The same, by a person in a real browser, on the page of the connection.
  buildInterface();
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    await page.goto(hub.url);
    await page.fill('input[name=password]', PASSWORD);
    await page.click('button[type=submit]');
    await page.waitForSelector('aside');
    await page.goto(`${hub.url}/connections/${conn.id}`);
    await page.getByRole('button', { name: 'Open sign-in terminal' }).click();
    const term = page.getByTestId('terminal');
    await term.locator('text=Phone number or account name').waitFor({ timeout: 30_000 });
    await term.click();
    await page.keyboard.type('bob\r');
    const browserCode = (await waitFor<RegExpExecArray>('the code on the screen', async () => /shows it here:\s*(\d{6})/.exec(await term.innerText()) ?? undefined))[1];
    await page.keyboard.type(`${browserCode}\r`);
    await page.getByTestId('terminal-status').filter({ hasText: 'The sign-in has ended' }).waitFor({ timeout: 10_000 });
  } finally {
    await browser.close();
  }
  const bob = await client.callTool({ name: 'whoami', arguments: {} });
  assert.match(textOf(bob), /Signed in as bob/);
  await client.close();
});
