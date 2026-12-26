// A-20 Mail: what the hub takes and what it refuses, what it keeps of an email, and who finds it. That an email makes
// a box do something see a13-tasks.test.ts.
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
import { startHub, buildInterface, connect, inBox, isUp, makeBox, port, publish, sendEmail, sleep, slotOf, waitFor, PASSWORD, SMALL } from './helpers.ts';

buildInterface();

const mailPort = port();
const hub = await startHub('a20', { env: { GRIMBOX_MAIL_DOMAIN: 'in.example.test', GRIMBOX_MAIL_PORT: String(mailPort) } });
let box = 0;
before(async () => {
  await hub.signIn();
  box = await makeBox(hub, 'Clerk');
});
after(() => hub.cleanup());

const send = (email: object, options?: object) => sendEmail(mailPort, { from: 'Shop <notice@shop.example>', subject: 'A notice', text: 'Something happened.', ...email }, options);
const create = async (name: string): Promise<{ id: number; address: string }> => hub.op('mailbox_create', { box_id: box, name });
const mailbox = async (id: number) => (await hub.op('box_get', { id: box })).mailboxes.find((m: any) => m.id === id);
// The emails of a mailbox, each a folder with files, the last one first.
const folder = (name: string, ...names: string[]) => path.join(hub.dataDir, 'boxes', String(box), 'mail', name, ...names);
const emails = (name: string) => fs.readdirSync(folder(name)).sort().reverse();
const read = (name: string, email: string, file = 'email.md') => fs.readFileSync(folder(name, email, file), 'utf8');

