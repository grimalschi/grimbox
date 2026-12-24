// A-24 Sites: containers that are kept to a list of sites, and approval for others. The hub runs in a
// container itself. The internet is a Docker network with one stand-in for all its sites.
import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import http from 'node:http';
import type net from 'node:net';
import { promisify } from 'node:util';
import { chromium } from 'playwright';
import { PASSWORD, startHub, madeUpInternet, setupNotes, setupFunction, mcpClient, textOf, exampleFiles, waitFor, sleep, docker, dockerHostAddress, approvalAddresses, buildInterface } from './helpers.ts';

const prefix = `${process.env.GRIMBOX_DOCKER_PREFIX ?? 'grimbox-test-'}a24-`;
const home = `${prefix}home`;
const SITES = ['allowed.test', 'other.test', 'typed.test', 'late.test', 'a.wild.test', 'wild.test', 'asked.test', 'twice.test', 'no.test', 'nobody.test', 'left.test', 'auto.test', 'deny.test', 'server.test', 'page.test',
  'always-clicked.test', 'always-by-address.test', 'always.test', 'kept.test', 'a.hand.test'];
let internet: ReturnType<typeof madeUpInternet>;
let hub: Awaited<ReturnType<typeof startHub>>;
let visitor: number;

before(async () => {
  buildInterface();
  internet = madeUpInternet('a24', SITES);
  docker('network', 'create', home);
  // A name of the internet that leads to where the hub is at home.
  docker('network', 'connect', '--alias', 'inside.test', home, internet.site);
  hub = await startHub('a24', { network: internet.network });
  docker('network', 'connect', home, `${hub.prefix}hub`);
  await hub.signIn();
  visitor = await setupFunction(hub, 'visitor', [], { idle_s: 600, sites: ['allowed.test', '*.wild.test', ' https://Typed.test/ ', 'inside.test'], sites_approval: false });
});
after(async () => {
  await hub?.stop();
  if (hub) assert.deepEqual(networks(), [], 'a hub that stops leaves no networks');
  await hub?.cleanup();
  try { internet.remove(); docker('network', 'rm', home); } catch { /* It did not get that far. */ }
});

// What a program in a container gets from an address: the answer, or why there is none.
const VISIT = `fetch(process.argv[1], { signal: AbortSignal.timeout(20000) }).then(async (r) => r.status + ' ' + await r.text(), (e) => 'failed ' + (e.cause?.code ?? e.cause?.message ?? e.message)).then(console.log)`;
const inside = async (container: string, script: string, ...args: string[]): Promise<string> =>
  (await promisify(execFile)('docker', ['exec', '-e', 'NODE_TLS_REJECT_UNAUTHORIZED=0', `${hub.prefix}${container}`, 'node', '-e', script, ...args])).stdout.trim();
const visit = (url: string, container = `fn-${visitor}`) => inside(container, VISIT, url);
const reached = (name: string, encrypted = true) => new RegExp(`^200 \\{"encrypted":${encrypted}(?:,"name":"${name}")?,"host":"${name}"`);
const DENIED = /^failed .*ACCESS_DENIED/;

// The address of a container on the network that it has to itself, and all such networks.
const addressOn = (container: string) => docker('inspect', '-f', `{{(index .NetworkSettings.Networks "${hub.prefix}${container}").IPAddress}}`, `${hub.prefix}${container}`);
const networks = () => docker('network', 'ls', '--filter', `label=grimbox.hub=${hub.prefix}`, '--format', '{{.Name}}').split('\n').filter(Boolean).sort();

const waiting = async () => (await hub.op('approval_list')).waiting;
const request = (name: string) => waitFor(`a request for ${name}`, async () => (await waiting()).find((a: any) => a.request.arguments.sites.includes(name)));
const ended = async (name: string) => (await hub.op('approval_list')).ended.filter((a: any) => a.request.arguments.sites.includes(name)).map((a: any) => a.status);
const decide = async (name: string, decision: 'approve' | 'always' | 'reject') => hub.op('approval_decide', { id: (await request(name)).id, decision });

