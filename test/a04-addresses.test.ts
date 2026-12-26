// A-4 The address of a database, and sites for a time: a server that is kept to a list of sites reaches the
// address that the admin has entered for it, whatever is spoken there. The hub runs in a container itself.
import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { startHub, decide, inBox, isUp, madeUpInternet, waitFor, sleep, docker, ROOT } from './helpers.ts';

const prefix = `${process.env.GRIMBOX_DOCKER_PREFIX ?? 'grimbox-test-'}a04-`;
let internet: ReturnType<typeof madeUpInternet>;
let hub: Awaited<ReturnType<typeof startHub>>;
let [bank, office]: number[] = [];

// Two databases as far as this test needs them: each says which it is, at a port that is no site's.
const DATABASES = ['one', 'two'];
const DATABASE = `require('net').createServer((c) => { c.on('data', (d) => c.write('database ' + process.argv[1] + ' heard ' + d)).on('error', () => {}); }).listen(3306)`;
const addressOf = (name: string) => docker('inspect', '-f', `{{(index .NetworkSettings.Networks "${internet.network}").IPAddress}}`, `${prefix}${name}`);

before(async () => {
  internet = madeUpInternet('a04', ['asked.test', 'panel.test']);
  for (const name of DATABASES) docker('run', '-d', '--init', '--name', `${prefix}${name}`, '--network', internet.network, '--network-alias', `${name}.db.test`, 'node:24-alpine', 'node', '-e', DATABASE, name);
  hub = await startHub('a04', { network: internet.network });
  await hub.signIn();
  const files = [{ path: 'Dockerfile', content: 'FROM node:24-alpine\nRUN apk add --no-cache curl\n' }];
  const boxOf = async (name: string): Promise<number> => {
    const { id } = await hub.op('box_create', { name, container: 'own', files, env: [{ name: 'NODE_TLS_REJECT_UNAUTHORIZED', value: '0' }] });
    await isUp(hub, id);
    return id;
  };
  [bank, office] = await Promise.all([boxOf('Bank'), boxOf('Office')]);
  execFileSync('docker', ['exec', '-i', `${hub.prefix}box-${bank}`, 'tar', 'x', '-C', '/workspace'], { input: execFileSync('tar', ['c', '-C', path.join(ROOT, 'test/fixtures/slots/files'), 'box.yaml', 'programs']) });
});
after(async () => {
  await hub?.stop();
  await hub?.cleanup();
  for (const name of DATABASES) docker('rm', '-f', `${prefix}${name}`);
  internet.remove();
});

const say = async (id: number, ...command: string[]) => {
  const { out, err, failed } = await inBox(hub, id, ['hub', ...command]);
  return { out: out + err, failed };
};
const call = async (tool: string, args: object = {}): Promise<any> => {
  const { out, failed } = await say(office, 'call', tool, JSON.stringify(args));
  return failed ? { refused: out } : JSON.parse(out);
};
const connect = async (name: string, HOST: string, slot = 0): Promise<string | null> => {
  const { slots } = await hub.op('box_get', { id: bank });
  return (await hub.op('slot_connect', { slot_id: slots[slot].id, box_id: office, name, values: { HOST, USER_NAME: 'reader', PASSWORD: 'open-sesame' } })).error;
};

test('A-4: a server reaches the address among its values and no other', async () => {
  assert.deepEqual((await hub.op('box_get', { id: bank })).sites, [], 'the box reaches no site');
  assert.equal((await say(bank, 'publish')).failed, false);
  assert.equal(await connect('one', 'one.db.test'), null);
  assert.equal((await call('one.look')).values.HOST, 'one.db.test:3306');
  assert.equal((await call('one.reach')).said, 'database one heard hello');
  // Each connection has its own, also when the admin knows it by its number only.
  assert.equal(await connect('two', `${addressOf('two')}:3306`), null);
  const { address, said } = await call('two.reach');
  assert.deepEqual([address, said], ['host.address.internal:3306', 'database two heard hello']);
  // Neither another port nor an address by its number is there for it, nor a site that nobody has allowed.
  assert.match((await call('one.reach', { address: 'one.db.test:3307' })).said, /^failed: connect ECONNREFUSED/);
  assert.match((await call('one.reach', { address: `${addressOf('two')}:3306` })).said, /^failed: connect ENETUNREACH/);
  await hub.op('box_update', { id: bank, sites_approval: false });
  assert.match((await call('one.visit', { url: 'http://asked.test/' })).got, /^403 asked\.test is not on the list/);
  // The box itself has no way there: it is the connection that has.
  const own = docker('exec', `${hub.prefix}box-${bank}`, 'node', '-e', `require('net').connect(3306, 'one.db.test').on('error', (e) => console.log(e.code)).on('connect', () => console.log('open'))`);
  assert.equal(own, 'ECONNREFUSED');
});

test('A-4: at the ports of the web the address is a site that is open for this connection', async () => {
  assert.equal(await connect('panel', 'panel.test:443'), null);
  assert.equal((await call('panel.look')).values.HOST, 'panel.test:443');
  assert.match((await call('panel.visit', { url: 'https://panel.test/a' })).got, /^200 .*"host":"panel\.test","url":"\/a"/);
  assert.match((await call('panel.visit', { url: 'https://asked.test/' })).got, /^failed .*ACCESS_DENIED/);
  assert.match((await call('one.visit', { url: 'https://panel.test/' })).got, /^failed .*ACCESS_DENIED/);
});

test('ST-4: a box asks for sites with the command hub, also for a time only', async () => {
  const reach = () => docker('exec', `${hub.prefix}box-${office}`, 'curl', '-sk', '-m', '5', '-o', '/dev/null', '-w', '%{http_code}', 'https://asked.test/');
  const refused = () => { try { reach(); return false; } catch { return true; } };
  assert.match((await say(office, 'ask', 'sites', 'asked.test')).out, /say in a few words what you need them for/);
  assert.match((await say(office, 'ask', 'sites', 'asked.test', '--why', 'x', '--for', 'ever')).out, /written like 30m, 2h or 3d/);
  assert.match((await say(office, 'ask', 'dogs', 'x')).out, /^hub +what you offer/);
  const asking = say(office, 'ask', 'sites', 'asked.test', '--for', '2h', '--why', 'To read "the news" & more');
  assert.deepEqual(await decide(hub, 'approve'), { who: 'Office', sites: ['asked.test'], why: 'To read "the news" & more', time: '2 hours' });
  assert.equal((await asking).out, 'asked.test: open');
  assert.equal(reach(), '200');
  assert.match((await say(office)).out, /\n\nSites:\nOpen: asked\.test$/);
  // It is still open when the container was stopped meanwhile.
  await hub.op('box_restart', { id: office });
  await waitFor('the box to run', async () => (await hub.op('box_get', { id: office })).state === 'running', 60_000);
  await sleep(300);
  assert.equal(reach(), '200');
  assert.equal(refused(), false);
});