test('A-20: an email to a mailbox is kept, and nothing else is taken', async () => {
  for (const [wrong, reason] of [['Bank', /lowercase letters/], ['b'.repeat(41), /up to 40/]] as const) await assert.rejects(create(wrong), reason);
  const { id, address } = await create('bank');
  await assert.rejects(create('bank'), /The box has a mailbox of this name/);
  assert.match(address, /^bank-[a-z2-9]{8}@in\.example\.test$/);
  assert.deepEqual(await mailbox(id), { id, name: 'bank', address, emails: 0, last_at: null });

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
  assert.deepEqual(emails('bank'), []);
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
  const [email, first] = emails('bank');
  const today = new Date().toISOString().slice(0, 10);
  assert.match(first, new RegExp(`^\\d{6}-${today}-a-notice$`));
  assert.match(email, new RegExp(`^\\d{6}-${today}-payment-received-12-50$`));
  assert.ok(email > first, 'the numbers grow');
  const names = ['receipt.pdf', 'receipt-2.pdf', 'escaped.txt', 'email-2.md', 'hidden', 'invoicefdp.exe', 'Übersicht 7.csv'];
  assert.deepEqual(fs.readdirSync(folder('bank', email)).sort(), [...names, 'email.html', 'email.md'].sort());
  assert.deepEqual(['Übersicht 7.csv', 'receipt-2.pdf'].map((name) => read('bank', email, name)), ['größe;7', 'another']);
  // The one address that is shown is the one it came from, and nothing is there that people do not see.
  const [head, ...text] = read('bank', email).split('\n\n');
  assert.match(head, new RegExp(`^From: Bank of nobody pay@bank\\.test( x)+ <notice@bank\\.example>\nSender: NOT CONFIRMED, anybody can have written this email\nTo: ${address}\nSubject: Payment received: 12\\.50\nReceived: ${today}T\\S+Z\nAttachments: ${names.join(', ')}$`));
  assert.equal(text.join('\n\n').trimEnd(), 'Payment received\n\nPayer    Romashka\nAmount   12.50\n\nConfirm [https://bank.example/confirm?a=1&b=2]\nhttps://bank.example');
  assert.deepEqual(fs.readdirSync(path.join(hub.dataDir, 'mail')).filter((name) => name.startsWith('draft-')), [], 'nothing half written is left');

  // A server that did not hear the answer sends the same once more. To two mailboxes at once it is one email.
  const again = { envelope: { from: 'x@shop.example', to: [address] }, raw: 'From: x@shop.example\r\nSubject: Once\r\n\r\nonly once\r\n' };
  for (let i = 0; i < 2; i++) assert.equal(await send(again), '250 The email is taken.');
  assert.equal(emails('bank').length, 3);
  const other = await create('shop');
  assert.equal(await send({ to: [address, other.address] }), '250 The email is taken.');
  assert.deepEqual([(await mailbox(id)).emails, (await mailbox(other.id)).emails], [4, 1]);

  // ML-1: a mailbox that is removed is gone with its emails, and its address takes nothing.
  await hub.op('mailbox_remove', { id: other.id });
  assert.equal(await send({ to: other.address }), no);
  assert.ok(!fs.existsSync(folder('shop')));
  await assert.rejects(hub.op('mailbox_remove', { id: other.id }), /There is no such mailbox/);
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
    await hub.op('box_get', { id: box });
    slowest = Math.max(slowest, performance.now() - asked);
    await sleep(20);
  }
  assert.deepEqual(await sent, Array(7).fill('250 The email is taken.'));
  assert.ok(slowest < 1000, `the hub answered all the while, at the slowest after ${Math.round(slowest)} ms`);
  const named = (name: string) => emails('hostile').find((it) => it.endsWith(`-${name}`))!;
  const text = (name: string) => read('hostile', named(name)).split('\n\n').slice(1).join('\n\n').trimEnd();
  assert.match(text('rows'), /^a\nb\na\nb\n/);
  assert.match(text('span'), /^a\s+b$/);
  assert.match(text('deep'), /end$/);
  assert.match(text('spans'), /^a\na\na\n/);
  assert.match(text('spaces'), /^a {3,}/);
  assert.equal(fs.readdirSync(folder('hostile', named('files'))).filter((name) => /^\d+\.txt$/.test(name)).length, 100);
  // Nothing is lost: what the hub cannot read is kept as it came.
  const unread = emails('hostile').find((name) => fs.existsSync(folder('hostile', name, 'email.eml')))!;
  assert.match(read('hostile', unread), /^From: x@shop\.example\nSender: NOT CONFIRMED[^\n]+\nSubject: \(could not be read\)\n/);
  assert.match(read('hostile', unread, 'email.eml'), /Subject: Nested/);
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

test('ML-6: a box finds its emails at once, and nobody else finds them', async () => {
  const { id, address } = await create('orders');
  const other = await makeBox(hub, 'Other');
  const inside = async (script: string, by = box) => inBox(hub, by, ['sh', '-c', script]);
  await send({ to: address, subject: 'First' });
  assert.equal((await inside('ls /mail; ls /mail/orders | wc -l; tail -n 1 /mail/orders/*first/email.md')).out, 'bank\norders\n1\nSomething happened.');
  for (const change of ['touch /mail/orders/x', 'rm -r /mail/orders/*', 'mkdir /mail/x']) assert.match((await inside(change)).err, /Read-only/, change);
  assert.equal((await inside('ls /mail | wc -l', other)).out, '0');
  // Claude is told of its mailboxes from the next start on.
  await hub.op('box_restart', { id: box });
  await isUp(hub, box);
  assert.match((await inside('cat /etc/claude-code/CLAUDE.md')).out, new RegExp(`## Your mail[^]*- \`/mail/orders/\`: ${address}\n[^]*after\n90 days`));
  assert.doesNotMatch((await inside('cat /etc/claude-code/CLAUDE.md', other)).out, /Your mail/);
  // What runs beside the box finds them as well.
  await publish(hub, box, { slots: { count: { title: 'Counts', run: 'read -r line; echo "{\\"result\\": \\"$(ls /mail/orders | wc -l)\\"}"', input: {}, ephemeral: true } } });
  await connect(hub, other, await slotOf(hub, box, 'count'));
  assert.equal((await inside("hub call count.ask '{}'", other)).out, '1');
  await hub.op('mailbox_remove', { id });
  assert.equal((await inside('ls /mail')).out, 'bank');
  await hub.op('box_remove', { id: other });
});

test('ML-8: emails are kept for as long as the journal', async () => {
  const { id, address } = await create('old');
  await send({ to: address, subject: 'Older' });
  await send({ to: address, subject: 'Newer' });
  await hub.stop();
  // The hub ended at the worst moments: while something was being written, before an email was put into its place,
  // and before the certificate was there.
  const db = new DatabaseSync(path.join(hub.dataDir, 'grimbox.db'));
  db.exec(`UPDATE emails SET at = at - 91 * 86400000 WHERE folder LIKE '%-older'; INSERT INTO emails (mailbox_id, at, folder, hash) VALUES (${id}, ${Date.now()}, '999999-never', 'x')`);
  db.close();
  const draft = path.join(hub.dataDir, 'mail', 'draft-1');
  fs.mkdirSync(draft);
  fs.writeFileSync(path.join(hub.dataDir, 'mail', 'cert.pem'), '');
  await hub.start();
  await hub.signIn();
  assert.deepEqual(emails('old').map((name) => name.slice(-5)), ['newer']);
  await waitFor('the draft to go', () => !fs.existsSync(draft));
  assert.equal((await mailbox(id)).emails, 1);
  assert.equal(await send({ to: address }), '250 The email is taken.', 'the address stays the same');
});

test('A-20: the admin gives a box an address, and finds what came to it', async () => {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    page.setDefaultTimeout(10_000);
    const button = (name: string) => page.getByRole('button', { name, exact: true });
    await page.goto(`${hub.url}/boxes/${box}/settings`);
    await page.fill('input[name=password]', PASSWORD);
    await button('Sign in').click();
    await page.fill('input[name=mailbox-name]', 'alerts');
    await button('Add an address').click();
    const row = page.getByTestId('mailboxes').getByRole('listitem').filter({ hasText: 'alerts' });
    await row.getByText('No emails yet').waitFor();
    const address = await row.locator('code').innerText();
    await send({ to: address, subject: 'Confirm your address', html: '<p>Press <a href="https://shop.example/confirm?t=1">here</a></p>', attachments: [{ filename: 'terms.txt', content: 'the terms' }] });
    await row.getByText('1 email, the last').click();
    const files = page.getByRole('complementary', { name: 'Files' });
    await files.getByRole('button', { name: /confirm-your-address$/ }).click();
    await files.getByRole('button', { name: 'email.md' }).click();
    await files.getByText('Sender: NOT CONFIRMED, anybody can have written this email').waitFor();
    await button('To its folder').click();
    await files.getByRole('button', { name: 'terms.txt' }).click();
    await files.getByText('the terms').waitFor();

    await page.getByRole('navigation', { name: 'The box' }).getByRole('link', { name: 'Settings' }).click();
    await button('Remove alerts').click();
    await page.getByRole('alertdialog').getByRole('button', { name: 'Remove' }).click();
    await row.waitFor({ state: 'detached' });
    await waitFor('the address to be gone', async () => (await send({ to: address })).startsWith('550 '));

    // ML-9: what has to stand in the DNS is said in the settings of the hub.
    await page.locator('aside').getByRole('link', { name: 'Settings' }).click();
    await page.getByTestId('dns').getByText('in.example.test', { exact: true }).waitFor();
  } finally {
    await browser.close();
  }
});