test('A-24: a container reaches the sites on its list and nothing else', async () => {
  assert.deepEqual((await hub.op('function_get', { id: visitor })).sites, ['allowed.test', '*.wild.test', 'typed.test', 'inside.test']);
  for (const name of ['allowed.test', 'typed.test', 'a.wild.test']) assert.match(await visit(`https://${name}/a?b=c`), reached(name));
  assert.match(await visit('http://allowed.test/plain'), reached('allowed.test', false));
  for (const name of ['other.test', 'wild.test', 'no-such-site.test']) assert.match(await visit(`https://${name}/`), DENIED);
  assert.equal(await visit('http://other.test/'), '403 other.test is not on the list of sites that this container reaches.');
  assert.deepEqual(await waiting(), [], 'nobody is asked');

  // Not past the hub either: neither to an address, nor to the machine and what is on its networks.
  const machine = http.createServer((_, res) => res.end('the machine')).listen(0, '0.0.0.0');
  await waitFor('the machine to listen', () => machine.listening);
  const addresses = [
    `http://${docker('inspect', '-f', `{{(index .NetworkSettings.Networks "${internet.network}").IPAddress}}`, internet.site)}/`,
    `http://${dockerHostAddress()}:${(machine.address() as net.AddressInfo).port}/`,
  ];
  for (const address of addresses) assert.match(await visit(address), /^failed ENETUNREACH/);
  // Of the hub it finds the door and nothing else: neither its interface nor, through it, another function.
  const door = await inside(`fn-${visitor}`, `console.log(require('fs').readFileSync('/etc/resolv.conf', 'utf8').split(' ')[1].trim())`);
  const free = await setupFunction(hub, 'free', [], { idle_s: 600 });
  for (const at of ['/', '/fn/free/', '/api/session']) assert.match(await visit(`http://${door}:${hub.port}${at}`), /^failed (ECONNRESET|UND_ERR_SOCKET)/);
  // Another container with a list is on a network of its own.
  const neighbour = await setupFunction(hub, 'neighbour', [], { idle_s: 600, sites: ['*'] });
  assert.match(await visit(`http://${addressOn(`fn-${neighbour}`)}:8080/`), /^failed ENETUNREACH/);
  assert.match(await visit('https://other.test/', `fn-${neighbour}`), reached('other.test'));
  assert.match(await visit('http://inside.test/', `fn-${neighbour}`), /^502 .*is not on the internet/);
  assert.match(await visit(addresses[1], `fn-${neighbour}`), /^failed ENETUNREACH/);
  await hub.op('function_remove', { id: neighbour });
  assert.deepEqual(networks(), [`${hub.prefix}fn-${visitor}`], 'the network goes with the container');
  // A function without a list reaches all of it, and both are reached at their addresses.
  assert.match(await visit('https://other.test/', `fn-${free}`), reached('other.test'));
  for (const address of addresses) assert.match(await visit(address, `fn-${free}`), /^200/);
  machine.close();
  for (const name of ['visitor', 'free']) assert.equal((await fetch(`${hub.url}/fn/${name}/`)).status, 200);
});

test('A-24: no trick leads to another site', async () => {
  const say = (status: number, body: string) => assert.equal(body.split('\r\n')[0].split(' ')[1], String(status), body);
  const connection = (port: number, use: string) => inside(`fn-${visitor}`, `
    const said = []; const s = require('net').connect(${port}, 'allowed.test', () => { ${use} });
    s.on('data', (d) => said.push(d)).on('error', () => {}).on('close', () => console.log(Buffer.concat(said).toString())); setTimeout(() => s.destroy(), 1500);`);
  // The second request on a connection names another site than the first, and one names it in place of its path.
  const both = await connection(80, `s.write('GET /1 HTTP/1.1\\r\\nHost: allowed.test\\r\\n\\r\\n'); setTimeout(() => s.write('GET /2 HTTP/1.1\\r\\nHost: other.test\\r\\n\\r\\n'), 400);`);
  assert.match(both, /^HTTP\/1.1 200[\s\S]*"url":"\/1"[\s\S]*HTTP\/1.1 403[\s\S]*other\.test is not on the list/);
  say(400, await connection(80, `s.write('GET http://other.test/ HTTP/1.1\\r\\nHost: allowed.test\\r\\nConnection: close\\r\\n\\r\\n');`));
  // An encrypted connection that asked for one site and means another, one that does not say, and one that is none.
  const tls = (options: string) => inside(`fn-${visitor}`, `require('tls').connect({ host: 'allowed.test', port: 443, ${options} }, () => { console.log('open'); process.exit(); }).on('error', (e) => console.log(e.code))`);
  assert.equal(await tls(`servername: 'allowed.test'`), 'open');
  assert.match(await tls(`servername: 'other.test'`), /ACCESS_DENIED/);
  assert.match(await tls(''), /ACCESS_DENIED/);
  assert.equal(await connection(443, `s.write('SSH-2.0-made-up\\r\\n');`), '\u0015\u0003\u0003\u0000\u0002\u00021');
  // A site on the list whose name leads back inside.
  assert.match(await visit('http://inside.test/'), /^502 inside\.test could not be reached: inside\.test is not on the internet/);
  assert.match(await visit('https://inside.test/'), /^failed .*UNRECOGNIZED_NAME/);
  // One that says nothing is not waited for, and a container cannot take up the hub with many of them.
  assert.deepEqual(JSON.parse(await inside(`fn-${visitor}`, `let left = 0; for (let i = 0; i < 1100; i++) require('net').connect(443, 'allowed.test').on('close', () => left++).on('error', () => {});
    const seen = []; setTimeout(() => seen.push(left), 5000); setTimeout(() => { console.log(JSON.stringify([...seen, left])); process.exit(); }, 12500);`)), [100, 1100]);
  // The names of what is no site, also when Docker's own service for names is asked, and other protocols.
  assert.equal(await inside(`fn-${visitor}`, `require('dns').promises.resolve4('hub').catch((e) => console.log(e.code))`), 'ENOTFOUND');
  const byDocker = await inside(`fn-${visitor}`, `const r = new (require('dns').promises.Resolver)(); r.setServers(['127.0.0.11']); r.resolve4('secret.elsewhere.test').then((a) => console.log(a[0]), (e) => console.log(e.code))`);
  assert.match(byDocker, /^(198\.1[89]\.\d+\.\d+|ENOTFOUND|ESERVFAIL)$/);
  assert.equal(await inside(`fn-${visitor}`, `require('net').connect(22, 'allowed.test').on('error', (e) => console.log(e.code))`), 'ECONNREFUSED');
  for (const wrong of ['example.com/part', 'example.com:8443', '10.0.0.1', 'localhost', '*.test', '*example.com']) {
    await assert.rejects(hub.op('function_update', { id: visitor, sites: [wrong] }), /is not a site/, wrong);
  }
});

