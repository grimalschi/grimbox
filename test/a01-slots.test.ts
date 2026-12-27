// A-1 to A-6 Slots: a box says in one file what others can have of it, the admin connects somebody and
// enters the values, and whoever is connected has these tools and no others.
import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';
import { startHub, buildInterface, clientOf, decide as decideNext, inBox, isUp, waitFor, docker, port, PASSWORD as ADMIN, ROOT } from './helpers.ts';
import { startKeyServer } from './doubles.ts';

buildInterface();

const hub = await startHub('a01');
const PASSWORD = 'open-sesame';
let [bank, office, shop]: number[] = [];

// Whoever works in it is no root.
const IMAGE = [{ path: 'Dockerfile', content: 'FROM node:24-alpine\nUSER node\n' }];
const data = (id: number, ...names: string[]) => path.join(hub.dataDir, 'boxes', String(id), ...names);
const box = (id: number) => hub.op('box_get', { id });
const boxOf = async (name: string): Promise<number> => {
  const { id } = await hub.op('box_create', { name, container: 'own', files: IMAGE });
  await isUp(hub, id);
  return id;
};
// What a program in a box hears from the command `hub`, and whether that failed.
const say = async (id: number, ...command: string[]) => {
  const { out, err, failed } = await inBox(hub, id, ['hub', ...command]);
  return { out: out + err, failed };
};
const publish = async (id = bank) => (await say(id, 'publish')).out;
const write = (text: string, id = bank) => fs.writeFileSync(data(id, 'files/box.yaml'), text);
const written = () => fs.readFileSync(data(bank, 'files/box.yaml'), 'utf8');
const call = async (id: number, tool: string, args: object = {}): Promise<any> => {
  const { out, failed } = await say(id, 'call', tool, JSON.stringify(args));
  return failed ? { refused: out } : JSON.parse(out);
};
const slot = async (name: string, id = bank) => (await box(id)).slots.find((s: any) => s.name === name);
const connection = async (id: number, name: string) => (await box(id)).connections.find((c: any) => c.name === name);
const connect = async (to: string, id: number, values = {}, more = {}) => hub.op('slot_connect', { slot_id: (await slot(to)).id, box_id: id, values, ...more });
const entries = async (tool: string) => (await hub.op('journal_read')).filter((e: any) => e.tool === tool);
const decide = (decision: 'approve' | 'reject') => decideNext(hub, decision);
const inContainer = (name: string, script: string) => docker('exec', '-i', `${hub.prefix}${name}`, 'sh', '-c', script);

// The MCP servers that Claude Code in a box has.
const servers = (id: number) => Object.keys(JSON.parse(fs.readFileSync(data(id, 'system/managed-mcp.json'), 'utf8')).mcpServers);

before(async () => {
  await hub.signIn();
  [bank, office, shop] = await Promise.all([boxOf('The Bank'), boxOf('Office'), boxOf('Shop')]);
  fs.cpSync(path.join(ROOT, 'test/fixtures/slots/files'), data(bank, 'files'), { recursive: true });
  fs.writeFileSync(data(bank, 'files/memory.txt'), 'what the box knows');
});
after(() => hub.cleanup());

