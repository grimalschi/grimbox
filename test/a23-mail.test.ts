// A-23 Mail: what the hub takes and what it refuses, what it keeps of an email, who can read it, and
// that an email wakes an agent that waits for it.
import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import nodemailer from 'nodemailer';
import { chromium } from 'playwright';
import { confirmedDomain } from '../src/email.ts';
import { startHub, buildInterface, docker, exampleFiles, port, sendEmail, sleep, waitFor, PASSWORD } from './helpers.ts';

buildInterface();

const mailPort = port();
const hub = await startHub('a23', { env: { GRIMBOX_MAIL_DOMAIN: 'in.example.test', GRIMBOX_MAIL_PORT: String(mailPort) } });
before(() => hub.signIn());
after(() => hub.cleanup());

const send = (email: object, options?: object) => sendEmail(mailPort, { from: 'Shop <notice@shop.example>', subject: 'A notice', text: 'Something happened.', ...email }, options);
const create = async (name: string): Promise<{ id: number; address: string }> => hub.op('mailbox_create', { name });
const mailbox = async (id: number) => (await hub.op('mailbox_list')).mailboxes.find((m: any) => m.id === id);
const emails = (mailbox_id: number) => hub.op('email_list', { mailbox_id });
const folder = (id: number, ...names: string[]) => path.join(hub.dataDir, 'mail', String(id), ...names);