test('ML-1: without more ado the addresses are below the name of the hub, and the domain can have letters of any script', async () => {
  // Boxes that nobody starts will do here.
  const hubWith = async (name: string, env: Record<string, string>) => {
    const own = await startHub(name, { env });
    await own.signIn();
    return { own, ...(await own.op('mailbox_create', { box_id: (await own.op('box_create', { name: 'A', container: 'own', files: SMALL })).id, name: 'bank' })) } as { own: typeof own; address: string };
  };
  const [at, there] = [port(), port()];
  const first = await hubWith('a20-own', { GRIMBOX_PUBLIC_URL: 'https://hub.example.com/', GRIMBOX_MAIL_PORT: String(at) });
  const second = await hubWith('a20-other', { GRIMBOX_MAIL_DOMAIN: 'xn--mnchen-3ya.example', GRIMBOX_MAIL_PORT: `127.0.0.1:${there}` });
  try {
    assert.match(first.address, /^bank-\w{8}@in\.hub\.example\.com$/);
    assert.equal(await sendEmail(at, { from: 'a@b.example', to: first.address, subject: 'x', text: 'x' }), '250 The email is taken.');
    // ML-9: what has to stand in the DNS for that.
    assert.deepEqual(await first.own.op('mail_get'), { domain: 'in.hub.example.com', error: null, dns: { type: 'MX', name: 'in.hub.example.com', value: 'hub.example.com', priority: 10 } });
    for (const to of [second.address, second.address.replace('xn--mnchen-3ya', 'm\u00fcnchen')]) assert.equal(await sendEmail(there, { from: 'a@b.example', to, subject: to, text: 'x' }), '250 The email is taken.', to);
  } finally {
    await Promise.all([first.own.cleanup(), second.own.cleanup()]);
  }
});

test('ML-9: a hub that cannot take emails says why, and works all the same', async () => {
  await hub.stop();
  const taken = net.createServer().listen(mailPort, '127.0.0.1');
  await hub.start();
  await hub.signIn();
  assert.match((await hub.op('mail_get')).error, /cannot listen for emails on 127\.0\.0\.1:\d+: .*EADDRINUSE/);
  taken.close();
});