test('A-5: what is not published does not work, and what is wrong is explained', async () => {
  assert.deepEqual((await box(bank)).slots, []);
  assert.match((await say(bank)).out, /You offer nothing\.\n\nbox\.yaml says something else/);
  const good = written();
  write(`${good}  wrong: { title: x, mcp: node x, tools: { a: { aproval: true } } }\nhooks: {}\n`);
  assert.equal(await publish(), 'NOTHING is published:\nhooks: this section is not known; known are slots, webhooks, pages, tasks.\nslots.wrong: a: aproval is not known here; known are approval, limit, input.');
  assert.deepEqual((await box(bank)).slots, [], 'with a mistake in it nothing of the file holds');
  write(good);
  const said = await publish();
  assert.match(said, /^slots\.payments, “Payments”: look, keep, reach, visit, leak, pay \(with approval, restricted\), refund \(with approval\)$/m);
  assert.match(said, /^slots\.books, “The books of the box”: look, keep \(2 per hour\)$/m);
  assert.match(said, /nobody is connected/);
  assert.deepEqual((await box(bank)).slots.map((s: any) => s.name), ['payments', 'books']);
  write('slots: [');
  assert.match(await publish(), /^NOTHING is published, and what was published before goes on:\nbox\.yaml: it is not YAML/);
  assert.equal((await box(bank)).slots.length, 2, 'a file that cannot be read changes nothing');
  // The hub does not follow a link to what the box itself cannot read.
  fs.rmSync(data(bank, 'files/box.yaml'));
  fs.symlinkSync('/etc/hostname', data(bank, 'files/box.yaml'));
  assert.match(await publish(), /^NOTHING is published.*:\nbox\.yaml: it is a link\.$/m);
  fs.rmSync(data(bank, 'files/box.yaml'));
  fs.renameSync(data(bank, 'files/programs'), data(bank, 'files/aside'));
  fs.symlinkSync('/etc', data(bank, 'files/programs'));
  write(good);
  assert.match(await publish(), /^NOTHING is published: programs has to be a folder/);
  fs.rmSync(data(bank, 'files/programs'));
  fs.renameSync(data(bank, 'files/aside'), data(bank, 'files/programs'));
  assert.doesNotMatch(await publish(), /NOT/);
});

test('A-1, A-3: a connected box has the tools, and nobody but the server the values', async () => {
  const made = await connect('payments', office, { HOST: '127.0.0.1', USER_NAME: 'reader', PASSWORD });
  assert.deepEqual([made.name, made.error], ['payments', null]);
  // The box is told without being started again.
  assert.deepEqual(servers(office), ['payments']);
  assert.match((await say(office)).out, /You are connected to:\npayments: Payments, of The Bank\. look, keep/);

  const look = await call(office, 'payments.look');
  assert.deepEqual(look.values, { HOST: '127.0.0.1:3306', USER_NAME: 'reader', PASSWORD: '********' }, 'the value is masked on the way out');
  assert.equal(look.memory, 'what the box knows', 'it works in a copy of the box');
  assert.equal(look.uid, 1000);
  for (const id of [bank, office]) {
    assert.doesNotMatch(inContainer(`box-${id}`, 'cat /proc/[0-9]*/environ 2>/dev/null | tr "\\0" "\\n"; grep -rs open-sesame /workspace /home/agent /etc/claude-code || true'), /open-sesame/);
  }
  assert.equal((await call(office, 'payments.leak')).password, '********');
  assert.doesNotMatch(JSON.stringify([await box(bank), await box(office), await hub.op('slot_list'), await hub.op('connection_get', { id: made.id }), await hub.op('journal_read')]), /open-sesame/);
  assert.deepEqual((({ called, called_id, caller, caller_id, outcome }) => [called, called_id, caller, caller_id, outcome])((await entries('look'))[0]), ['The Bank: payments', bank, 'Office', office, 'ok']);

  // Another connection has other values, a server and data of its own.
  const other = await connect('payments', shop, { HOST: 'db.shop.example:3307', USER_NAME: 'shop', PASSWORD: 'something-else' });
  assert.equal(other.error, null);
  assert.deepEqual((await call(shop, 'payments.look')).values, { HOST: 'db.shop.example:3307', USER_NAME: 'shop', PASSWORD: '********' });
  await call(office, 'payments.keep', { text: 'of the office' });
  assert.equal((await call(shop, 'payments.keep', { text: 'of the shop' })).data, 'of the shop');
  // A second one of the same box gets a name of its own.
  assert.equal((await connect('payments', office, { HOST: 'x.example', USER_NAME: 'a', PASSWORD: 'b' })).name, 'payments-2');
  await hub.op('connection_remove', { id: (await connection(office, 'payments-2')).id });
  assert.deepEqual(servers(office), ['payments']);
  await assert.rejects(connect('payments', office, { HOST: 'mysql://x/y', USER_NAME: 'a', PASSWORD: 'b' }), /HOST is an address, such as db\.example\.com:3306/);
  const missing = await connect('payments', shop, { HOST: 'x.example' }, { name: 'half' });
  assert.match(missing.error, /The admin has not entered USER_NAME, PASSWORD/);
  await hub.op('connection_remove', { id: missing.id });
});