test('A-23: an email to a mailbox is kept, and nothing else is taken', async () => {
  for (const [wrong, reason] of [['Bank', /lowercase letters/], ['b'.repeat(41), /at most 40/]] as const) await assert.rejects(create(wrong), reason);
  const { id, address } = await create('bank');
  await assert.rejects(create('bank'), /Another mailbox has this name/);
  assert.match(address, /^bank-[a-z2-9]{8}@in\.example\.test$/);
  assert.deepEqual(await mailbox(id), { id, name: 'bank', address, emails: 0, last_at: null, agents: [] });

  // ML-3: only the address of a mailbox is taken, in either case. Nothing passes through the hub to others.
  const no = '550 There is no such mailbox here.';
  for (const to of ['bank@in.example.test', 'postmaster@in.example.test', address.replace('in.', ''), 'somebody@example.org']) assert.equal(await send({ to }), no, to);
  const offered = await new Promise<string>((resolve) => {
    let heard = '';
    const socket = net.connect(mailPort, '127.0.0.1', () => {}).on('data', (d) => {
      heard += d;
      if (/^220 /m.test(heard) && !/^250/m.test(heard)) socket.write('EHLO test\r\n');
      if (/^250 /m.test(heard)) { socket.destroy(); resolve(heard); }
    });
  });
  assert.match(offered, /STARTTLS/);
  assert.doesNotMatch(offered, /AUTH/, 'nobody can sign in');
  assert.deepEqual(await emails(id), []);
  assert.match(await send({ to: address, attachments: [{ filename: 'large.bin', content: Buffer.alloc(20 * 1024 * 1024) }] }), /^552 /);
  assert.equal(await send({ to: address.toUpperCase() }), '250 The email is taken.');

  // ML-4: what people are shown is kept as text, with where its links lead; so are the attached files.
  const html = `<html><head><style>p { color: red }</style></head><body><table><tr><td><h1>Payment\u200b received</h1></td></tr><tr><td><table><tr><td>Payer</td><td>Romashka</td></tr><tr><td>Amount</td><td>12.50</td></tr></table></td></tr>
    <tr><td><a href="https://bank.example/confirm?a=1&amp;b=2"><img src="https://bank.example/button.png" alt="Confirm"></a></td><td><a href="https://bank.example">https://bank.example</a></td></tr></table><script>alert(1)</script></body></html>`;
  const attachments = [
    { filename: 'receipt.pdf', content: '%PDF' }, { filename: 'receipt.pdf', content: 'another' }, { filename: '../../../escaped.txt', content: 'x' },
    { filename: 'email.md', content: 'not the text' }, { filename: '.hidden', content: 'x' }, { filename: 'invoice\u202Efdp.exe', content: 'x' }, { filename: 'Übersicht 7.csv', content: 'größe;7' },
  ];
  assert.equal(await send({ from: `"Bank\u202E of\u{E0041}\u{E0042} nobody <pay@bank.test>${' x'.repeat(200)}" <notice@bank.example>`, to: address, subject: 'Payment\r\nreceived: 12.50', text: 'Open this in a better program.', html, attachments }), '250 The email is taken.');
  const [email, first] = await emails(id);
  assert.equal(first.subject, 'A notice');
  // The one address that is shown is the one it came from, and nothing is there that people do not see.
  assert.match(email.sender, /^Bank of nobody pay@bank\.test( x)+ <notice@bank\.example>$/);
  assert.equal(email.subject, 'Payment received: 12.50');
  assert.equal(email.confirmed, null);
  const names = ['receipt.pdf', 'receipt-2.pdf', 'escaped.txt', 'email-2.md', 'hidden', 'invoicefdp.exe', 'Übersicht 7.csv'];
  assert.deepEqual(email.attachments.map((a: any) => a.name), names);
  const text = 'Payment received\n\nPayer    Romashka\nAmount   12.50\n\nConfirm [https://bank.example/confirm?a=1&b=2]\nhttps://bank.example';
  assert.equal((await hub.op('email_get', { id: email.id })).text, text);
  const attachment = async (name: string) => Buffer.from((await hub.op('email_attachment_get', { id: email.id, name })).content, 'base64').toString();
  assert.equal(await attachment('Übersicht 7.csv'), 'größe;7');
  assert.equal(await attachment('receipt-2.pdf'), 'another');
  for (const name of ['../2/email.md', 'email.md']) await assert.rejects(attachment(name), /has no such file/);

  // The folder of an email, as an agent finds it.
  const kept = `00000${email.id}-${new Date().toISOString().slice(0, 10)}-payment-received-12-50`;
  assert.deepEqual(fs.readdirSync(folder(id)).sort(), [`00000${first.id}-${new Date().toISOString().slice(0, 10)}-a-notice`, kept]);
  assert.deepEqual(fs.readdirSync(folder(id, kept)).sort(), [...names, 'email.html', 'email.md'].sort());
  assert.match(fs.readFileSync(folder(id, kept, 'email.md'), 'utf8'), new RegExp(`^From: Bank of nobody [^\n<]+ <notice@bank.example>\nSender: NOT CONFIRMED, anybody can have written this email\nTo: ${address}\nSubject: Payment received: 12\\.50\nReceived: 20\\S+Z\nAttachments: receipt\\.pdf, [^\n]+\n\nPayment received\n`));
  assert.deepEqual(fs.readdirSync(path.join(hub.dataDir, 'mail')).filter((name) => name.startsWith('draft-')), [], 'nothing half written is left');

  // A server that did not hear the answer sends the same once more. To two mailboxes at once it is one email.
  const again = { envelope: { from: 'x@shop.example', to: [address] }, raw: 'From: x@shop.example\r\nSubject: Once\r\n\r\nonly once\r\n' };
  for (let i = 0; i < 2; i++) assert.equal(await send(again), '250 The email is taken.');
  assert.equal((await emails(id)).length, 3);
  const other = await create('shop');
  assert.equal(await send({ to: [address, other.address] }), '250 The email is taken.');
  assert.deepEqual([(await mailbox(id)).emails, (await mailbox(other.id)).emails], [4, 1]);
  assert.deepEqual((await hub.op('email_list', { mailbox_id: id, limit: 1, before: email.id })).map((e: any) => e.id), [first.id]);

  // ML-1: a mailbox that is removed is gone with its emails, and its address takes nothing.
  await hub.op('mailbox_remove', { id: other.id });
  assert.equal(await send({ to: other.address }), no);
  assert.ok(!fs.existsSync(folder(other.id)));
  await assert.rejects(emails(other.id), /There is no such mailbox/);
});

