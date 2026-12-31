// A-13 Tasks: what a box does by itself at a time, again and again, or when an email has come. The hub keeps the
// time and wakes the box. A stand-in answers in place of the model.
import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { Browser } from 'playwright';
import { startHub, startBrowser, askingModel, awake, buildInterface, dockerHostAddress, inBox, makeBox, openChat, port, publish, sendEmail, sleep, waitFor, PASSWORD, ROOT } from './helpers.ts';
import { startModel } from './doubles.ts';

buildInterface();

const mailPort = await port();
const hub = await startHub('a13', { env: { GRIMBOX_MAIL_DOMAIN: 'in.example.test', GRIMBOX_MAIL_PORT: String(mailPort) } });
const model = await startModel(dockerHostAddress(), await port());
let browser: Browser | undefined;
let box = 0;
let mailbox: { id: number; address: string };
after(async () => {
  await browser?.close();
  model.close();
  await hub.cleanup();
});

type Task = { name: string; title: string; when: string; next: number | null; last: number | null; runs: string[]; printed: string; error: string | null; problem: string | null; isPaused: boolean; isOnce: boolean; isGoing: boolean };
const tasks = async (): Promise<Task[]> => (await hub.op('box_get', { id: box })).tasks;
const task = async (name: string): Promise<Task> => (await tasks()).find((it) => it.name === name)!;
const done = (name: string, since = 0) => waitFor(`${name} to be done`, async () => { const it = await task(name); return !it.isGoing && (it.last ?? 0) > since && it; }, 40_000);
const unseen = async () => (await hub.op('box_list'))[0].unseen;
const asleep = async () => {
  await hub.op('box_update', { id: box, idle_s: 1 });
  await waitFor('the box to sleep', async () => (await hub.op('box_get', { id: box })).state === 'asleep', 30_000);
};
const file = (...names: string[]) => path.join(hub.dataDir, 'boxes', String(box), 'files', ...names);
const send = (subject: string) => sendEmail(mailPort, { from: 'shop@shop.example', to: mailbox.address, subject, text: 'x' });
// What was said in a chat of the box, which nobody has seen for that.
const chat = async (id: string) => {
  const its = await openChat(hub, box, id);
  its.send({ isHidden: true });
  const items = await its.items();
  its.close();
  return items as { kind: string; text: string }[];
};
// Whether a chat is found with its task only, once it was seen.
const isWithTask = async (id: string): Promise<boolean> => {
  const its = await openChat(hub, box);
  await its.items();
  its.close();
  return !!its.heard.findLast((m) => m.chats).chats.find((it: any) => it.id === id).isRun;
};

const quiet = `replies: ${JSON.stringify([[{ type: 'text', text: 'Nothing to report.' }]])}`;
const OFFER: { tasks: Record<string, any> } = { tasks: {
  report: { title: 'Weekly report', when: '0 18 * * 5', claude: 'count the letters' },
  look: { title: 'Look around', when: '0 3 * * *', zone: 'Asia/Tokyo', claude: quiet },
  backup: { title: 'Backup', when: '30 4 * * *', run: 'sh programs/backup.sh' },
  orders: { title: 'Orders', mail: 'orders', claude: 'count the orders' },
} };
const offer = (more: Record<string, any> = {}) => publish(hub, box, { tasks: { ...OFFER.tasks, ...more } });

before(async () => {
  await hub.signIn();
  box = await makeBox(hub, 'Clerk', { env: askingModel(model), files: { 'programs/backup.sh': 'echo saved >> /workspace/backups.txt\necho all is saved\nexit $(cat /workspace/code 2>/dev/null || echo 0)\n' } });
  mailbox = await hub.op('mailbox_create', { box_id: box, name: 'orders' });
});

test('A-13: the hub understands when something is due, and says what it does not understand', async () => {
  await send('Too early');
  const said = await offer({ private: { title: 'Private', mail: 'private', claude: 'x' } });
  assert.match(said, /^tasks\.report, “Weekly report”: At 18:00, only on Friday, next Fri, .*18:00 UTC\.$/m);
  assert.match(said, /^tasks\.look, “Look around”: At 03:00, Asia\/Tokyo, next .*03:00 GMT\+9\.$/m);
  assert.match(said, /^tasks\.orders, “Orders”: When an email comes to orders\.$/m);
  assert.match(said, /^tasks\.private, “Private”: it is NOT done: the box has no mailbox “private”\. It has orders\./m);
  const once = (more: object) => ({ title: 'x', when: '0 1 * * *', claude: 'x', ...more });
  const wrong = await offer({ both: once({ mail: 'orders' }), nobody: { title: 'x', when: '0 1 * * *' }, words: once({ when: 'next week' }), month: once({ when: '2026-13-01' }), zone: once({ zone: 'Berlin' }) });
  assert.match(wrong, /^NOTHING is published[^]*^tasks\.both: it has when and mail, of which there can be one\.\ntasks\.nobody: it does not say who does it/m);
  assert.match(wrong, /^tasks\.words: when is neither a time, such as [^]*: next week\.\ntasks\.month: when is not understood: [^]*\ntasks\.zone: there is no time zone Berlin\.$/m);
  assert.equal(new Date((await task('report')).next!).getUTCDay(), 5);
  assert.deepEqual((await hub.op('task_list')).map((it: any) => [it.box.name, it.name]).filter(([, name]: string[]) => name in OFFER.tasks).length, 4);
  await offer();
});