test('A-2: a slot shows a part of the server, with what restricts it', async () => {
  const shown = (await slot('payments')).tools;
  assert.deepEqual(shown.filter((t: any) => t.problem).map((t: any) => [t.name, t.problem]), [['refund', 'the server has no tool of this name']]);
  assert.match(await publish(), /refund is NOT shown: the server has no tool of this name\. The server has look, keep, pay, reach, visit, leak and hidden\./);
  assert.match((await call(office, 'payments.hidden')).refused, /^Refused: payments has no tool hidden\. It has payments\.look, payments\.keep, payments\.reach, payments\.visit, payments\.leak, payments\.pay\.$/);
  assert.match((await call(office, 'payments.refund')).refused, /has no tool refund/);
  assert.match((await call(office, 'pay')).refused, /there is no tool named pay/);
  // Too much is refused before anybody is asked, and the fixed value cannot be another.
  assert.match((await call(office, 'payments.pay', { to: 'Ann', amount: 501 })).refused, /outside what is allowed for payments\.pay: amount has to be at most 500\./);
  assert.match((await call(office, 'payments.pay', { to: 'Ann', amount: 5, currency: 'USD' })).refused, /currency has a fixed value and cannot be set/);
  // What is approved is what the server gets, with the fixed value in it.
  const paying = call(office, 'payments.pay', { to: 'Ann', amount: 500 });
  assert.deepEqual(await decide('approve'), { who: 'Office', slot: 'The Bank: payments', tool: 'pay', arguments: { to: 'Ann', amount: 500, currency: 'EUR' } });
  assert.deepEqual(await paying, { paid: { to: 'Ann', amount: 500, currency: 'EUR' } });
  const rejected = call(office, 'payments.pay', { to: 'Ann', amount: 1 });
  await decide('reject');
  assert.match((await rejected).refused, /^Rejected/);

  // A limit counts for each connection. A new version holds at once, also for the calls that were made before it.
  write(written().replace('      leak:\n', '      leak: { limit: 2 per day }\n'));
  assert.match(await publish(), /keep, reach, visit, leak \(2 per day\)/);
  assert.equal((await call(office, 'payments.leak')).password, '********');
  const third = call(office, 'payments.leak');
  assert.equal((await decide('reject')).limit, '2 per day');
  assert.match((await third).refused, /more calls of payments\.leak than 2 per day/);
  assert.equal((await call(shop, 'payments.leak')).password, '********', 'the other connection has its own');
});