test('ML-4: an email that is made to hold up the hub does not', async () => {
  const { id, address } = await create('hostile');
  const nested = Array.from({ length: 300 }, (_, i) => `Content-Type: multipart/mixed; boundary="b${i}"\r\n\r\n--b${i}\r\n`).join('');
  const sent = Promise.all([
    { subject: 'Rows', html: `<table>${'<tr><td>a</td><td>b</td></tr>'.repeat(50_000)}</table>` },
    { subject: 'Span', html: '<table><tr><td colspan="100000000" rowspan="100000000">a</td><td>b</td></tr></table>' },
    { subject: 'Spans', html: `<table>${`<tr>${'<td colspan=50 rowspan=50>a</td>'.repeat(49)}</tr>`.repeat(1000)}</table>` },
    { subject: 'Spaces', text: `a${' '.repeat(150_000)}b` },
    { subject: 'Deep', html: `${'<table><tr><td>a</td><td>'.repeat(20_000)}end` },
    { subject: 'Files', attachments: Array.from({ length: 150 }, (_, i) => ({ filename: `${i}.txt`, content: 'x' })) },
    { envelope: { from: 'x@shop.example', to: [address] }, raw: `From: x@shop.example\r\nSubject: Nested\r\n${nested}` },
  ].map((email) => send({ to: address, ...email })));
  let [isDone, slowest] = [false, 0];
  void sent.finally(() => { isDone = true; });
  while (!isDone) {
    const asked = performance.now();
    await emails(id);
    slowest = Math.max(slowest, performance.now() - asked);
    await sleep(20);
  }
  assert.deepEqual(await sent, Array(7).fill('250 The email is taken.'));
  assert.ok(slowest < 1000, `the hub answered all the while, at the slowest after ${Math.round(slowest)} ms`);
  const all = await emails(id);
  const text = async (subject: string) => (await hub.op('email_get', { id: all.find((e: any) => e.subject === subject).id })).text;
  assert.match(await text('Rows'), /^a\nb\na\nb\n/);
  assert.match(await text('Span'), /^a\s+b$/);
  assert.match(await text('Deep'), /end$/);
  assert.match(await text('Spans'), /^a\na\na\n/);
  assert.match(await text('Spaces'), /^a {3,}/);
  assert.equal(all.find((e: any) => e.subject === 'Files').attachments.length, 100);
  // Nothing is lost: what the hub cannot read is kept as it came.
  const unread = all.find((e: any) => e.subject === '(could not be read)');
  assert.deepEqual([unread.sender, unread.confirmed, unread.attachments[0].name], ['x@shop.example', null, 'email.eml']);
  assert.match(Buffer.from((await hub.op('email_attachment_get', { id: unread.id, name: 'email.eml' })).content, 'base64').toString(), /Subject: Nested/);
  await hub.op('mailbox_remove', { id });
});

test('ML-5: an email counts as confirmed only when the domain of its sender stands behind it', async () => {
  // Without the hub, so that the DNS can be made up.
  const { privateKey, publicKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048, publicKeyEncoding: { type: 'spki', format: 'der' }, privateKeyEncoding: { type: 'pkcs8', format: 'pem' } });
  const key = [[`v=DKIM1; k=rsa; p=${publicKey.toString('base64')}`]];
  const dns: Record<string, string[][]> = {
    'k1._domainkey.bank.test': key, '_dmarc.bank.test': [['v=DMARC1; p=reject']],
    'k1._domainkey.small.test': key, 'bounce.small.test': [['v=spf1 ip4:192.0.2.1 -all']], 'k1._domainkey.stranger.test': key,
  };
  const answers = async (name: string, type: string) => { if (type === 'TXT' && dns[name]) return dns[name]; throw Object.assign(new Error('not found'), { code: 'ENOTFOUND' }); };
  const signedBy = (domainName: string) => ({ dkim: { domainName, keySelector: 'k1', privateKey } });
  const confirmed = async (from: string, more: object = {}, { ip = '203.0.113.9', envelope = 'x@elsewhere.test', address = from, onTop = '', resolver = answers } = {}) => {
    const { message } = await nodemailer.createTransport({ streamTransport: true, buffer: true }).sendMail({ from, to: 'a@b.test', subject: 's', text: 't', ...more });
    return confirmedDomain(Buffer.concat([Buffer.from(onTop), message as Buffer]), address, { ip, helo: 'h', envelope }, resolver);
  };
  assert.equal(await confirmed('pay@bank.test', signedBy('bank.test')), 'bank.test');
  assert.equal(await confirmed('pay@news.bank.test', signedBy('bank.test')), 'news.bank.test', 'the owner of the domain owns what is below it');
  assert.equal(await confirmed('pay@bank.test'), null, 'forged');
  assert.equal(await confirmed('pay@bank.test', signedBy('stranger.test')), null, 'signed, but by somebody else');
  assert.equal(await confirmed('pay@bank.test', signedBy('bank.test'), { address: 'pay@other.test' }), null, 'another sender is shown');
  // A signature covers the last header of a name, and people are shown the first.
  for (const onTop of ['Subject: Payment of 100000.00\r\n', 'Content-Type: multipart/mixed; boundary="none"\r\n', 'FROM : other@bank.test\r\n', 'To: you@b.test\r\n']) {
    assert.equal(await confirmed('pay@bank.test', signedBy('bank.test'), { onTop }), null, onTop);
  }
  assert.equal(await confirmed('pay@bank.test', signedBy('bank.test'), { onTop: 'Received: from somewhere\r\n' }), 'bank.test', 'what servers on the way add does no harm');
  assert.equal(await confirmed('pay@bank.test', { dkim: { ...signedBy('bank.test').dkim, headerFieldNames: 'from:to' } }), null, 'its subject is not signed');
  assert.equal(await confirmed('"Bank@stranger.test@x"@small.test', signedBy('stranger.test'), { address: '"Bank@stranger.test@x"@small.test' }), null, 'an address that can be read in two ways');
  const broken = async () => { throw Object.assign(new Error('timeout'), { code: 'ETIMEOUT' }); };
  await assert.rejects(confirmed('pay@bank.test', signedBy('bank.test'), { resolver: broken }), /DNS did not answer/);
  // Many small services have published no rules, but sign, or say which servers send for them.
  assert.equal(await confirmed('a@small.test', signedBy('small.test')), 'small.test');
  assert.equal(await confirmed('a@small.test', {}, { ip: '192.0.2.1', envelope: 'b@bounce.small.test' }), 'small.test');
  assert.equal(await confirmed('a@small.test', {}, { envelope: 'b@bounce.small.test' }), null, 'from a server it does not name');
});