test('A-24: another site waits for approval and stays open until the container is stopped', async () => {
  const container = docker('inspect', '-f', '{{.Id}}', `${hub.prefix}fn-${visitor}`);
  await hub.op('function_update', { id: visitor, sites_approval: true });
  const visits = Promise.all([visit('https://asked.test/'), visit('http://asked.test/')]);
  const asked = await request('asked.test');
  assert.deepEqual(asked.request, { endpoint: '', key: 'Function: visitor', connection: '', tool: 'reach_sites', arguments: { sites: ['asked.test'] } });
  // Two that want the same make one request. The page at its address says what it is about.
  await sleep(700);
  assert.equal((await waiting()).length, 1);
  const { approve_url } = await approvalAddresses(hub, asked.id);
  const page = await (await fetch(approve_url, { headers: { Accept: 'text/html' } })).text();
  assert.match(page, /Allow this site\?[\s\S]*asked\.test[\s\S]*Function: visitor[\s\S]*>Allow<[\s\S]*>Allow always</);
  assert.deepEqual(await (await fetch(approve_url, { method: 'POST' })).json(), { status: 'approved' });
  assert.match((await visits)[0], reached('asked.test'));
  assert.match((await visits)[1], reached('asked.test', false));
  assert.match(await visit('https://asked.test/'), reached('asked.test'));

  // What was rejected is refused at once from then on.
  const no = visit('https://no.test/');
  await decide('no.test', 'reject');
  assert.match(await no, DENIED);
  assert.equal(await visit('http://no.test/'), '403 no.test was asked for and not approved.');
  assert.deepEqual([await waiting(), await ended('no.test'), await ended('asked.test')], [[], ['rejected'], ['approved']]);

  // A program that gives up leaves the request waiting, and finds it decided when it comes again.
  assert.match(await inside(`fn-${visitor}`, `fetch('https://twice.test/', { signal: AbortSignal.timeout(500) }).catch((e) => console.log(e.name))`), /TimeoutError/);
  await decide('twice.test', 'approve');
  assert.match(await visit('https://twice.test/'), reached('twice.test'));

  // A site that comes on the list is reached at once, by the same container.
  await hub.op('function_update', { id: visitor, sites: ['allowed.test', 'late.test'] });
  assert.match(await visit('https://late.test/'), reached('late.test'));
  assert.equal(docker('inspect', '-f', '{{.Id}}', `${hub.prefix}fn-${visitor}`), container);
  // One that is taken off it loses the connections that are open to it.
  const long = inside(`fn-${visitor}`, `require('tls').connect({ host: 'late.test', port: 443, servername: 'late.test' }, () => console.log('open')).on('close', () => { console.log('closed'); process.exit(); }).on('error', () => {}); setTimeout(() => process.exit(), 6000)`);
  await sleep(1500);
  await hub.op('function_update', { id: visitor, sites: ['allowed.test'] });
  assert.equal(await long, 'open\nclosed');

  // What was approved held for this container only, and what it still asked for ends with it. While the
  // hub leaves one network and joins another, it goes on answering everybody else.
  void visit('https://left.test/').catch(() => {});
  await request('left.test');
  let restarting = true;
  const answers = (async () => { const all = new Set<number>(); while (restarting) all.add((await fetch(`${hub.url}/api/session`)).status); return [...all]; })();
  await hub.op('function_restart', { id: visitor });
  restarting = false;
  assert.deepEqual(await answers, [200]);
  assert.deepEqual([await waiting(), await ended('left.test')], [[], ['cancelled']]);
  const again = visit('https://asked.test/');
  await decide('asked.test', 'approve');
  assert.match(await again, reached('asked.test'));
});