test('A-5: a new version holds at once, what is gone is off, and there is a way back', async () => {
  const first = written();
  const program = data(bank, 'files/programs/mcp.mjs');
  const change = (from: string, to: string) => fs.writeFileSync(program, fs.readFileSync(program, 'utf8').replace(from, to));
  // Until it is published, whoever is connected has the version before, also from a server that starts anew.
  change('const VERSION = 1', 'const VERSION = 2');
  await hub.op('connection_restart', { id: (await connection(office, 'payments')).id });
  assert.equal((await call(office, 'payments.look')).version, 1);
  await publish();
  assert.equal((await call(office, 'payments.look')).version, 2);

  change('const VERSION = 2', 'const VERSION = 3 +');
  assert.match(await publish(), /for Office and Shop its server does NOT work: [^]*SyntaxError|for Office its server does NOT work: [^]*SyntaxError/);
  assert.match((await call(office, 'payments.look')).refused, /could not be started/);
  assert.equal((await box(bank)).can_go_back, true);
  await hub.op('box_restore', { id: bank });
  assert.equal((await call(office, 'payments.look')).version, 2);
  change('const VERSION = 3 +', 'const VERSION = 3');

  // A slot that is not in the file any more is off, and its connections come back with it.
  write(first.replace(/^  payments:/m, '  paid:'));
  assert.match(await publish(), /^slots\.payments: off now\.$/m);
  assert.match((await call(office, 'payments.look')).refused, /there is no tool named payments\.look/);
  assert.equal((await connection(office, 'payments')).slot.title, null);
  assert.deepEqual(servers(office), []);
  write(first);
  await publish();
  assert.equal((await call(office, 'payments.look')).version, 3);
  const versions = () => fs.readdirSync(data(bank, 'published'));
  assert.equal(versions().length, 3, `only the last versions are kept, not ${versions()}`);
  // Nobody is asked before something holds, so the journal has what held from when.
  const recorded = async (tool: string) => (await hub.op('journal_read', { q: tool, box_id: bank })).find((e: any) => e.tool === tool);
  assert.match((await hub.op('journal_get', { id: (await recorded('publish')).id })).work, /^slots\.payments, “Payments”: look, keep/);
  assert.equal((await recorded('go back')).caller, 'The admin');

  // Whatever a box has to remember is no new version of what others use: their servers go on, and going back leaves it.
  const { id: used } = await connection(office, 'payments');
  const server = () => docker('inspect', '-f', '{{.Id}}', `${hub.prefix}conn-${used}`);
  const [running, before] = [server(), versions()];
  write(`${first}tasks:\n  later: { title: Later, when: "2099-01-01 09:00", claude: Do it }\n`);
  assert.match(await publish(), /^tasks\.later, “Later”: Once, next Thu, Jan 1, 2099/m);
  assert.deepEqual([server(), versions()], [running, before]);
  // A program that only became one that can be started is another.
  fs.chmodSync(program, 0o777);
  await publish();
  assert.notDeepEqual(versions(), before);
  await hub.op('box_restore', { id: bank });
  assert.deepEqual((await box(bank)).tasks.map((task: any) => task.name), ['later']);
  assert.ok(Date.now() - (await box(bank)).published_at > 1000, 'it was published before');
  write(first);
  await publish();
});