test('ML-2: one sender does not take all the places', async () => {
  const connect = (localAddress = '127.0.0.1') => new Promise<{ heard: string; socket: net.Socket }>((resolve) => { const socket = net.connect({ port: mailPort, host: '127.0.0.1', localAddress }).on('error', () => {}).once('data', (d) => resolve({ heard: String(d), socket })); });
  const open = await Promise.all(Array.from({ length: 10 }, () => connect()));
  assert.ok(open.every(({ heard }) => heard.startsWith('220 ')));
  assert.match((await connect()).heard, /^421 /);
  const other = await connect('127.0.0.2');
  assert.match(other.heard, /^220 /, 'another sender is not kept out');
  for (const { socket } of [...open, other]) socket.destroy();
  await waitFor('the places to be free', async () => { const { heard, socket } = await connect(); socket.destroy(); return heard.startsWith('220 '); }, 5000);
});

test('ML-6, ML-7: an agent reads the mailboxes chosen for it and is woken by an email it waits for', async () => {
  const [mine, others] = [await create('orders'), await create('private')];
  await assert.rejects(hub.op('agent_create', { name: 'Nobody', files: exampleFiles('agent'), mailbox_ids: [999] }), /There is no mailbox 999/);
  const { id } = await hub.op('agent_create', { name: 'Clerk', files: exampleFiles('agent'), mailbox_ids: [mine.id], idle_s: 2, stop_s: 5 });
  const state = async () => (await hub.op('agent_get', { id })).state;
  const running = () => waitFor('the agent to run', async () => (await state()) === 'running', 60_000);
  const asleep = () => waitFor('the agent to sleep', async () => (await state()) === 'asleep', 20_000);
  const tell = async (schedule: unknown) => { const { value } = await hub.op('secret_show', { kind: 'agent_address', id }); await fetch(`${value}schedule/${encodeURIComponent(JSON.stringify(schedule))}`); };
  const known = async () => (await hub.op('agent_list')).find((a: any) => a.id === id).schedule;
  await running();
  assert.deepEqual((await mailbox(mine.id)).agents, [{ id, name: 'Clerk' }]);

  // It finds its own mailbox and no other, and cannot change what is in it. What comes later is there at once.
  const inside = (script: string) => docker('exec', `${hub.prefix}agent-${id}`, 'sh', '-c', script);
  await tell([{ name: 'Busy', when: '' }]);
  await send({ to: mine.address, subject: 'First' });
  await send({ to: others.address, subject: 'Not for it' });
  assert.equal(inside('ls /mail; ls /mail/orders | wc -l; tail -n 1 /mail/orders/*first/email.md'), 'orders\n1\nSomething happened.');
  for (const change of ['touch /mail/orders/x', 'rm -r /mail/orders/*']) assert.throws(() => inside(change), /Read-only/, change);
  const notes = inside('cat /etc/claude-code/CLAUDE.md');
  assert.match(notes, new RegExp(`## Your mail[^]*- \`/mail/orders/\`: ${mine.address}\n[^]*after\n90 days`));
  assert.ok(!notes.includes('private'));

  // It is woken by an email with a higher number than the last it knows of, but not by one to another mailbox.
  const [{ id: last }] = await emails(mine.id);
  await tell([{ name: 'Orders', when: 'When an email comes to orders', mail: ['orders', 'private'], after: last, more: 1 }, { name: 'Wrong', when: '', mail: ['orders'] }]);
  const schedule = [{ name: 'Orders', when: 'When an email comes to orders', mail: ['orders', 'private'], after: last }, { name: 'Wrong', when: '' }];
  await asleep();
  assert.deepEqual(await known(), schedule);
  await send({ to: others.address });
  await sleep(3000);
  assert.equal(await state(), 'asleep');
  await send({ to: mine.address, subject: 'Second' });
  const wakes = () => waitFor('the hub to wake it', async () => (await state()) !== 'asleep', 2000);
  await wakes();
  await running();
  // The next one wakes it as well, however soon it comes.
  const [{ id: second }] = await emails(mine.id);
  await tell([{ name: 'Orders', when: '', mail: ['orders'], after: second }]);
  await asleep();
  await send({ to: mine.address, subject: 'Third' });
  await wakes();
  await running();

  // What is not done when the hub stops is not forgotten.
  await tell([{ name: 'Orders', when: '', mail: ['orders'], after: last }]);
  await hub.stop();
  await hub.start();
  await hub.signIn();
  assert.equal(await state(), 'asleep');
  await waitFor('the hub to wake it again', async () => (await state()) !== 'asleep', 15_000);

  // A mailbox that is taken from it is gone, and what is said of mail with it.
  await hub.op('agent_update', { id, mailbox_ids: [], idle_s: 300 });
  await running();
  assert.throws(() => inside('ls /mail'), /No such file/);
  assert.ok(!inside('cat /etc/claude-code/CLAUDE.md').includes('mail'));
  await hub.op('agent_remove', { id });
});

