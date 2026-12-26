// A-17 Sites: containers that are kept to a list of sites, and asking for others. The hub runs in a
// container itself. The internet is a Docker network with one stand-in for all its sites.
import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import http from 'node:http';
import type net from 'node:net';
import { promisify } from 'node:util';
import { chromium } from 'playwright';
import { PASSWORD, SMALL, startHub, madeUpInternet, connect, inBox, isUp, makeBox, openChat, port, publish, put, slotOf, waitFor, sleep, docker, dockerHostAddress, buildInterface } from './helpers.ts';
import { startModel } from './doubles.ts';

const prefix = `${process.env.GRIMBOX_DOCKER_PREFIX ?? 'grimbox-test-'}a17-`;
const home = `${prefix}home`;
const SITES = ['allowed.test', 'other.test', 'typed.test', 'late.test', 'a.wild.test', 'wild.test', 'asked.test', 'twice.test', 'no.test', 'nobody.test', 'left.test', 'page.test',
  'always.test', 'kept.test', 'a.hand.test', 'server.test', 'moved.test', 'third.test'];
const model = await startModel(dockerHostAddress(), await port());
let internet: ReturnType<typeof madeUpInternet>;
let hub: Awaited<ReturnType<typeof startHub>>;
// A box whose programs visit sites, and how it asks for some.
let visitor: number;
let box: string;
let ask: Awaited<ReturnType<typeof askingBox>>['ask'];

before(async () => {
  buildInterface();
  internet = madeUpInternet('a17', [...SITES, 'api.anthropic.com'], [`CLAUDE=${model.url}`]);
  docker('network', 'create', home);
  // A name of the internet that leads to where the hub is at home.
  docker('network', 'connect', '--alias', 'inside.test', home, internet.site);
  hub = await startHub('a17', { network: internet.network, env: { NODE_EXTRA_CA_CERTS: internet.certificate } });
  docker('network', 'connect', home, `${hub.prefix}hub`);
  await hub.signIn();
  ({ id: visitor, container: box, ask } = await askingBox('Visitor', ['allowed.test', '*.wild.test', ' https://Typed.test/ ', 'inside.test']));
});
after(async () => {
  model.close();
  await hub?.stop();
  if (hub) assert.deepEqual(networks(), [], 'a hub that stops leaves no networks');
  await hub?.cleanup();
  try { internet.remove(); docker('network', 'rm', home); } catch { /* It did not get that far. */ }
});

// What a program in a container gets from an address: the answer, or why there is none.
const VISIT = `fetch(process.argv[1], { signal: AbortSignal.timeout(20000) }).then(async (r) => r.status + ' ' + await r.text(), (e) => 'failed ' + (e.cause?.code ?? e.cause?.message ?? e.message)).then(console.log)`;
const inside = async (container: string, script: string, ...args: string[]): Promise<string> =>
  (await promisify(execFile)('docker', ['exec', '-e', 'NODE_TLS_REJECT_UNAUTHORIZED=0', `${hub.prefix}${container}`, 'node', '-e', script, ...args])).stdout.trim();
const visit = (url: string, container = box) => inside(container, VISIT, url);
const reached = (name: string, encrypted = true) => new RegExp(`^200 \\{"encrypted":${encrypted}(?:,"name":"${name}")?,"host":"${name}"`);
const DENIED = /^failed .*ACCESS_DENIED/;
const UNTIL_STOPPED = 'open until your container is stopped';
const change = (what: object) => hub.op('box_update', { id: visitor, ...what });

// A small box with this list, how it visits a site, and how it asks for some with the command that boxes have.
async function askingBox(name: string, sites?: string[] | null, more: object = {}) {
  const env = [{ name: 'ANTHROPIC_API_KEY', value: 'its-own', secret: true }, { name: 'NODE_TLS_REJECT_UNAUTHORIZED', value: '0' }];
  const { id } = await hub.op('box_create', { name, container: 'own', files: SMALL, env, sites, ...more });
  await isUp(hub, id);
  const says = async (...command: string[]) => { const { out, err } = await inBox(hub, id, ['hub', ...command]); return out + err; };
  const ask = (names: string, why = 'Prices', ...more: string[]) => says('ask', 'sites', ...names.split(' '), ...more, '--why', why);
  const standing = async () => (await says()).split('\nSites:\n')[1];
  return { id, container: `box-${id}`, says, ask, standing, state: async () => (await hub.op('box_get', { id })).state };
}

