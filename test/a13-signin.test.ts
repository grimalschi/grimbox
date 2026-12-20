// A-13 Sign-in through the terminal of a connection; the result survives sleep.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import WebSocket from 'ws';
import { chromium } from 'playwright';
import { startHub, mcpClient, textOf, exampleFiles, waitFor, PASSWORD } from './helpers.ts';

const hub = await startHub('a13');
after(() => hub.cleanup());

async function adminCookie(): Promise<string> {
  const res = await fetch(`${hub.url}/api/login`, { method: 'POST', body: JSON.stringify({ password: PASSWORD }), headers: { 'Content-Type': 'application/json' } });
  return res.headers.get('set-cookie')!.split(';')[0];
}

test('A-13: the admin signs in through the terminal; the server works, also after sleeping', async () => {
  await hub.setup();
  const server = await hub.api.post('/api/servers', {
    name: 'Messenger', kind: 'files', files: exampleFiles('messenger'),
    signin: ['node', '/app/signin.mjs'], idle_s: 2, stop_s: 3,
  });
  const conn = await hub.api.post('/api/connections', { name: 'messenger', server_id: server.id, values: {} });
  await hub.api.post(`/api/connections/${conn.id}/tools/confirm`, {});
  await hub.api.post(`/api/connections/${conn.id}/tools/enable`, { enabled: true });
  const ep = await hub.api.post('/api/endpoints', { name: 'chat' });
  await hub.api.post(`/api/endpoints/${ep.id}/attachments`, { connection_id: conn.id, prefix: '' });
  const { key } = await hub.api.post(`/api/endpoints/${ep.id}/keys`, { label: 'agent' });
  const client = await mcpClient(`${hub.url}/mcp/chat`, key);

  const before = await client.callTool({ name: 'whoami', arguments: {} });
  assert.ok(before.isError);
  assert.match(textOf(before), /Not signed in/, 'the server says so itself (SI-5)');

  // Without the admin's session the terminal is refused.
  const stranger = new WebSocket(`ws://localhost:${hub.port}/api/connections/${conn.id}/terminal`);
  await assert.rejects(new Promise((resolve, reject) => { stranger.on('open', resolve); stranger.on('error', reject); }));

  const ws = new WebSocket(`ws://localhost:${hub.port}/api/connections/${conn.id}/terminal`, { headers: { Cookie: await adminCookie() } });
  let screen = '';
  const states: string[] = [];
  ws.on('message', (data, isBinary) => {
    if (isBinary) screen += data.toString();
    else states.push(JSON.parse(String(data)).state);
  });
  await new Promise((r) => ws.on('open', r));
  ws.send(JSON.stringify({ resize: [100, 30] }));

  await waitFor('the account prompt', () => screen.includes('Phone number or account name:'));
  assert.equal((await hub.api.get(`/api/connections/${conn.id}`)).state, 'signing in');
  // A call that arrives during sign-in waits (SI-3).
  const waitingCall = client.callTool({ name: 'whoami', arguments: {} });

  ws.send(JSON.stringify({ input: 'alice\r' }));
  const code = (await waitFor<RegExpExecArray>('the code', () => /\x1b\[33m(\d{6})\x1b\[0m/.exec(screen) ?? undefined))[1];
  ws.send(JSON.stringify({ input: `${code}\r` }));
  await waitFor('success', () => screen.includes('Signed in.'));
  await waitFor('the terminal to close', () => ws.readyState === WebSocket.CLOSED);
  assert.ok(states.includes('ended'));

  const waited = await waitingCall;
  assert.match(textOf(waited), /Signed in as alice/, 'the waiting call ran after sign-in');

  await waitFor('the server to sleep', () => hub.containers().length === 0, 30_000);
  const after = await client.callTool({ name: 'whoami', arguments: {} });
  assert.match(textOf(after), /Signed in as alice/);

  // The same, by a person in a real browser, on the page of the connection.
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    await page.goto(hub.url);
    await page.fill('input[name=password]', PASSWORD);
    await page.click('button[type=submit]');
    await page.waitForSelector('.sidebar');
    await page.goto(`${hub.url}/#/connections/${conn.id}`);
    await page.click('button:has-text("Open sign-in terminal")');
    const term = page.getByTestId('terminal');
    await term.locator('text=Phone number or account name').waitFor({ timeout: 30_000 });
    await term.click();
    await page.keyboard.type('bob\r');
    const browserCode = (await waitFor<RegExpExecArray>('the code on the screen', async () => /shows it here:\s*(\d{6})/.exec(await term.innerText()) ?? undefined))[1];
    await page.keyboard.type(`${browserCode}\r`);
    await page.getByTestId('terminal-status').filter({ hasText: 'The sign-in command has ended' }).waitFor({ timeout: 10_000 });
  } finally {
    await browser.close();
  }
  const bob = await client.callTool({ name: 'whoami', arguments: {} });
  assert.match(textOf(bob), /Signed in as bob/);
  await client.close();
});