test('ML-8: emails are kept for as long as the journal', async () => {
  const { id, address } = await create('old');
  await send({ to: address, subject: 'Older' });
  await send({ to: address, subject: 'Newer' });
  await hub.stop();
  const db = new DatabaseSync(path.join(hub.dataDir, 'grimbox.db'));
  db.exec(`UPDATE emails SET at = at - 91 * 86400000 WHERE subject = 'Older'`);
  db.close();
  // The hub ended at the worst moments: while something was being written, before an email was put into
  // its place, and before the certificate was there.
  fs.mkdirSync(path.join(hub.dataDir, 'mail', 'draft-1'));
  const late = new DatabaseSync(path.join(hub.dataDir, 'grimbox.db'));
  late.exec(`INSERT INTO emails (mailbox_id, at, sender, subject, attachments, folder, hash) VALUES (${id}, ${Date.now()}, 'x', 'Never there', '[]', '999999-never', 'x')`);
  late.close();
  fs.writeFileSync(path.join(hub.dataDir, 'mail', 'cert.pem'), '');
  await hub.start();
  await hub.signIn();
  assert.deepEqual((await emails(id)).map((e: any) => e.subject), ['Newer']);
  assert.deepEqual(fs.readdirSync(folder(id)).map((name) => name.slice(-5)), ['newer']);
  await waitFor('the draft to go', () => !fs.existsSync(path.join(hub.dataDir, 'mail', 'draft-1')));
  assert.equal(await send({ to: address }), '250 The email is taken.', 'the address stays the same');
});