test('A-6: without values a server works in the box itself, and what is ephemeral leaves nothing', async () => {
  assert.equal((await connect('books', office)).error, null);
  const look = await call(office, 'books.look');
  assert.deepEqual([look.version, look.folder, look.uid, look.memory, look.data], [3, '/workspace', 1000, 'what the box knows', 'ENOENT']);
  // Claude goes on changing the programs that it runs from.
  fs.appendFileSync(data(bank, 'files/programs/mcp.mjs'), '\nthrow new Error("half written");\n');
  await hub.op('connection_restart', { id: (await connection(office, 'books')).id });
  assert.equal((await call(office, 'books.look')).version, 3);
  assert.match(inContainer(`box-${bank}`, 'tail -1 /workspace/programs/mcp.mjs; touch /workspace/programs/new && echo writable'), /half written[^]*writable/);
  fs.cpSync(path.join(ROOT, 'test/fixtures/slots/files/programs'), data(bank, 'files/programs'), { recursive: true });
  assert.equal((await call(office, 'books.keep', { text: 'for good' })).workspace, 'for good');
  assert.equal(fs.readFileSync(data(bank, 'files/kept.txt'), 'utf8'), 'for good\n');
  assert.match((await call(office, 'payments.keep', { text: 'in a copy' })).workspace, /in a copy/);
  assert.equal(fs.readFileSync(data(bank, 'files/kept.txt'), 'utf8'), 'for good\n');

  // A program that leads a session, once in a copy and once in the box itself.
  fs.cpSync(path.join(ROOT, 'test/fixtures/answering/desk.mjs'), data(bank, 'files/programs/desk.mjs'));
  const desk = (name: string, more = '') => `  ${name}:\n    title: Refunds\n    run: node programs/desk.mjs\n    session: true\n    input: { order: { type: string, maxLength: 20 } }\n${more}`;
  write(written() + desk('desk') + desk('trying', '    ephemeral: true\n'));
  assert.match(await publish(), /^slots\.desk, “Refunds”: ask$/m);
  for (const [name, book] of [['trying', false], ['desk', true]] as const) {
    assert.equal((await connect(name, office)).error, null);
    const a = await call(office, `${name}.ask`, { step: 'start', arguments: { order: 'A-1' } });
    assert.equal(a.result, '3450 of A-1 can be returned.');
    const refunding = call(office, `${name}.ask`, { step: 'refund', session: a.session, arguments: { amount: 450 } });
    assert.equal((await decide('approve')).slot, `The Bank: ${name}`);
    const b = await refunding;
    assert.equal(b.result, '3000 of A-1 can be returned.');
    assert.deepEqual(await call(office, `${name}.ask`, { step: 'close', session: b.session }), { result: { returned: 450 } });
    assert.equal(fs.existsSync(data(bank, 'files/book.txt')), book, name);
  }
});

test('A-9: a remote server is behind a slot, with a key of the admin', async () => {
  const [remote, other] = [await startKeyServer(await port(), 'the-key'), await startKeyServer(await port(), 'its-key')];
  try {
    const before = written();
    write(`${before}  weather:\n    title: Weather\n    mcp: ${remote.url}\n    headers: { X-Api-Key: "\${KEY}" }\n    needs: { KEY: secret }\n    tools: { forecast: { input: { town: { const: x } } }, convert: }\n`);
    await publish();
    assert.deepEqual(remote.seenKeys, [], 'nothing is asked of it before somebody is connected');
    assert.match((await connect('weather', shop, { KEY: 'another' })).error, /refused access|401/);
    await hub.op('connection_remove', { id: (await connection(shop, 'weather')).id });
    assert.equal((await connect('weather', shop, { KEY: 'the-key' })).error, null);
    assert.equal(await call(shop, 'weather.convert', { celsius: 10 }), 50);
    assert.match((await slot('weather')).tools[0].problem, /it takes no town, which is restricted/);
    assert.match((await call(shop, 'weather.forecast', { city: 'Oslo' })).refused, /has no tool forecast/);
    // What was entered for one server is not told to another, which the box may name later (CN-3).
    const [good, seen] = [written(), other.seenKeys];
    write(good.replace(remote.url, other.url));
    await publish();
    assert.deepEqual([(await connection(shop, 'weather')).missing, seen], [['KEY'], []]);
    await hub.op('connection_update', { id: (await connection(shop, 'weather')).id, values: { KEY: 'its-key' } });
    assert.equal(await call(shop, 'weather.convert', { celsius: 20 }), 68);
    write(good);
    await publish();
    assert.deepEqual((await connection(shop, 'weather')).missing, ['KEY']);
    await hub.op('connection_update', { id: (await connection(shop, 'weather')).id, values: { KEY: 'the-key' } });
    // It is still there when the slot comes back as it was.
    for (const text of [before, good]) {
      write(text);
      await publish();
    }
    assert.deepEqual((({ missing, error }) => [missing, error])(await connection(shop, 'weather')), [[], null]);
    // Claude Code in the box finds the slot as an MCP server.
    const client = await clientOf(hub, shop, 'weather');
    assert.deepEqual((await client.listTools()).tools.map((t) => t.name), ['convert']);
    assert.equal(client.getInstructions(), 'Weather, of The Bank.');
    await client.close();
  } finally { remote.close(); other.close(); }
});