// The address of a container on the network that it has to itself, and all such networks.
const addressOn = (container: string) => docker('inspect', '-f', `{{(index .NetworkSettings.Networks "${hub.prefix}${container}").IPAddress}}`, `${hub.prefix}${container}`);
const networks = () => docker('network', 'ls', '--filter', `label=grimbox.hub=${hub.prefix}`, '--format', '{{.Name}}').split('\n').filter(Boolean).sort();

const waiting = () => hub.op('approval_list');
const request = (name: string) => waitFor(`a request for ${name}`, async () => (await waiting()).find((it: any) => it.request.sites.includes(name)));
// How the requests for a site ended, the last one first, and what the journal has of them.
const requests = async (name: string) => (await hub.op('journal_read', { q: name })).filter((e: any) => e.tool === 'reach_sites');
const ended = async (name: string) => (await requests(name)).map((e: any) => e.approval);
const decide = async (name: string, decision: 'approve' | 'always' | 'reject') => hub.op('approval_decide', { id: (await request(name)).id, decision });

test('A-17: a box reaches the sites on its list and nothing else', async () => {
  assert.deepEqual((await hub.op('box_get', { id: visitor })).sites, ['allowed.test', '*.wild.test', 'typed.test', 'inside.test']);
  for (const name of ['allowed.test', 'typed.test', 'a.wild.test']) assert.match(await visit(`https://${name}/a?b=c`), reached(name));
  assert.match(await visit('http://allowed.test/plain'), reached('allowed.test', false));
  for (const name of ['other.test', 'wild.test', 'no-such-site.test']) assert.match(await visit(`https://${name}/`), DENIED);
  assert.equal(await visit('http://other.test/'), '403 other.test is not open to this box. The command hub ask sites asks the admin for it.');
  // Nobody is asked by that. The box can see what was refused, the last one first.
  assert.deepEqual(await waiting(), []);
  assert.match((await inBox(hub, visitor, ['hub'])).out, /Sites:\nOpen for good: allowed\.test, \*\.wild\.test, typed\.test, inside\.test\nRefused within the last hour, the last ones first: other\.test, no-such-site\.test, wild\.test$/m);

  // Not past the hub either: neither to an address, nor to the machine and what is on its networks.
  const machine = http.createServer((_, res) => res.end('the machine')).listen(0, '0.0.0.0');
  await waitFor('the machine to listen', () => machine.listening);
  const itself = `http://${dockerHostAddress()}:${(machine.address() as net.AddressInfo).port}/`;
  const addresses = [`http://${docker('inspect', '-f', `{{(index .NetworkSettings.Networks "${internet.network}").IPAddress}}`, internet.site)}/`, itself];
  for (const address of addresses) assert.match(await visit(address), /^failed ENETUNREACH/);
  // Of the hub it finds the door and nothing else: neither its interface nor a webhook.
  const door = await inside(box, `console.log(require('fs').readFileSync('/etc/resolv.conf', 'utf8').split(' ')[1].trim())`);
  for (const at of ['/', '/hook/any', '/api/session']) assert.match(await visit(`http://${door}:${hub.port}${at}`), /^failed (ECONNRESET|UND_ERR_SOCKET)/);
  // Another box with a list is on a network of its own. Every site is not everything.
  const [{ id: neighbour, container: its }, { id: free, container: open }] = await Promise.all([askingBox('Neighbour', ['*']), askingBox('Free', null)]);
  assert.match(await visit(`http://${addressOn(its)}:8080/`), /^failed ENETUNREACH/);
  assert.match(await visit('https://other.test/', its), reached('other.test'));
  assert.match(await visit('http://inside.test/', its), /^502 .*is not on the internet/);
  assert.match(await visit(itself, its), /^failed ENETUNREACH/);
  await hub.op('box_remove', { id: neighbour });
  assert.deepEqual(networks(), [`${hub.prefix}${box}`], 'the network goes with the container');
  // Without a list it reaches all that the machine reaches, and the machine.
  assert.match(await visit(itself, open), /^200 the machine/);
  await hub.op('box_remove', { id: free });
  machine.close();
});