test('A-23: the admin adds a mailbox, reads what came and chooses it for an agent', async () => {
  const { id: agent } = await hub.op('agent_create', { name: 'Reader', files: exampleFiles('agent'), idle_s: 300 });
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    page.setDefaultTimeout(10_000);
    const button = (name: string | RegExp) => page.getByRole('button', { name, exact: true });
    await page.goto(`${hub.url}/functions`);
    await page.fill('input[name=password]', PASSWORD);
    await button('Sign in').click();
    await page.locator('aside').getByRole('link', { name: 'Mailboxes' }).click();
    await page.getByTestId('dns').getByText('in.example.test', { exact: true }).waitFor();
    await button('New mailbox').first().click();
    await page.fill('input[name=mailbox-name]', 'alerts');
    await button('Create mailbox').click();
    await page.getByText('No emails yet').waitFor();
    const address = await page.locator('dd code').first().innerText();
    await send({ to: address, subject: 'Confirm your address', html: '<p>Press <a href="https://shop.example/confirm?t=1">here</a></p>', attachments: [{ filename: 'terms.txt', content: 'the terms' }] });
    await page.getByTestId('email-row').filter({ hasText: 'Confirm your address' }).filter({ hasText: 'Sender not confirmed' }).click();
    const link = page.getByTestId('email-text').getByRole('link');
    assert.equal(await link.getAttribute('href'), 'https://shop.example/confirm?t=1');
    const [download] = await Promise.all([page.waitForEvent('download'), page.getByTestId('email').getByRole('button', { name: /terms\.txt/ }).click()]);
    assert.equal(fs.readFileSync(await download.path(), 'utf8'), 'the terms');
    await page.keyboard.press('Escape');

    await page.goto(`${hub.url}/manage/agents/${agent}`);
    await page.getByTestId('agent-mailbox').getByText('alerts', { exact: true }).click();
    await button('Save agent').click();
    await page.getByText('Agent saved').waitFor();
    await page.goto(`${hub.url}/mailboxes`);
    await page.getByTestId('mailboxes').getByRole('row').filter({ hasText: address }).getByText('Reader', { exact: true }).waitFor();
    // All of a row opens it, also beside the address; selecting the address does not, and neither does copying it.
    const row = page.getByRole('row').filter({ hasText: address });
    const shown = (await row.locator('code').boundingBox())!;
    const cell = (await row.locator('td').nth(1).boundingBox())!;
    await page.mouse.move(shown.x + 4, shown.y + 8);
    await page.mouse.down();
    await page.mouse.move(shown.x + 120, shown.y + 8, { steps: 4 });
    await page.mouse.up();
    assert.ok(address.includes(await page.evaluate(() => String(getSelection()) || 'nothing')), 'a part of the address is selected');
    await row.getByRole('button', { name: 'Copy' }).click();
    assert.equal(new URL(page.url()).pathname, '/mailboxes');
    await page.mouse.click(cell.x + cell.width - 6, cell.y + cell.height / 2);
    await button('More').click();
    await page.getByRole('menuitem', { name: 'Remove mailbox' }).click();
    await page.getByRole('alertdialog').getByRole('button', { name: 'Remove' }).click();
    await page.getByRole('heading', { name: 'Mailboxes', exact: true, level: 1 }).waitFor();
    await page.getByText(address).waitFor({ state: 'detached' });
  } finally {
    await browser.close();
  }
});

test('ML-1: without more ado the addresses are below the name of the hub', async () => {
  const at = port();
  const own = await startHub('a23-own', { env: { GRIMBOX_PUBLIC_URL: 'https://hub.example.com/', GRIMBOX_MAIL_PORT: String(at) } });
  try {
    await own.signIn();
    const { address } = await own.op('mailbox_create', { name: 'bank' });
    assert.match(address, /^bank-\w{8}@in\.hub\.example\.com$/);
    assert.equal(await sendEmail(at, { from: 'a@b.example', to: address, subject: 'x', text: 'x' }), '250 The email is taken.');
    // ML-9: what has to stand in the DNS for that.
    assert.deepEqual((await own.op('mailbox_list')).dns, { type: 'MX', name: 'in.hub.example.com', value: 'hub.example.com', priority: 10 });
  } finally {
    await own.cleanup();
  }
});

test('ML-1: the domain can have letters of any script, and the port an address', async () => {
  const at = port();
  const other = await startHub('a23-other', { env: { GRIMBOX_MAIL_DOMAIN: 'xn--mnchen-3ya.example', GRIMBOX_MAIL_PORT: `127.0.0.1:${at}` } });
  try {
    await other.signIn();
    const { id, address } = await other.op('mailbox_create', { name: 'bank' });
    for (const to of [address, address.replace('xn--mnchen-3ya', 'm\u00fcnchen')]) assert.equal(await sendEmail(at, { from: 'a@b.example', to, subject: to, text: 'x' }), '250 The email is taken.', to);
    assert.equal((await other.op('email_list', { mailbox_id: id })).length, 2);
  } finally {
    await other.cleanup();
  }
});

test('ML-9: a hub that cannot take emails says why, and works all the same', async () => {
  await hub.stop();
  const taken = net.createServer().listen(mailPort, '127.0.0.1');
  await hub.start();
  await hub.signIn();
  assert.match((await hub.op('mailbox_list')).error, /cannot listen for emails on 127\.0\.0\.1:\d+: .*EADDRINUSE/);
  taken.close();
});