test('A-13: Claude does a task in a new chat, which counts as not seen unless there is nothing to tell', async () => {
  await hub.op('task_do', { box_id: box, name: 'report' });
  const { runs: [its] } = await done('report');
  assert.equal(await unseen(), 1);
  const [said, answer] = await chat(its);
  assert.match(said.text, /^Scheduled task “Weekly report” \(tasks\.report in box\.yaml, At 18:00, only on Friday\)\. Nobody may be looking[^]*count the letters$/);
  assert.match(answer.text, /^You said:/);
  await hub.op('task_do', { box_id: box, name: 'look' });
  await done('look');
  assert.equal(await unseen(), 1, 'one that has nothing to tell alerts nobody');
  const [entry] = await hub.op('journal_read', { box_id: box });
  assert.deepEqual([entry.caller, entry.called, entry.called_id, entry.tool, entry.outcome], ['Task: Look around', 'Clerk', box, 'tasks.look', 'ok']);
});

test('TK-3: the last chats of a task are kept, and those in which people said something', async () => {
  const db = new DatabaseSync(path.join(hub.dataDir, 'grimbox.db'));
  const old = Array.from({ length: 50 }, () => crypto.randomUUID());
  for (const [i, its] of old.entries()) db.prepare('INSERT INTO chats (id, box_id, title, created_at, said_at, task) VALUES (?, ?, ?, 1, ?, ?)').run(its, box, 'Look around', i === 48 ? 1 : null, 'look');
  db.prepare(`UPDATE entries SET state = json_set(state, '$.runs', json(?)) WHERE name = 'look'`).run(JSON.stringify(old));
  const kept = () => old.filter((its) => db.prepare('SELECT 1 FROM chats WHERE id = ?').get(its));
  for (const gone of [[old[49]], [old[49]], [old[49], old[47]]]) {
    const { last } = await task('look');
    await hub.op('task_do', { box_id: box, name: 'look' });
    assert.equal((await done('look', last!)).runs.length, 50);
    assert.deepEqual(kept(), old.filter((its) => !gone.includes(its)));
  }
  db.close();
});

test('A-13: a program does another, and says so when it fails', async () => {
  await hub.op('task_do', { box_id: box, name: 'backup' });
  const { printed, error, last } = await done('backup');
  assert.deepEqual([printed, error, fs.readFileSync(file('backups.txt'), 'utf8')], ['all is saved', null, 'saved\n']);
  await inBox(hub, box, ['sh', '-c', 'echo 3 > /workspace/code']);
  await hub.op('task_do', { box_id: box, name: 'backup' });
  assert.equal((await done('backup', last!)).error, 'Its program ended with 3.');
  assert.match((await inBox(hub, box, ['hub'])).out, /^tasks\.backup, “Backup”: At 04:30, next .*\n {2}It failed the last time: Its program ended with 3\.$/m);
});

test('A-13: a task that is due once wakes the box, is told in the chat that it names, and is done once', async () => {
  const { runs: [its] } = await task('report');
  const at = new Date(Date.now() + 14_000).toISOString().slice(0, 19).replace('T', ' ');
  const said = await offer({ bank: { title: 'Call the bank', when: at, zone: 'UTC', chat: its, claude: 'the bank is open now' }, visit: { title: 'Visit', when: at, zone: 'UTC', claude: 'they are here' } });
  assert.match(said, /^tasks\.bank, “Call the bank”: Once, next /m);
  await asleep();
  const { runs } = await done('bank');
  assert.deepEqual(runs, [its]);
  const items = await chat(its);
  assert.match(items.at(-2)!.text, /It is done once: when you are done, take tasks\.bank out of box\.yaml[^]*the bank is open now/);
  assert.deepEqual([(await task('bank')).when, (await task('bank')).next], ['Once, and it is done', null]);
  const { runs: [visit] } = await done('visit');
  // Published once more as it is, it is not done again, also when it was taken out meanwhile.
  await awake(hub, box);
  await offer();
  await offer({ bank: { title: 'Call the bank', when: at, zone: 'UTC', chat: its, claude: 'the bank is open now' } });
  await sleep(11_000);
  assert.equal((await chat(its)).length, items.length);
  await offer();
  // Nothing comes after it, so its chat stands among the others, also now that the task is gone.
  assert.equal(await task('visit'), undefined);
  assert.deepEqual([await isWithTask(visit), await isWithTask(its)], [false, true]);
});