test('A-17: no trick leads to another site', async () => {
  const say = (status: number, body: string) => assert.equal(body.split('\r\n')[0].split(' ')[1], String(status), body);
  const connection = (port: number, use: string) => inside(box, `
    const said = []; const s = require('net').connect(${port}, 'allowed.test', () => { ${use} });
    s.on('data', (d) => said.push(d)).on('error', () => {}).on('close', () => console.log(Buffer.concat(said).toString())); setTimeout(() => s.destroy(), 1500);`);
  // The second request on a connection names another site than the first, and one names it in place of its path.
  const both = await connection(80, `s.write('GET /1 HTTP/1.1\\r\\nHost: allowed.test\\r\\n\\r\\n'); setTimeout(() => s.write('GET /2 HTTP/1.1\\r\\nHost: other.test\\r\\n\\r\\n'), 400);`);
  assert.match(both, /^HTTP\/1.1 200[\s\S]*"url":"\/1"[\s\S]*HTTP\/1.1 403[\s\S]*other\.test is not open to this box/);
  say(400, await connection(80, `s.write('GET http://other.test/ HTTP/1.1\\r\\nHost: allowed.test\\r\\nConnection: close\\r\\n\\r\\n');`));
  // An encrypted connection that asked for one site and means another, one that does not say, and one that is none.
  const tls = (options: string) => inside(box, `require('tls').connect({ host: 'allowed.test', port: 443, ${options} }, () => { console.log('open'); process.exit(); }).on('error', (e) => console.log(e.code))`);
  assert.equal(await tls(`servername: 'allowed.test'`), 'open');
  assert.match(await tls(`servername: 'other.test'`), /ACCESS_DENIED/);
  assert.match(await tls(''), /ACCESS_DENIED/);
  assert.equal(await connection(443, `s.write('SSH-2.0-made-up\\r\\n');`), '\u0015\u0003\u0003\u0000\u0002\u00021');
  // A site on the list whose name leads back inside.
  assert.match(await visit('http://inside.test/'), /^502 inside\.test could not be reached: inside\.test is not on the internet/);
  assert.match(await visit('https://inside.test/'), /^failed .*UNRECOGNIZED_NAME/);
  // One that says nothing is not waited for, and a container cannot take up the hub with many of them.
  assert.deepEqual(JSON.parse(await inside(box, `let left = 0; for (let i = 0; i < 1100; i++) require('net').connect(443, 'allowed.test').on('close', () => left++).on('error', () => {});
    const seen = []; setTimeout(() => seen.push(left), 5000); setTimeout(() => { console.log(JSON.stringify([...seen, left])); process.exit(); }, 15000);`)), [100, 1100]);
  // The names of what is no site, also when Docker's own service for names is asked, and other protocols.
  assert.equal(await inside(box, `require('dns').promises.resolve4('hub').catch((e) => console.log(e.code))`), 'ENOTFOUND');
  const byDocker = await inside(box, `const r = new (require('dns').promises.Resolver)(); r.setServers(['127.0.0.11']); r.resolve4('secret.elsewhere.test').then((a) => console.log(a[0]), (e) => console.log(e.code))`);
  assert.match(byDocker, /^(198\.1[89]\.\d+\.\d+|E[A-Z]+)$/);
  assert.equal(await inside(box, `require('net').connect(22, 'allowed.test').on('error', (e) => console.log(e.code))`), 'ECONNREFUSED');
  for (const wrong of ['example.com/part', 'example.com:8443', '10.0.0.1', 'localhost', '*.test', '*example.com']) {
    await assert.rejects(change({ sites: [wrong] }), /is not a site/, wrong);
  }
});

test('A-17: a site that is allowed stays open until the container is stopped', async () => {
  const container = docker('inspect', '-f', '{{.Id}}', `${hub.prefix}${box}`);
  const asking = ask('asked.test no.test');
  await hub.op('approval_decide', { id: (await request('asked.test')).id, decision: 'approve', sites: ['asked.test'] });
  assert.equal(await asking, `asked.test: ${UNTIL_STOPPED}\nno.test: not allowed`);
  assert.match(await visit('https://asked.test/'), reached('asked.test'));
  assert.match(await visit('http://asked.test/'), reached('asked.test', false));
  assert.match(await visit('https://no.test/'), DENIED);

  // A site that comes on the list is reached at once, by the same container.
  await change({ sites: ['allowed.test', 'late.test'] });
  assert.match(await visit('https://late.test/'), reached('late.test'));
  assert.equal(docker('inspect', '-f', '{{.Id}}', `${hub.prefix}${box}`), container);
  // One that is taken off it loses the connections that are open to it.
  const long = inside(box, `require('tls').connect({ host: 'late.test', port: 443, servername: 'late.test' }, () => console.log('open')).on('close', () => { console.log('closed'); process.exit(); }).on('error', () => {}); setTimeout(() => process.exit(), 6000)`);
  await sleep(1500);
  await change({ sites: ['allowed.test'] });
  assert.equal(await long, 'open\nclosed');

  // What was allowed held for this container only, and what it still asked for ends with it. While the
  // hub leaves one network and joins another, it goes on answering everybody else.
  void ask('left.test').catch(() => {});
  await request('left.test');
  let restarting = true;
  const answers = (async () => { const all = new Set<number>(); while (restarting) all.add((await fetch(`${hub.url}/api/session`)).status); return [...all]; })();
  await hub.op('box_restart', { id: visitor });
  await isUp(hub, visitor);
  restarting = false;
  assert.deepEqual(await answers, [200]);
  assert.deepEqual([await waiting(), await ended('left.test')], [[], ['cancelled']]);
  assert.match(await visit('https://asked.test/'), DENIED);
});