test('A-24: a site is allowed always: it comes on the list and stays open', async () => {
  const sites = async () => (await hub.op('function_get', { id: visitor })).sites;
  await hub.op('function_update', { id: visitor, sites: ['allowed.test'] });
  const clicked = visit('https://always-clicked.test/');
  await decide('always-clicked.test', 'always');
  assert.match(await clicked, reached('always-clicked.test'));

  // The same through an address: the page has both buttons, and a program sends a POST.
  const byAddress = visit('https://always-by-address.test/');
  const { approve_url } = await approvalAddresses(hub, (await request('always-by-address.test')).id);
  assert.match(await (await fetch(`${approve_url}/always`, { headers: { Accept: 'text/html' } })).text(), /Allow this site\?/);
  assert.equal((await waiting()).length, 1, 'looking at it decides nothing');
  assert.deepEqual(await (await fetch(`${approve_url}/always`, { method: 'POST' })).json(), { status: 'approved' });
  assert.match(await byAddress, reached('always-by-address.test'));
  assert.deepEqual(await sites(), ['allowed.test', 'always-clicked.test', 'always-by-address.test']);
  assert.deepEqual(await ended('always-clicked.test'), ['approved']);

  // Another container finds both open. Taken off the list, a site is closed at once, and asked for again.
  await hub.op('function_restart', { id: visitor });
  for (const name of ['always-clicked.test', 'always-by-address.test']) assert.match(await visit(`https://${name}/`), reached(name));
  await hub.op('function_update', { id: visitor, sites: ['allowed.test'] });
  const again = visit('https://always-clicked.test/');
  await decide('always-clicked.test', 'reject');
  assert.match(await again, DENIED);

  // One that comes on the list by hand needs no decision any more, and the program that waits goes on.
  const byHand = visit('https://a.hand.test/');
  await request('a.hand.test');
  await hub.op('function_update', { id: visitor, sites: ['allowed.test', '*.hand.test'] });
  assert.match(await byHand, reached('a.hand.test'));
  assert.deepEqual(await waiting(), []);
  // What was allowed for now, and then stood on the list, is closed when it is taken off.
  const kept = visit('https://kept.test/');
  await decide('kept.test', 'approve');
  assert.match(await kept, reached('kept.test'));
  await hub.op('function_update', { id: visitor, sites: ['kept.test'] });
  await hub.op('function_update', { id: visitor, sites: ['allowed.test'], sites_approval: true });
  const closed = visit('https://kept.test/');
  await decide('kept.test', 'reject');
  assert.match(await closed, DENIED);
});

test('A-24: a request that nobody decides ends, and there are never too many of them', async () => {
  await hub.op('settings_update', { approval_wait_s: 2 });
  assert.match(await visit('https://nobody.test/'), DENIED);
  assert.equal(await visit('http://nobody.test/'), '403 nobody.test was asked for, and nobody approved it in time.');
  assert.deepEqual(await ended('nobody.test'), ['timed out', 'timed out'], 'the second attempt asked again');
  await hub.op('settings_update', { approval_wait_s: 900 });

  const many = inside(`fn-${visitor}`, `Promise.all(Array.from({ length: 55 }, (_, i) => fetch('http://many' + i + '.test/', { signal: AbortSignal.timeout(6000) }).then((r) => r.text(), () => ''))).then((all) => console.log(all.filter((t) => t.includes('too many')).length))`);
  await waitFor('the requests', async () => (await waiting()).length === 50);
  assert.equal(await many, '5');
  await hub.op('function_restart', { id: visitor });
  assert.deepEqual(await waiting(), []);
});

test('A-24: an approval function decides about sites as it does about calls', async () => {
  const approver = await setupFunction(hub, 'approver', [], { idle_s: 600 });
  await hub.op('function_update', { id: visitor, approval_function_id: approver, sites_approval: true });
  assert.match(await visit('https://auto.test/'), reached('auto.test'));
  assert.match(await visit('https://deny.test/'), DENIED);
  assert.match(await visit('https://always.test/'), reached('always.test'));
  assert.ok((await hub.op('function_get', { id: visitor })).sites.includes('always.test'));
  const events = async (file: string) => (await inside(`fn-${approver}`, `console.log(require('fs').readFileSync('/data/${file}.jsonl', 'utf8'))`)).split('\n').map((l) => JSON.parse(l));
  const { id, headers, path: _, method, approve_url, always_url, reject_url, expires_at, ...told } = (await events('events'))[0];
  assert.deepEqual(told, { endpoint: '', key: 'Function: visitor', connection: '', tool: 'reach_sites', arguments: { sites: ['auto.test'] } });
  assert.match(approve_url, /\/approval\/[\w-]+$/);
  assert.equal(always_url, `${approve_url}/always`);
  assert.deepEqual(await waitFor('the function to be told of both ends', async () => { const all = await events('ended').catch(() => []); return all.length === 3 && all.map((e) => e.status); }), ['approved', 'rejected', 'approved']);

  // What an agent asks for at once is one request for the function as well, and it decides about all of it.
  const { id: agent, ask } = await askingAgent('Asking', ['allowed.test'], approver);
  assert.equal(await ask('auto.test deny.test'), 'auto.test: open\ndeny.test: open');
  assert.deepEqual((await events('events')).filter((e) => e.key === 'Agent: Asking').map((e) => e.arguments), [{ sites: ['auto.test', 'deny.test'], why: 'Prices' }]);
  await hub.op('agent_remove', { id: agent });

  assert.deepEqual((await hub.op('function_get', { id: approver })).approves_for, ['visitor']);
  await assert.rejects(hub.op('function_remove', { id: approver }), /decides approvals for visitor/);
  await assert.rejects(hub.op('function_update', { id: approver, approval_function_id: approver }), /cannot decide about itself/);
  await hub.op('function_update', { id: visitor, approval_function_id: null });
});