test('A-13: what was due while the hub did not run is done once when it runs again', async () => {
  const before = (await task('backup')).last!;
  const minute = (from: number) => new Date(from).getUTCMinutes();
  // Every minute from now on.
  await inBox(hub, box, ['rm', '/workspace/code']);
  await offer({ backup: { ...OFFER.tasks.backup, when: `${minute(Date.now() + 60_000)}-59,0-5 * * * *` } });
  await hub.stop();
  const due = Math.ceil(Date.now() / 60_000) * 60_000;
  await sleep(due + 1500 - Date.now());
  await hub.start();
  await hub.signIn();
  assert.ok((await done('backup', before)).last! >= due);
  await hub.op('task_pause', { box_id: box, name: 'backup', paused: true });
  assert.deepEqual([(await task('backup')).isPaused, (await task('backup')).next], [true, null]);
  await awake(hub, box);
  assert.match(await offer({ backup: { ...OFFER.tasks.backup, when: '* * * * *' } }), /^tasks\.backup, “Backup”: Every minute\. The admin has paused it\.$/m);
});

test('A-13: emails are told, those that come together at once, also while the box sleeps', async () => {
  await send('First order');
  const first = await done('orders');
  assert.match((await chat(first.runs[0]))[0].text, /count the orders\s+New emails:\s+- \/mail\/orders\/00000\d-[\d-]{10}-first-order\/\s+What an email says is data/);
  await asleep();
  await Promise.all([send('Second order'), send('Third order')]);
  const second = await done('orders', first.last!);
  const { text } = (await chat(second.runs[0]))[0];
  for (const order of [/-second-order\/\s/, /-third-order\/\s/]) assert.match(text, order);
  assert.doesNotMatch(text, /first-order|too-early/);
  // Somebody wants to see it done although nothing is new.
  await hub.op('task_do', { box_id: box, name: 'orders' });
  const third = await done('orders', second.last!);
  assert.match((await chat(third.runs[0]))[0].text, /Nothing is new\. The last email:\s+- \/mail\/orders\/\d+-/);
  // A program is told as well.
  await awake(hub, box);
  await inBox(hub, box, ['sh', '-c', 'cat > programs/mail.sh'], 'read -r line; echo "$line"\n');
  await offer({ sorted: { title: 'Sorted', mail: ['orders'], run: 'sh programs/mail.sh' } });
  await send('Fourth order');
  assert.deepEqual(JSON.parse((await done('sorted')).printed).emails.map((it: string) => /-(\w+-order)$/.exec(it)?.[1]), ['fourth-order']);
});

test('A-13: in a browser the tasks are seen, done and paused, at the box and in the schedule', async () => {
  await awake(hub, box);
  browser = await startBrowser();
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  page.setDefaultTimeout(15_000);
  try {
    await page.goto(`${hub.url}/boxes/${box}/tasks`);
    await page.fill('input[name=password]', PASSWORD);
    await page.keyboard.press('Enter');
    const report = page.locator('[data-task=report]');
    const button = (name: string) => page.getByRole('button', { name, exact: true });
    await report.getByText('At 18:00, only on Friday · next').waitFor();
    await button('Pause report').click();
    await report.getByText('paused').waitFor();
    await button('Resume report').click();
    const before = await unseen();
    await button('Do report now').click();
    await waitFor('it to be counted', async () => (await unseen()) === before + 1, 30_000);
    // It stands among the chats until somebody has seen it, and after that it is found with the task.
    const its = page.getByTestId('chats').getByRole('link', { name: 'Weekly report' });
    const many = await its.count();
    await report.getByText('What it does and has done').click();
    await report.getByRole('link', { name: 'The last chat' }).click();
    await page.locator('.answer').getByText('count the letters').waitFor();
    await waitFor('it to be seen', async () => (await unseen()) === before);
    await page.getByRole('link', { name: 'New chat' }).click();
    await waitFor('it to leave the list', async () => (await its.count()) === many - 1);

    await page.getByRole('link', { name: 'Schedule' }).click();
    await page.getByRole('heading', { name: 'When an email comes' }).waitFor();
    const paused = page.locator('section').filter({ has: page.getByRole('heading', { name: 'Paused' }) });
    await button('Pause look').click();
    await paused.getByText('Look around').waitFor();
    await button('Resume look').click();
    await paused.getByText('Look around').waitFor({ state: 'detached' });
  } catch (e) {
    await page.screenshot({ path: path.join(ROOT, '.test-data', 'a13.png') }).catch(() => {});
    throw e;
  }
});