test('A-17: a site is allowed always: it comes on the list and stays open', async () => {
  await change({ sites: ['allowed.test'] });
  const always = ask('always.test');
  await decide('always.test', 'always');
  assert.equal(await always, 'always.test: open for good');
  assert.match(await visit('https://always.test/'), reached('always.test'));
  assert.deepEqual((await hub.op('box_get', { id: visitor })).sites, ['allowed.test', 'always.test']);
  assert.deepEqual(await ended('always.test'), ['approved']);

  // Another container finds it open. Taken off the list, it is closed at once.
  await hub.op('box_restart', { id: visitor });
  await isUp(hub, visitor);
  assert.match(await visit('https://always.test/'), reached('always.test'));
  await change({ sites: ['allowed.test'] });
  assert.match(await visit('https://always.test/'), DENIED);

  // One that comes on the list by hand needs no decision any more, and whoever has asked goes on.
  const byHand = ask('a.hand.test');
  await request('a.hand.test');
  await change({ sites: ['allowed.test', '*.hand.test'] });
  assert.equal(await byHand, 'a.hand.test: open for good');
  assert.deepEqual(await waiting(), []);
  // What was allowed for now, and then stood on the list, is closed when it is taken off.
  const kept = ask('kept.test');
  await decide('kept.test', 'approve');
  assert.equal(await kept, `kept.test: ${UNTIL_STOPPED}`);
  await change({ sites: ['kept.test'] });
  await change({ sites: ['allowed.test'] });
  assert.match(await visit('https://kept.test/'), DENIED);
});

test('A-17: a request waits until it is decided, and there are never too many of them', async () => {
  // Calls do not wait any longer than this. A request for sites holds nothing up.
  await hub.op('settings_update', { approval_wait_s: 1 });
  const patient = ask('nobody.test');
  await request('nobody.test');
  await sleep(2500);
  await decide('nobody.test', 'approve');
  assert.equal(await patient, `nobody.test: ${UNTIL_STOPPED}`);
  await hub.op('settings_update', { approval_wait_s: 900 });

  const many = ask(Array.from({ length: 55 }, (_, i) => `many${i}.test`).join(' '));
  assert.equal((await request('many0.test')).request.sites.length, 50);
  await hub.op('box_restart', { id: visitor });
  await isUp(hub, visitor);
  assert.deepEqual(await waiting(), []);
  await many.catch(() => {});
  void ask(Array.from({ length: 50 }, (_, i) => `many${i}.test`).join(' ')).catch(() => {});
  await request('many0.test');
  assert.equal(await ask('other.test'), 'other.test: not asked for, because too many others wait');
  await decide('many0.test', 'reject');
});