test('A-24: the server of a connection is kept to a list too', async () => {
  const s = await setupNotes(hub, { idle_s: 600 });
  const client = await mcpClient(s.endpointUrl, s.key);
  const add = async () => assert.match(textOf(await client.callTool({ name: 'notes_add_note', arguments: { text: 'a' } })), /Saved note/);
  await add();
  const server = `conn-${s.connectionId}`;
  await hub.op('connection_update', { id: s.connectionId, sites: ['allowed.test'] });
  assert.equal((await hub.op('connection_get', { id: s.connectionId })).state, 'asleep', 'it is on another network from now on');
  await add();
  assert.match(await visit('https://allowed.test/', server), reached('allowed.test'));
  const asked = visit('https://server.test/', server);
  assert.equal((await request('server.test')).request.key, 'Connection: notes');
  await decide('server.test', 'approve');
  assert.match(await asked, reached('server.test'));

  // The list can hold from the first start on.
  const kept = await hub.op('connection_create', { name: 'kept', server_id: s.serverId, sites: ['other.test'], sites_approval: false });
  assert.equal(kept.error, null);
  assert.match(await visit('https://other.test/', `conn-${kept.id}`), reached('other.test'));
  assert.match(await visit('https://allowed.test/', `conn-${kept.id}`), DENIED);

  const copy = await hub.op('connection_duplicate', { id: s.connectionId, name: 'copy' });
  assert.deepEqual((await hub.op('connection_get', { id: copy.id })).sites, ['allowed.test']);
  const remote = await hub.op('server_create', { name: 'remote', kind: 'remote', url: 'http://127.0.0.1:1/mcp' });
  const far = await hub.op('connection_create', { name: 'far', server_id: remote.id });
  await assert.rejects(hub.op('connection_update', { id: far.id, sites: [] }), /no container to keep to a list/);
  await assert.rejects(hub.op('connection_create', { name: 'farther', server_id: remote.id, sites: ['allowed.test'] }), /no container to keep to a list/);
  await client.close();
});