test('A-24: in a browser the admin connects a box, changes a value and goes back to a version', async () => {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    const wrong: string[] = [];
    page.on('pageerror', (e) => wrong.push(String(e)));
    await page.goto(`${hub.url}/boxes/${shop}/connections`);
    await page.locator('input[type=password]').fill(ADMIN);
    await page.keyboard.press('Enter');
    const [connections, dialog] = [page.getByTestId('connections'), page.getByRole('dialog')];
    await page.getByRole('button', { name: 'Connect', exact: true }).click();
    await dialog.getByRole('radio', { name: /^Payments The Bank/ }).click();
    for (const [name, value] of Object.entries({ HOST: 'archive.example', USER_NAME: 'clerk' })) await dialog.locator(`input[name=value-${name}]`).fill(value);
    await dialog.locator('input[name=connection-name]').fill('archive');
    await dialog.getByRole('button', { name: 'Connect' }).click();
    // What is missing is said beside the connection, and is made good there.
    const row = connections.locator('[data-connection=archive]');
    await row.getByText('PASSWORD is missing.').waitFor();
    await row.getByRole('button', { name: 'Change archive' }).click();
    assert.equal(await dialog.locator('input[name=value-HOST]').inputValue(), 'archive.example:3306');
    await dialog.locator('input[name=value-PASSWORD]').fill('of-the-archive');
    await dialog.getByRole('button', { name: 'Save' }).click();
    await row.getByText('Running').waitFor();
    assert.equal((await call(shop, 'archive.look')).values.HOST, 'archive.example:3306');
    assert.equal(await row.getByTestId('connection-error').count(), 0);
    await row.getByRole('button', { name: 'Remove archive' }).click();
    await page.getByRole('alertdialog').getByRole('button', { name: 'Remove' }).click();
    await row.waitFor({ state: 'detached' });

    // The page of the box that offers it: what is shown to whom, and the way back.
    await connections.locator('[data-connection=payments]').getByRole('link', { name: 'The Bank' }).click();
    const its = page.getByTestId('slots').locator('[data-entry=payments]');
    assert.match(await its.innerText(), /Payments\s+payments\s+MCP server\s+In a copy[^]*pay\s+Approval\s+Restricted[^]*refund\s+Approval\s+the server has no tool of this name[^]*Used by\s+Office\s+Shop/);
    assert.equal((await slot('weather')).title, 'Weather');
    await page.getByRole('button', { name: 'Go back to the version before' }).click();
    await page.getByRole('alertdialog').getByRole('button', { name: 'Go back' }).click();
    await page.getByTestId('slots').locator('[data-entry=weather]').waitFor({ state: 'detached' });
    assert.deepEqual(wrong, []);
  } finally { await browser.close(); }
});

test('A-22: everything is there after a restart, and goes with its box', async () => {
  await hub.stop();
  assert.deepEqual(hub.containers(), []);
  await hub.start();
  await hub.signIn();
  for (const id of [bank, office, shop]) await hub.op('box_restart', { id });
  await Promise.all([bank, office, shop].map((id) => waitFor('the box to run', async () => (await box(id)).state === 'running', 60_000)));
  assert.equal((await call(office, 'payments.look')).version, 1);
  assert.equal((await call(office, 'payments.keep', { text: 'after' })).data, 'of the office\nin a copy\nafter', 'the data of a connection stays');
  // Who uses a slot is told when it goes with its box.
  const folder = path.join(hub.dataDir, 'connections', String((await connection(office, 'payments')).id));
  assert.ok(fs.existsSync(folder));
  await hub.op('box_remove', { id: bank });
  assert.deepEqual([(await box(office)).connections, fs.existsSync(folder), servers(office)], [[], false, []]);
  assert.deepEqual(hub.containers().filter((c) => /conn-|-run-/.test(c)), []);
});