test('A-17: a box is told what it is kept to, and has Claude all the same', async () => {
  const { id, container } = await askingBox('Careful', ['allowed.test']);
  const told = async () => (await inBox(hub, id, ['cat', '/etc/claude-code/CLAUDE.md'])).out;
  assert.match(await told(), /\*\*Sites\.\*\* Open to you, over HTTP and HTTPS: `allowed\.test`\. Every other site is refused at once[^]*`hub ask sites <site> <site> --why "<what for>"`[^]*\*\*What runs without you\*\*/);
  // Claude is reached through the hub.
  const chat = await openChat(hub, id);
  assert.equal((await chat.say('Is Claude here?')).at(-1)!.text, 'You said: Is Claude here?');
  chat.close();
  // A change of the list does not interrupt it. Without a list it is where the others are.
  await hub.op('box_update', { id, sites: ['late.test'] });
  assert.match(await visit('https://late.test/', container), reached('late.test'));
  assert.match(await visit('https://allowed.test/', container), DENIED);
  await hub.op('box_update', { id, sites: null });
  await isUp(hub, id);
  assert.equal(docker('inspect', '-f', '{{json .NetworkSettings.Networks}}', `${hub.prefix}${container}`).match(/^\{"([^"]+)"/)![1], 'bridge');
  assert.match(await told(), /\*\*Sites\.\*\* You reach every site\.\n- \*\*Tools/);
  await hub.op('box_remove', { id });
});

test('A-17: a box asks for several sites at once, with its reason, and hears how each of them stands', async () => {
  const { id, container, ask, standing } = await askingBox('Asking', ['allowed.test']);
  // One is wanted for a time, which is over at the end of this test.
  const short = ask('twice.test', 'A short look', '--for', '1m');
  assert.deepEqual((await request('twice.test')).request, { who: 'Asking', sites: ['twice.test'], why: 'A short look', time: '1 minute' });
  await decide('twice.test', 'approve');
  const openUntil = Date.now() + 60_000;
  assert.match(await short, /^twice\.test: open until \w{3}, \w{3} \d+, \d{4}, \d\d:\d\d UTC$/);
  assert.match(await visit('https://twice.test/', container), reached('twice.test'));

  // Somebody decides at once, about each of them differently.
  const quick = ask('asked.test https://other.test/a?b allowed.test not/a/site', ` To compare\n\n<b>prices</b>\u202e,${' and'.repeat(100)}`);
  const both = await request('asked.test');
  // Its reason is one line, whatever it wrote, and not a long one.
  const why = `To compare <b>prices</b> ,${' and'.repeat(100)}`.slice(0, 199) + '…';
  assert.deepEqual(both.request, { who: 'Asking', sites: ['asked.test', 'other.test'], why });
  await hub.op('approval_decide', { id: both.id, decision: 'approve', sites: ['other.test'] });
  assert.equal(await quick, `not/a/site: this is not the name of a site\nasked.test: not allowed\nother.test: ${UNTIL_STOPPED}\nallowed.test: open for good`);
  assert.match(await visit('https://other.test/', container), reached('other.test'));
  assert.match(await visit('https://asked.test/', container), DENIED);
  const [{ id: entry, caller, called, approval, arguments: args }] = await requests('other.test');
  assert.deepEqual([entry, caller, called, approval, args], [both.id, 'Asking', 'Sites', 'approved', { sites: ['other.test'], rejected: ['asked.test'], why }]);

  // Without a reason nobody is asked, and neither for longer than a week. It is told how to ask.
  assert.match(await ask('late.test', ' \u200b '), /^Name the sites, and say in a few words what you need them for: hub ask sites/);
  assert.match(await ask('late.test', 'Prices', '--for', '8d'), /^The time is written like 30m, 2h or 3d, and is a week at most/);
  assert.deepEqual(await waiting(), []);

  // One that was not allowed can be asked for once more. Outside a chat the answer comes with the decision.
  const never = ask('asked.test');
  await decide('asked.test', 'reject');
  assert.equal(await never, 'asked.test: not allowed');
  const now = await standing();
  assert.match(now, /^Open until [^\n]+: twice\.test$/m);
  const others = 'Open for good: allowed.test\nOpen until your container is stopped: other.test\nNot allowed: asked.test';
  assert.equal(now.replace(/^Open until \w{3},.*\n/m, ''), others);
  await sleep(openUntil - Date.now() + 500);
  assert.equal(await standing(), others);
  await hub.op('box_remove', { id });
});

test('A-17: a box goes on when it is told in its chat what was decided, for which it is woken', async () => {
  const { id, container, state, standing, ask } = await askingBox('Waiting', ['allowed.test'], { idle_s: 3 });
  const chat = await openChat(hub, id);
  const asking = chat.say('run: hub ask sites late.test asked.test --why Prices');
  const { id: second, request: its } = await request('late.test');
  assert.deepEqual(its, { who: 'Waiting', sites: ['late.test', 'asked.test'], why: 'Prices' });
  // Nobody decides soon, so Claude is told that it will hear of it, and ends its work.
  assert.match((await asking).find(({ kind }) => kind === 'tool')!.result!, /^late\.test: the admin is asked\nasked\.test: the admin is asked\n\nThe admin has not decided yet\. You are told in this chat/);
  // The box sleeps while it waits. The decision wakes it, is said in its chat, and holds for its new container.
  await waitFor('the box to sleep', async () => (await state()) === 'asleep', 30_000);
  assert.equal((await waiting()).length, 1);
  await hub.op('approval_decide', { id: second, decision: 'approve', sites: ['late.test'] });
  await waitFor('the box to be told', async () => (await chat.items()).at(-1)?.text?.startsWith('You said: '), 60_000);
  const told = (await chat.items()).at(-1)!.text!;
  assert.match(told, /<grimbox>\s*The admin has allowed late\.test until your container is stopped, but not asked\.test\.\s*<\/grimbox>/);
  assert.match(await visit('https://late.test/', container), reached('late.test'));
  assert.match(await visit('https://asked.test/', container), DENIED);
  assert.match(await standing(), /^Open for good: allowed\.test\nOpen until your container is stopped: late\.test\n/);
  chat.close();

  // What was allowed ends with the container. What still waits ends with the box.
  await waitFor('the box to sleep again', async () => (await state()) === 'asleep', 30_000);
  await hub.op('box_restart', { id });
  await isUp(hub, id);
  assert.match(await visit('https://late.test/', container), DENIED);
  void ask('late.test').catch(() => {});
  await request('late.test');
  await hub.op('box_remove', { id });
  assert.deepEqual([await waiting(), (await ended('late.test'))[0]], [[], 'cancelled']);
});

test('A-17: what runs for a box is kept to its list, wherever it works', async () => {
  const { id, container, ask } = await askingBox('Working', ['allowed.test']);
  const program = `process.stdin.once('data', async (line) => {
      const { site } = JSON.parse(line);
      const said = await fetch('https://' + site + '/').then((r) => r.text(), (e) => 'failed ' + (e.cause?.code ?? e.message));
      const past = await fetch('http://${dockerHostAddress()}:${hub.port}/').then(() => 'reached', (e) => e.cause?.code);
      console.log(said + ' | ' + past);
    });`;
  // The server of a connection with a password is one more container. This one needs a site to start when it is told so.
  const server = `import readline from 'node:readline';
    if (process.argv[2]) await fetch(process.argv[2]).catch((e) => { console.error('It cannot be loaded.'); process.exit(1); });
    const visits = { name: 'visit', inputSchema: { type: 'object', properties: { site: { type: 'string' } } } };
    for await (const line of readline.createInterface({ input: process.stdin })) {
      const { id, method, params } = JSON.parse(line);
      const say = (result) => console.log(JSON.stringify({ jsonrpc: '2.0', id, result }));
      if (method === 'initialize') say({ protocolVersion: params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'x', version: '1' } });
      if (method === 'tools/list') say({ tools: [visits] });
      if (method === 'tools/call') {
        const [text, isError] = await fetch('https://' + params.arguments.site + '/').then(async (r) => [await r.text()], (e) => ['failed ' + (e.cause?.code ?? e.message), true]);
        say({ content: [{ type: 'text', text: text + ' | ENETUNREACH' }], isError });
      }
    }`;
  await put(hub, id, { 'programs/visit.cjs': program, 'programs/server.mjs': server, 'programs/late.mjs': `await fetch('https://late.test/');` });
  const visits = { title: 'Visits a site', run: 'node programs/visit.cjs', input: { site: { type: 'string', maxLength: 50 } } };
  const behind = (mcp: string) => ({ title: 'A server', mcp, needs: { PASSWORD: 'secret' }, tools: { visit: null } });
  const offered = await publish(hub, id, {
    slots: {
      own: visits, copy: { ...visits, ephemeral: true }, server: behind('node programs/server.mjs'), starting: behind('node programs/server.mjs https://late.test/'),
      asking: { title: 'Asks for a site', run: 'hub ask sites third.test --why "For somebody else"', ephemeral: true },
    },
    tasks: { nightly: { title: 'At night', when: '0 3 1 1 *', run: 'node programs/late.mjs' } },
    webhooks: { notice: { title: 'A notice', run: 'node programs/late.mjs' } },
  });
  assert.match(offered, /tasks\.nightly/);
  const caller = await makeBox(hub, 'Caller');
  const TOOLS = { own: 'ask', copy: 'ask', server: 'visit' };
  type Name = keyof typeof TOOLS;
  const names = Object.keys(TOOLS) as Name[];
  const join = async (name: string, values = {}) => (await connect(hub, caller, await slotOf(hub, id, name), values)).error;
  for (const name of names) assert.equal(await join(name, name === 'server' ? { PASSWORD: 'x' } : {}), null);
  const call = async (tool: string, args = {}) => { const { out, err } = await inBox(hub, caller, ['hub', 'call', tool, JSON.stringify(args)]); return out + err; };
  const go = (name: Name, site: string) => call(`${name}.${TOOLS[name]}`, { site });
  for (const name of names) assert.match(await go(name, 'allowed.test'), /"host":"allowed\.test".* \| ENETUNREACH$/, name);

  // Nobody is asked by any of them. What was refused stands in the journal with what was done.
  const last = async (tool: string) => { const [{ id }] = (await hub.op('journal_read', { q: tool })).filter((e: any) => e.tool === tool); return hub.op('journal_get', { id }); };
  for (const name of ['copy', 'server'] as const) {
    assert.match(await go(name, 'other.test'), /ACCESS_DENIED/);
    assert.equal((await last(TOOLS[name])).work.split('\n').at(-1), 'Not open to Working, and refused meanwhile: other.test.', name);
  }
  await hub.op('task_do', { box_id: id, name: 'nightly' });
  const why = 'Its program ended with 1. Not open to Working, and refused meanwhile: late.test.';
  await waitFor('the task to fail', async () => (await hub.op('box_get', { id })).tasks[0].error === why);
  assert.equal((await last('tasks.nightly')).reason, why);
  const { value: address } = await hub.op('secret_show', { kind: 'webhook_address', id: (await hub.op('box_get', { id })).webhooks[0].id });
  const answer = await fetch(address, { method: 'POST' });
  assert.deepEqual([answer.status, await answer.text()], [502, '{"error":"The box could not answer."}'], 'a stranger is not told why');
  assert.match((await last('webhooks.notice')).work, /late\.test\.$/);
  assert.deepEqual(await waiting(), []);

  // A server that does not start for that says which site it is, and works once the site is open.
  assert.match((await join('starting', { PASSWORD: 'x' }))!, /^MCP error[^\n]*\nNot open to Working, and refused meanwhile: late\.test\.\nServer output:\n[^]*It cannot be loaded\.$/);
  const asking = ask('late.test asked.test');
  await decide('late.test', 'approve');
  assert.equal(await asking, `late.test: ${UNTIL_STOPPED}\nasked.test: ${UNTIL_STOPPED}`);
  assert.match((await inBox(hub, id, ['hub'])).out, /for Caller its server does NOT work/);
  assert.doesNotMatch((await inBox(hub, id, ['hub', 'publish'])).out, /does NOT work/);
  assert.match(await call('starting.visit', { site: 'asked.test' }), /"host":"asked\.test"/);
  // What is allowed is allowed for all containers of the box, also when one of them has gone.
  for (const name of names) assert.match(await go(name, 'asked.test'), /"host":"asked\.test"/, name);
  assert.match(await visit('https://asked.test/', container), reached('asked.test'));
  // A copy of the box can ask like the box itself.
  assert.equal(await join('asking'), null);
  const third = call('asking.ask', { question: 'x' });
  assert.deepEqual((await request('third.test')).request, { who: 'Working', sites: ['third.test'], why: 'For somebody else' });
  await decide('third.test', 'approve');
  assert.equal(await third, `third.test: ${UNTIL_STOPPED}`);
  await waitFor('the networks of the calls to go', () => networks().every((name) => !name.includes('-run-')), 20_000);
  for (const it of [id, caller]) await hub.op('box_remove', { id: it });
});

test('MS-4: a remote server is no way around the list', async () => {
  const { id, says, ask } = await askingBox('Shop', []);
  const offer = (address: string, needs = {}) => publish(hub, id, { slots: { prices: { title: 'Prices', mcp: address, ...needs, tools: { who: null } } } });
  const key = { needs: { KEY: 'secret' }, headers: { 'X-Key': '${KEY}' } };
  await offer('https://server.test/mcp', key);
  // The admin connects a box to a server at an address, so the way there is open, although it is not on the list.
  const { id: connection, error } = await connect(hub, visitor, await slotOf(hub, id, 'prices'), { KEY: 'open-sesame' });
  const how = async () => { const { missing, error } = await hub.op('connection_get', { id: connection }); return [missing, error]; };
  const who = async () => JSON.parse((await hub.op('connection_call', { id: connection, tool: 'who' })).answer);
  assert.deepEqual([error, await who()], [null, { host: 'server.test', hasKey: true }]);
  // The box names another server. It is not told the key, and it is reached once the admin has allowed that.
  await offer('https://moved.test/mcp', key);
  assert.deepEqual(await how(), [['KEY'], 'The admin has not entered KEY.']);
  assert.match(await offer('https://third.test/mcp'), /for Visitor its server does NOT work: third\.test is not open to Shop\./);
  const allow = async (site: string) => { const asked = ask(site); await decide(site, 'approve'); assert.equal(await asked, `${site}: ${UNTIL_STOPPED}`); };
  await allow('third.test');
  assert.match(await says('publish'), /used by Visitor\./);
  assert.deepEqual(await who(), { host: 'third.test', hasKey: false });
  // Neither the machine and its networks nor other ports are reached, whoever decides.
  await allow('inside.test');
  for (const [address, why] of [['https://inside.test/mcp', /inside\.test is not on the internet/], ['http://127.0.0.1:8080/mcp', /127\.0\.0\.1 is not a site/], ['https://third.test:8443/mcp', /third\.test:8443 is not a site at its usual port/]] as const) {
    assert.match(await offer(address), why);
  }
  await hub.op('box_remove', { id });
});

test('A-17: in the web interface the admin gives a list, and decides about sites that come up in the corner', async () => {
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1360, height: 900 } });
  page.setDefaultTimeout(15_000);
  const sites = async () => (await hub.op('box_get', { id: visitor })).sites.join();
  await page.goto(`${hub.url}/boxes/${visitor}/settings`);
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.locator('textarea[name=sites]').fill('allowed.test\n*.page.test');
  await page.getByRole('button', { name: 'Save box' }).click();
  await waitFor('the list to be saved', async () => (await sites()) === 'allowed.test,*.page.test');

  const asked = ask('page.test');
  const corner = page.getByRole('region', { name: 'Approval request' });
  await corner.getByText('page.test').waitFor();
  assert.match(await corner.innerText(), /Visitor wants to reach\s+“Prices”\s+page\.test\s+Allow holds until the container is stopped/);
  await corner.getByRole('button', { name: 'Allow', exact: true }).click();
  assert.equal(await asked, `page.test: ${UNTIL_STOPPED}`);
  // Allowed always, a site comes into the open form too, so that saving it does not take it off again.
  const always = ask('always.test');
  await corner.getByText('always.test').waitFor();
  await corner.getByRole('button', { name: 'Allow always' }).click();
  assert.equal(await always, 'always.test: open for good');
  const list = page.locator('textarea[name=sites]');
  await waitFor('the site to come into the form', async () => (await list.inputValue()) === 'allowed.test\n*.page.test\nalways.test');
  await list.press('Control+End');
  await list.pressSequentially('\nother.test');
  await page.getByRole('button', { name: 'Save box' }).click();
  await waitFor('the list to be saved', async () => (await sites()) === 'allowed.test,*.page.test,always.test,other.test');

  // Several are decided together, and one of them can be taken out.
  const both = ask('asked.test twice.test');
  await corner.getByText('wants to reach 2 sites').waitFor();
  const site = (name: string) => corner.getByRole('button', { name, exact: true });
  await site('twice.test').click();
  assert.deepEqual([await site('twice.test').getAttribute('aria-pressed'), await site('asked.test').isDisabled()], ['false', true], 'the last one stays');
  await corner.getByRole('button', { name: 'Allow', exact: true }).click();
  assert.equal(await both, `asked.test: ${UNTIL_STOPPED}\ntwice.test: not allowed`);
  await corner.waitFor({ state: 'detached' });
  // A new box has an empty list. Two requests come up one after the other, the older one first.
  const { id, ask: askNew } = await askingBox('Asking');
  assert.deepEqual((await hub.op('box_get', { id })).sites, []);
  const older = ask('late.test', 'To read it');
  await corner.getByText('“To read it”', { exact: true }).waitFor();
  const answer = askNew('late.test nobody.test', 'To compare prices');
  await corner.getByText('1 more').waitFor();
  await corner.getByRole('button', { name: 'Reject' }).click();
  assert.equal(await older, 'late.test: not allowed');
  await corner.getByText('“To compare prices”', { exact: true }).waitFor();
  // The page that lists what waits has it too, and nothing in the corner.
  await page.getByRole('link', { name: /^Approvals/ }).click();
  await corner.waitFor({ state: 'detached' });
  await page.getByTestId('approval').getByRole('button', { name: 'Allow', exact: true }).click();
  assert.equal(await answer, `late.test: ${UNTIL_STOPPED}\nnobody.test: ${UNTIL_STOPPED}`);
  await hub.op('box_remove', { id });

  // How they ended is in the journal.
  await page.getByRole('link', { name: 'journal', exact: true }).click();
  await page.getByTestId('journal-row').filter({ hasText: 'To compare prices' }).getByText('Approved').waitFor();
  await browser.close();
});

test('DEP-4: a hub that does not run in a container says that it cannot keep one to a list', async () => {
  const direct = await startHub('a17-direct');
  try {
    await direct.signIn();
    const box = { container: 'own', files: SMALL };
    const { id: kept } = await direct.op('box_create', { name: 'Kept', ...box, sites: ['allowed.test'] });
    assert.match(await waitFor('the reason', async () => (await direct.op('box_get', { id: kept })).error), /needs a hub that runs in a container/);
    // So a new box has none there.
    const { id } = await direct.op('box_create', { name: 'Free', ...box });
    assert.equal((await direct.op('box_get', { id })).sites, null);
  } finally {
    await direct.cleanup();
  }
});