test('A-24: an agent under gVisor is kept to a list, with the tools of its endpoints', async () => {
  const { id: endpoint } = (await hub.op('endpoint_list')).find((e: any) => e.name === 'main');
  const { id } = await hub.op('agent_create', { name: 'Careful', files: exampleFiles('agent'), idle_s: 600, sites: ['allowed.test'], endpoint_ids: [endpoint] });
  await waitFor('the agent to run', async () => { const a = await hub.op('agent_get', { id }); assert.equal(a.error, null); return a.state === 'running'; }, 60_000);
  const agent = `agent-${id}`;
  assert.match(await visit('https://allowed.test/', agent), reached('allowed.test'));
  const asked = visit('https://asked.test/', agent);
  assert.equal((await request('asked.test')).request.key, 'Agent: Careful');
  await decide('asked.test', 'approve');
  assert.match(await asked, reached('asked.test'));
  assert.match(await visit(`http://${dockerHostAddress()}/`, agent), /^failed ENETUNREACH/);
  // FN-11: a function trusts what reaches its port, so an agent does not reach it past the hub.
  assert.match(await visit(`http://${addressOn(`fn-${visitor}`)}:8080/`, agent), /^failed ENETUNREACH/);

  // HA-15, HA-16: the tools of its endpoint, and what it is told.
  const tools = await inside(agent, `
    const { url, headers } = JSON.parse(require('fs').readFileSync('/etc/claude-code/managed-mcp.json')).mcpServers.main;
    fetch(url, { method: 'POST', headers: { ...headers, 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }) }).then((r) => r.text()).then(console.log)`);
  assert.match(tools, /notes_add_note/);
  const notes = await inside(agent, `console.log(require('fs').readFileSync('/etc/claude-code/CLAUDE.md', 'utf8'))`);
  assert.match(notes, /only these sites, over HTTP and HTTPS: `allowed\.test`\. Nothing else/);
  assert.match(notes, /curl -s "http:\/\/grimbox\.internal\/sites\?chat=\$CLAUDE_CODE_SESSION_ID"/);
  const { value } = await hub.op('secret_show', { kind: 'agent_address', id });
  assert.equal((await fetch(value)).status, 200);
  // A change of the list does not interrupt it. Without a list it is where the others are.
  await hub.op('agent_update', { id, sites: ['late.test'], sites_approval: false, endpoint_ids: [endpoint] });
  assert.match(await visit('https://late.test/', agent), reached('late.test'));
  assert.match(await visit('https://allowed.test/', agent), DENIED);
  await hub.op('agent_update', { id, sites: null });
  await waitFor('the agent to run again', async () => (await hub.op('agent_get', { id })).state === 'running', 60_000);
  assert.equal(docker('inspect', '-f', '{{json .NetworkSettings.Networks}}', `${hub.prefix}${agent}`).match(/^\{"([^"]+)"/)![1], 'bridge');
  await hub.op('agent_remove', { id });
});

// A small agent with this list, at work until it is told otherwise, and how it asks for sites.
async function askingAgent(name: string, sites?: string[], approval_function_id: number | null = null) {
  const { id } = await hub.op('agent_create', { name, files: exampleFiles('agent'), idle_s: 2, sites, approval_function_id });
  await waitFor('the agent to run', async () => { const a = await hub.op('agent_get', { id }); assert.equal(a.error, null); return a.state === 'running'; }, 60_000);
  const { value } = await hub.op('secret_show', { kind: 'agent_address', id });
  const container = `agent-${id}`;
  await fetch(`${value}busy`);
  const ask = (names?: string, chat = 'known', why = 'Prices') => inside(container, `fetch('http://grimbox.internal/sites?chat=${chat}'${names ? `, { method: 'POST', body: process.argv[1] }` : ''}).then((r) => r.text()).then(console.log)`, JSON.stringify({ sites: names?.split(' '), why }));
  const state = async () => (await hub.op('agent_get', { id })).state;
  const sleeps = async () => { await fetch(`${value}free`); await waitFor('the agent to sleep', async () => (await state()) === 'asleep', 30_000); };
  return { id, container, value, ask, state, sleeps };
}

test('A-24: an agent asks for several sites at once and goes on when it is told in its chat', async () => {
  const { id, container, value, ask, state, sleeps } = await askingAgent('Asking', ['allowed.test']);
  // Somebody decides at once, about each of them differently.
  const quick = ask('asked.test https://other.test/a?b allowed.test not/a/site', 'known', ` To compare\n\n<b>prices</b>\u202e,${' and'.repeat(100)}`);
  const both = await request('asked.test');
  // Its reason is one line, whatever it wrote, and not a long one.
  const why = `To compare <b>prices</b> ,${' and'.repeat(100)}`.slice(0, 199) + '…';
  assert.deepEqual([both.request.tool, both.request.key, both.request.arguments], ['reach_sites', 'Agent: Asking', { sites: ['asked.test', 'other.test'], why }]);
  const { approve_url } = await approvalAddresses(hub, both.id);
  assert.match(await (await fetch(approve_url, { headers: { Accept: 'text/html' } })).text(), /Allow these sites\?[\s\S]*puts the sites on the list[\s\S]*asked\.test[\s\S]*other\.test[\s\S]*“To compare &lt;b&gt;prices/);
  await hub.op('approval_decide', { id: both.id, decision: 'approve', sites: ['other.test'] });
  assert.equal(await quick, 'not/a/site: this is not the name of a site\nasked.test: not allowed\nother.test: open\nallowed.test: open');
  assert.match(await visit('https://other.test/', container), reached('other.test'));
  assert.match(await visit('https://asked.test/', container), DENIED);
  const { status, request: after } = (await hub.op('approval_list')).ended.find((a: any) => a.id === both.id);
  assert.deepEqual([status, after.arguments], ['approved', { sites: ['other.test'], why, rejected: ['asked.test'] }]);

  // Without a reason nobody is asked, and it is told how to ask.
  assert.match(await ask('late.test', 'known', ' \u200b '), /^Name the sites, and say in a few words what you need them for: --json/);
  assert.deepEqual(await waiting(), []);

  // One that was not allowed can be asked for once more. Nobody decides, so the agent is told that it will hear of it.
  const [late, never] = [ask('late.test asked.test'), ask('twice.test', 'unknown')];
  const second = await request('late.test');
  assert.deepEqual(second.request.arguments, { sites: ['late.test', 'asked.test'], why: 'Prices' });
  assert.match(await late, /^late\.test: the admin is asked\nasked\.test: the admin is asked\n\nThe admin has not decided yet\. You are told in this chat/);
  // A chat that cannot be told waits on, and has its answer with the decision.
  await decide('twice.test', 'reject');
  assert.equal(await never, 'twice.test: not allowed');
  assert.equal(await ask(), 'Open: allowed.test, other.test\nThe admin is asked: asked.test, late.test\nNot allowed: twice.test');

  // It sleeps while it waits. The decision wakes it, is said in its chat, and holds for its new container.
  await sleeps();
  assert.equal((await waiting()).length, 1);
  await hub.op('approval_decide', { id: second.id, decision: 'approve', sites: ['late.test'] });
  const told = () => inside(container, `console.log(require('fs').readFileSync('/workspace/said.txt', 'utf8'))`).catch(() => '');
  await waitFor('the agent to be told', async () => (await state()) === 'running' && (await told()).includes('</grimbox>'), 60_000);
  await fetch(`${value}busy`);
  assert.equal(await told(), '<grimbox>\nThe admin has allowed late.test, but not asked.test.\n</grimbox>');
  assert.match(await visit('https://late.test/', container), reached('late.test'));
  assert.match(await visit('https://asked.test/', container), DENIED);
  assert.match(await ask(), /^Open: allowed\.test, late\.test\n/);

  // What was allowed ends with the container. What still waits ends with the agent.
  await sleeps();
  await fetch(`${value}busy`);
  void visit('https://late.test/', container).catch(() => {});
  await request('late.test');
  await hub.op('agent_remove', { id });
  assert.deepEqual([await waiting(), (await ended('late.test'))[0]], [[], 'cancelled']);
});

test('A-24: the tools of an agent are kept to its list, wherever they work', async () => {
  const { id, container } = await askingAgent('Working', ['allowed.test']);
  const program = `process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0';
    process.stdin.once('data', async (line) => {
      const { site } = JSON.parse(line).arguments;
      const said = await fetch('https://' + site + '/').then((r) => r.text(), (e) => 'failed ' + (e.cause?.code ?? e.message));
      const past = await fetch('http://${dockerHostAddress()}:${hub.port}/').then(() => 'reached', (e) => e.cause?.code);
      console.log(JSON.stringify({ result: said + ' | ' + past }));
    });`;
  const tool = (state: string) => `---\ndescription: Visits a site\nstate: ${state}\nrun: node visit.mjs\ninput:\n  site: { type: string, maxLength: 50 }\n---\n`;
  await inside(container, `const fs = require('fs'); fs.mkdirSync('/workspace/tools', { recursive: true }); for (const [name, text] of Object.entries(JSON.parse(process.argv[1]))) fs.writeFileSync('/workspace/tools/' + name, text)`,
    JSON.stringify({ 'visit.mjs': program, 'bare.md': tool('none'), 'copy.md': tool('read'), 'own.md': tool('write') }));
  // The command that programs of the agent have finds the hub as well.
  const checked = await inside(container, `const [, token] = /Bearer (\\S+?)'/.exec(require('fs').readFileSync('/etc/claude-code/hub', 'utf8')); fetch('http://grimbox.internal/check', { method: 'POST', headers: { Authorization: 'Bearer ' + token }, body: '{}' }).then((r) => r.text()).then(console.log)`);
  assert.match(checked, /bare: understood[\s\S]*copy: understood[\s\S]*own: understood/);
  assert.match(await inside(container, `console.log(require('fs').readFileSync('/etc/claude-code/hub', 'utf8'))`), /"http:\/\/grimbox\.internal\/\$1"/);

  const call = async (name: string, site: string) => (await hub.op('agent_tool_call', { agent_id: id, tool: name, arguments: { site } })).answer;
  for (const name of ['bare', 'copy', 'own']) assert.match(await call(name, 'allowed.test'), /"host":"allowed\.test".* \| ENETUNREACH$/, name);
  const asked = call('bare', 'other.test');
  assert.equal((await request('other.test')).request.key, 'Agent: Working');
  await decide('other.test', 'reject');
  assert.match(await asked, /ACCESS_DENIED/);
  // What is allowed is allowed for all containers of the agent, also when one of them has gone.
  const again = call('bare', 'asked.test');
  await decide('asked.test', 'approve');
  assert.match(await again, /"host":"asked\.test"/);
  assert.match(await visit('https://asked.test/', container), reached('asked.test'));
  await waitFor('the networks of the calls to go', () => networks().every((name) => !name.includes('-run-')), 20_000);
  await hub.op('agent_remove', { id });
});

test('A-24: nobody is asked about what the browser of an agent wants', async () => {
  const { id, container, ask } = await askingAgent('Browsing', ['allowed.test']);
  // The beginning of an encrypted connection, with the ciphers that a program offers. It is told the first bytes of the answer.
  const begin = (site: string, ciphers: number[]) => {
    const part = (size: number, ...content: (Buffer | number[])[]) => { const body = Buffer.concat(content.map((c) => Buffer.from(c))); const length = Buffer.alloc(size); length.writeUIntBE(body.length, 0, size); return Buffer.concat([length, body]); };
    const name = part(2, [0, 0], part(2, part(2, [0], part(2, Buffer.from(site)))));
    const hello = Buffer.concat([Buffer.from([22, 3, 1]), part(2, [1], part(3, [3, 3], Buffer.alloc(32), [0], part(2, ciphers), [1, 0], name))]);
    return inside(container, `const s = require('net').connect(443, 'allowed.test', () => s.write(Buffer.from('${hello.toString('hex')}', 'hex'))); s.on('data', (d) => { console.log(d.subarray(0, 7).toString('hex')); process.exit(); }).on('error', () => {}); setTimeout(() => { console.log('nothing'); process.exit(); }, 2000)`);
  };
  const [CHROME, OTHERS] = [[0x3a, 0x3a, 0x13, 0x01], [0x13, 0x01]];
  assert.equal(await begin('other.test', CHROME), '15030300020231', 'access denied');
  assert.equal(await inside(container, `fetch('http://asked.test/', { headers: { 'User-Agent': 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36' } }).then((r) => r.text()).then(console.log)`), 'asked.test is not open yet, and nobody is asked for a browser.');
  assert.deepEqual(await waiting(), []);
  assert.equal(await ask(), 'Open: allowed.test\nKept from the browser without asking, the last ones first: asked.test, other.test');
  // What is open is open to it as well, and about other programs somebody is asked.
  assert.doesNotMatch(await begin('allowed.test', CHROME), /^(15030300020231|nothing)$/);
  assert.equal(await begin('other.test', OTHERS), 'nothing');
  await decide('other.test', 'approve');
  assert.doesNotMatch(await begin('other.test', CHROME), /^(15030300020231|nothing)$/);
  await hub.op('agent_remove', { id });
});

test('A-24: in the web interface the admin gives a list, and decides about sites that come up in the corner', async () => {
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1360, height: 900 } });
  page.setDefaultTimeout(15_000);
  await page.goto(`${hub.url}/functions/${visitor}`);
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.locator('textarea[name=sites]').fill('allowed.test\n*.page.test');
  await page.getByRole('button', { name: 'Save function' }).click();
  await waitFor('the list to be saved', async () => (await hub.op('function_get', { id: visitor })).sites.includes('*.page.test'));

  const asked = visit('https://page.test/');
  const corner = page.getByRole('region', { name: 'Approval request' });
  await corner.getByText('page.test').waitFor();
  assert.match(await corner.innerText(), /Function: visitor wants to reach\s+page\.test\s+Allow holds until the container is stopped/);
  await corner.getByRole('button', { name: 'Allow', exact: true }).click();
  assert.match(await asked, reached('page.test'));
  // Allowed always, a site comes into the open form too, so that saving it does not take it off again.
  const always = visit('https://always-clicked.test/');
  await corner.getByText('always-clicked.test').waitFor();
  await corner.getByRole('button', { name: 'Allow always' }).click();
  assert.match(await always, reached('always-clicked.test'));
  const list = page.locator('textarea[name=sites]');
  await waitFor('the site to come into the form', async () => (await list.inputValue()) === 'allowed.test\n*.page.test\nalways-clicked.test');
  await list.press('End');
  await list.press('Control+End');
  await list.pressSequentially('\nother.test');
  await page.getByRole('button', { name: 'Save function' }).click();
  await waitFor('the list to be saved', async () => (await hub.op('function_get', { id: visitor })).sites.join() === 'allowed.test,*.page.test,always-clicked.test,other.test');

  // Several that come up are decided together, and one of them can be taken out.
  const [first, second] = [visit('https://asked.test/'), visit('https://twice.test/')];
  await corner.getByText('wants to reach 2 sites').waitFor();
  const site = (name: string) => corner.getByRole('button', { name, exact: true });
  await site('twice.test').click();
  assert.deepEqual([await site('twice.test').getAttribute('aria-pressed'), await site('asked.test').isDisabled()], ['false', true], 'the last one stays');
  await corner.getByRole('button', { name: 'Allow', exact: true }).click();
  assert.match(await first, reached('asked.test'));
  assert.match(await second, DENIED);
  await corner.waitFor({ state: 'detached' });
  // A new agent has an empty list, and says beside the sites what it needs them for.
  const { id: agent, ask } = await askingAgent('Asking');
  const { sites, sites_approval } = await hub.op('agent_get', { id: agent });
  assert.deepEqual([sites, sites_approval], [[], true]);
  const answer = ask('auto.test deny.test', 'known', 'To compare prices');
  await corner.getByText('“To compare prices”', { exact: true }).waitFor();
  await corner.getByRole('button', { name: 'Allow', exact: true }).click();
  assert.equal(await answer, 'auto.test: open\ndeny.test: open');
  await hub.op('agent_remove', { id: agent });

  await page.getByRole('link', { name: 'Agents', exact: true }).first().click();
  await page.getByRole('link', { name: /^Approvals/ }).click();
  const row = page.getByTestId('approvals-ended').getByRole('row').filter({ hasText: 'page.test' });
  assert.match(await row.first().innerText(), /page\.test\s+site[\s\S]*Function: visitor[\s\S]*Allowed/);
  await browser.close();
});

test('RUN-11: a hub that does not run in a container says that it cannot keep one to a list', async () => {
  const direct = await startHub('a24-direct');
  try {
    await direct.signIn();
    const { error } = await direct.op('function_create', { name: 'visitor', kind: 'files', files: exampleFiles('function'), sites: ['allowed.test'] });
    assert.match(error, /needs a hub that runs in a container/);
    // So a new agent has none there.
    const { id } = await direct.op('agent_create', { name: 'Free', files: exampleFiles('agent') });
    assert.equal((await direct.op('agent_get', { id })).sites, null);
  } finally {
    await direct.cleanup();
  }
});
