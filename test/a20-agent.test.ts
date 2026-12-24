// A-20 Hosted agents: a container under gVisor whose interface the hub publishes at an address nobody can guess.
import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { startHub, setupNotes, exampleFiles, waitFor, sleep, docker } from './helpers.ts';

const hub = await startHub('a20');
before(() => hub.signIn());
after(() => hub.cleanup());

const SECRET = 'kept-from-the-others';
const state = async (id: number) => (await hub.op('agent_get', { id })).state;
const address = async (id: number): Promise<string> => (await hub.op('secret_show', { kind: 'agent_address', id })).value;
const running = (id: number) => waitFor('the agent to run', async () => (await state(id)) === 'running', 60_000);
const asleep = (id: number) => waitFor('the agent to sleep', async () => (await state(id)) === 'asleep', 20_000);
const container = (id: number) => `${hub.prefix}agent-${id}`;
const data = (id: number) => path.join(hub.dataDir, 'agents', String(id));
const folder = (id: number) => path.join(data(id), 'files');

async function create(name: string, more: Record<string, unknown> = {}): Promise<number> {
  return (await hub.op('agent_create', { name, files: exampleFiles('agent'), env: [{ name: 'TOKEN', value: SECRET, secret: true }], idle_s: 2, stop_s: 5, ...more })).id;
}

// The files of the test agent with something changed in one of them.
const changed = (file: string, change: (content: string) => string) => exampleFiles('agent').map((f) => (f.path === file ? { ...f, content: change(f.content) } : f));

// A WebSocket, with what arrived on it.
async function open(url: string): Promise<{ socket: WebSocket; heard: string[]; closed: () => number | undefined }> {
  const socket = new WebSocket(url.replace('http', 'ws'));
  const heard: string[] = [];
  let code: number | undefined;
  socket.onmessage = (e) => heard.push(String(e.data));
  socket.onclose = (e) => { code = e.code; };
  socket.onerror = () => {};
  await waitFor('the WebSocket to open', () => heard.length || code !== undefined);
  return { socket, heard, closed: () => code };
}

test('A-20: an agent runs under gVisor and its interface is reached at its address', async () => {
  const id = await create('Assistant', { idle_s: 300 });
  await running(id);
  const detail = await hub.op('agent_get', { id });
  assert.equal(detail.error, null);
  assert.equal(detail.env[0].value, '********');
  // The mask stands for a value only where that value is: it is neither lost nor shown by a change.
  for (const env of [[{ name: 'RENAMED', value: '********', secret: true }], [{ name: 'TOKEN', value: '********', secret: false }]]) {
    await assert.rejects(hub.op('agent_update', { id, env }), new RegExp(`Enter the value of ${env[0].name}`));
  }
  assert.equal((await hub.op('secret_show', { kind: 'agent_value', id, name: 'TOKEN' })).value, SECRET);

  // HA-3, HA-4, HA-14, HA-16, RUN-9: gVisor, its limits, and nothing of the machine but its two
  // folders, the one with the sign-in of all agents, and the part of the hub, which it may only read.
  const [made] = JSON.parse(docker('inspect', container(id)));
  assert.equal(made.HostConfig.Runtime, 'runsc');
  assert.equal(made.HostConfig.NanoCpus, 2_000_000_000);
  assert.equal(made.HostConfig.Memory, 4 * 1024 ** 3);
  assert.deepEqual(made.Mounts.map((m: any) => [m.Source, m.Destination, m.RW]).sort(), [
    [folder(id), '/workspace', true], [path.join(data(id), 'home'), '/home/agent', true], [path.join(data(id), 'system'), '/etc/claude-code', false],
    [path.join(hub.dataDir, 'agents/sign-in'), '/var/sign-in', true],
  ]);

  // RUN-8: a container that somebody starts from this image is not taken for one of the hub.
  assert.equal(JSON.parse(docker('inspect', made.Config.Image))[0].Config.Labels?.['grimbox.hub'], undefined);

  // HA-6: the interface receives a request without the first part of its address, and without what
  // the browser says for the pages of the hub.
  const base = await address(id);
  assert.match(base, new RegExp(`^${hub.url}/agent/${id}-[\\w-]{43}/$`));
  const res = await fetch(`${base}some/page?x=%2F`, { method: 'POST', headers: { Cookie: 'other=1', Origin: 'null', Referer: 'http://hub/agents/1', 'X-Custom': 'kept', 'X-Grimbox-Secret': 'made up' } });
  const got: any = await res.json();
  assert.equal(got.method, 'POST');
  assert.equal(got.url, '/some/page?x=%2F');
  assert.match(got.kernel, /gvisor/i);
  assert.equal(got.token, SECRET, 'its environment variables reached it');
  assert.equal(got.from_hub, true, 'the hub proves that a request comes from it');
  assert.equal(got.headers['x-custom'], 'kept');
  assert.equal(got.headers['x-forwarded-prefix'], new URL(base).pathname.slice(0, -1));
  for (const name of ['cookie', 'origin', 'referer']) assert.ok(!(name in got.headers), `${name} is not passed on`);

  // HA-7: the browser is told to keep the interface apart, and nothing in its answers touches the hub's pages.
  assert.equal(res.headers.get('x-made-by'), 'the agent');
  assert.match(res.headers.get('content-security-policy')!, /^sandbox allow-scripts (?!.*allow-same-origin)(?!.*allow-top-navigation).*, img-src 'none'$/);
  assert.equal(res.headers.get('access-control-allow-origin'), '*');
  for (const name of ['set-cookie', 'clear-site-data', 'strict-transport-security', 'x-frame-options', 'x-accel-redirect']) assert.equal(res.headers.get(name), null, `${name} is not passed on`);
  const asked = await fetch(base, { method: 'OPTIONS', headers: { Origin: 'null', 'Access-Control-Request-Method': 'PUT' } });
  assert.equal(asked.status, 204);
  assert.equal(asked.headers.get('access-control-allow-methods'), '*');

  // DEP-8: text of some length is compressed on the way for whoever accepts that.
  for (const [file, method, accepts, encoding] of [['long.css', 'GET', 'br, gzip', 'gzip'], ['long.css', 'GET', 'identity', null], ['long.css', 'HEAD', 'gzip', null], ['long.png', 'GET', 'gzip', null]] as const) {
    const sent = await fetch(`${base}${file}`, { method, headers: { 'Accept-Encoding': accepts } });
    assert.equal(sent.headers.get('content-encoding'), encoding, `${method} ${file} for ${accepts}`);
    assert.equal((await sent.text()).length, method === 'HEAD' ? 0 : 8500);
  }

  // The address cannot be guessed, and the one of another agent does not help.
  const other = await create('Other', { idle_s: 300 });
  const key = new URL(base).pathname.split('/')[2];
  for (const wrong of [String(id), `${id}-`, `${id}-${'x'.repeat(43)}`, key.replace(String(id), String(other)), key.slice(0, -1)]) {
    assert.equal((await fetch(`${hub.url}/agent/${wrong}/`)).status, 404, wrong);
  }
  const refused = await open(`${hub.url}/agent/${id}-made-up/`);
  assert.deepEqual([refused.heard, refused.closed()], [[], 1006]);

  // What the container printed is shown, without its secrets and those of the hub.
  const { output } = await hub.op('agent_get', { id });
  assert.match(output, /POST \/some\/page\?x=%2F with \*{8} at \/agent\/\d+-\*{8} from \*{8}/);

  // The names of agents are free but each its own; the hub sets some variables itself.
  assert.deepEqual((await hub.op('agent_list')).map((a: any) => a.name), ['Assistant', 'Other']);
  await assert.rejects(create('Assistant'), /Another agent has this name/);
  await assert.rejects(create('Third', { env: [{ name: 'GRIMBOX_SECRET', value: 'x' }] }), /set by the hub/);

  // HA-17: removing an agent ends its container, its folder, its image and its address.
  await hub.op('agent_remove', { id: other });
  assert.equal(docker('ps', '-aq', '--filter', `name=${container(other)}$`), '');
  assert.ok(!fs.existsSync(data(other)));
  assert.equal(docker('images', '-q', `${hub.prefix}agent-${other}`), '');
});

test('A-20: an agent sleeps when nobody uses it, and wakes with its folder', async () => {
  const id = await create('Sleeper');
  await running(id);
  const base = await address(id);
  assert.equal((await (await fetch(base)).json() as any).count, 1);

  // HA-8: what is said over a WebSocket is use.
  const line = await open(`${base}line?a=1`);
  assert.deepEqual(line.heard, ['/line?a=1 true'], 'the request for it reached the interface like any other');
  for (let i = 0; i < 6; i++) {
    line.socket.send(`message ${i}`);
    await sleep(600);
  }
  assert.deepEqual(line.heard.slice(1), Array.from({ length: 6 }, (_, i) => `message ${i}`));
  assert.equal(await state(id), 'running', 'longer than its idle time');

  // What the interface tells of chats that hold something new is known of the agent also while it
  // sleeps. Anything but a number of them is none.
  const unread = async () => (await hub.op('agent_list')).find((a: any) => a.id === id).unread;
  assert.equal(await unread(), 0);
  for (const [told, known] of [['"2"', 0], ['-1', 0], ['1.5', 0], ['3', 3]] as const) {
    await fetch(`${base}unread/${encodeURIComponent(told)}`);
    assert.equal(await unread(), known, told);
  }

  // An open WebSocket on which nothing is said is not, although both sides make sure that the other is there.
  await waitFor('the interface to say that it goes to sleep', () => line.closed() !== undefined, 15_000);
  assert.equal(line.closed(), 4000);
  await asleep(id);
  assert.equal(fs.readFileSync(path.join(folder(id), 'last-stop.txt'), 'utf8'), 'stopped after 1 requests', 'it was given the chance to save');
  assert.equal(await unread(), 3);

  // A WebSocket wakes it like a request does, and its folder is as it was.
  const again = await open(`${base}again`);
  assert.deepEqual(again.heard, ['/again true']);
  assert.equal((await (await fetch(base)).json() as any).count, 2);
  assert.equal(await unread(), 0);

  // An agent that is at work is left alone until it is done.
  await fetch(`${base}busy`);
  await sleep(5000);
  assert.equal(await state(id), 'running', 'it works although nobody uses it');
  await fetch(`${base}free`);
  await asleep(id);

  // Who leaves before there is an answer does not keep it awake.
  await assert.rejects(fetch(base, { signal: AbortSignal.timeout(50) }));
  await running(id);
  await asleep(id);
  const silent = new WebSocket(`${base.replace('http', 'ws')}silent`);
  silent.onerror = () => {};
  await running(id);
  await sleep(500);
  silent.close();
  await asleep(id);
});

test('A-20: who opens an agent that starts, or cannot start, is told so', async () => {
  const page = async (url: string) => {
    const res = await fetch(url, { headers: { Accept: 'text/html' } });
    return { status: res.status, refresh: res.headers.get('refresh'), text: await res.text() };
  };
  // HA-5: nobody waits for the image to be built; the page shows itself again until the interface is there.
  const slow = await create('Slow', { files: changed('Dockerfile', (d) => `${d}RUN sleep 5 # ${Date.now()}\n`), idle_s: 300 });
  const base = await address(slow);
  assert.equal(await state(slow), 'starting');
  const meanwhile = await page(base);
  assert.deepEqual([meanwhile.status, meanwhile.refresh], [200, '2']);
  assert.match(meanwhile.text, /The agent is starting/);
  const form = await fetch(base, { method: 'POST', headers: { Accept: 'application/json, text/html' }, body: 'name=value' });
  assert.match(await form.text(), /An interface/, 'any other request waits, a form a person sent included');
  assert.equal((await (await fetch(base)).json() as any).count, 1);
  assert.match((await page(base)).text, /An interface/);

  const broken = await create('Broken', { files: changed('server.mjs', () => `console.log('giving up', process.env.TOKEN); process.exit(3);`) });
  const { error } = await waitFor('the failure', async () => { const a = await hub.op('agent_get', { id: broken }); return a.error && a; });
  assert.match(error, /ended before it opened its port[^]*giving up \*{8}/, 'with what it printed, but no secret');
  const failure = await page(await address(broken));
  assert.deepEqual([failure.status, failure.refresh], [502, null]);
  assert.match(failure.text, /could not be started[^]*giving up/);
  // HA-5: neither looking at a failed agent starts it again nor what a page that is still open asks.
  assert.equal((await fetch(await address(broken))).status, 502);
  assert.equal((await open(await address(broken))).closed(), 1006);
  assert.equal(await state(broken), 'asleep');

  // Nobody waits either for a build that is no longer needed: it is given up.
  const step = `sleep 60 # ${Date.now()}`;
  const long = await create('Long', { files: changed('Dockerfile', (d) => `${d}RUN ${step}\n`) });
  const building = () => docker('ps', '--no-trunc', '--format', '{{.Command}}').split('\n').filter((c) => c.includes(step)).length;
  await waitFor('the build', () => building() === 1);
  const waiting = page(await address(long));
  await sleep(200);
  const asked = Date.now();
  await hub.op('agent_restart', { id: long });
  assert.match((await waiting).text, /The agent is starting/, 'started anew, it has not failed');
  await hub.op('agent_remove', { id: long });
  assert.ok(Date.now() - asked < 5000, `it took ${Date.now() - asked} ms`);
  await waitFor('the build to end', () => building() === 0);

  // Corrected, it works.
  await hub.op('agent_update', { id: broken, files: exampleFiles('agent') });
  await running(broken);
  assert.match((await page(await address(broken))).text, /An interface/);
  assert.equal((await hub.op('agent_get', { id: broken })).error, null);

  // Why it fails now is not mixed with what it printed while it worked.
  await hub.op('agent_update', { id: broken, files: changed('Dockerfile', (d) => `${d}RUN echo the reason >&2 && false\n`) });
  const reason = await waitFor('the second failure', async () => (await hub.op('agent_get', { id: broken })).error);
  assert.match(reason, /the reason/);
  assert.doesNotMatch(reason, /Output:|listening on/);
});

test('HA-21: a trigger puts a request to an agent, and what goes in and out is checked', async () => {
  const id = await create('Judge');
  const parts = {
    name: 'Check', instruction: 'Judge it.',
    input: { type: 'object', properties: { tool: { type: 'string' }, answer: {} }, required: ['tool'] },
    output: { type: 'object', properties: { decision: { enum: ['approve', 'reject'] }, message: { type: 'string' } }, required: ['decision'], additionalProperties: false },
  };
  // A trigger that cannot work is not made.
  const make = (more: object) => hub.op('trigger_create', { agent_id: id, ...parts, ...more });
  await assert.rejects(make({ input: { type: 'nonsense' } }), /The input schema is not valid/);
  await assert.rejects(make({ output: { type: 'string' } }), /has to describe an object/);
  await assert.rejects(make({ instruction: ' ' }), /Say what the agent is to do/);
  const { id: trigger } = await make({});
  await assert.rejects(make({}), /Another trigger of this agent has this name/);
  const { value } = await hub.op('secret_show', { kind: 'trigger_address', id: trigger });
  assert.match(value, new RegExp(`^${hub.url}/trigger/${trigger}-[\\w-]{43}$`));
  const known = async () => (await hub.op('agent_get', { id })).triggers;
  assert.doesNotMatch(JSON.stringify(await known()), /key/, 'the address is not told by the way');

  const call = async (body: string, address = value, method = 'POST') => { const res = await fetch(address, { method, ...(method === 'POST' && { body }) }); return [res.status, await res.json()]; };
  // What does not fit does not even wake the agent.
  await running(id);
  await asleep(id);
  assert.deepEqual(await call('{"tool": 5}'), [400, { error: "The input does not fit the schema of the trigger: 'tool' must be string." }]);
  assert.deepEqual(await call('{}'), [400, { error: "The input does not fit the schema of the trigger: 'tool' is required." }]);
  assert.equal((await call('not json'))[0], 400);
  assert.equal((await call('', value, 'GET'))[0], 405);
  for (const wrong of [`${value}x`, value.replace(/-.*/, '-made-up'), `${hub.url}/trigger/999-${'x'.repeat(43)}`]) assert.equal((await call('{"tool": "x"}', wrong))[0], 404);
  assert.equal(await state(id), 'asleep');

  assert.deepEqual(await call('{"tool": "x"}'), [200, { decision: 'approve', message: 'Check: Judge it.' }]);
  assert.equal((await known())[0].error, null);
  // An answer that does not fit does not reach the caller.
  const [status, { error }] = await call('{"tool": "x", "answer": {"decision": "perhaps", "more": 1}}');
  assert.equal(status, 502);
  assert.match(error, /^The answer of the agent does not fit the schema of the trigger: .*'more' is not allowed.*"approve", "reject"/);
  assert.equal((await known())[0].error, error);
  assert.deepEqual(await call('{"tool": "x", "fail": "No idea."}'), [502, { error: 'No idea.' }]);

  // A caller that goes away is not waited for.
  await assert.rejects(fetch(value, { method: 'POST', body: '{"tool": "x", "wait": true}', signal: AbortSignal.timeout(500) }));
  await waitFor('the agent to be told', async () => /whoever asked has gone/.test((await hub.op('agent_get', { id })).output));

  // Another agent can do the same with tools, and a change keeps the address.
  await hub.op('trigger_update', { id: trigger, instruction: 'Look twice.' });
  assert.deepEqual(await hub.op('trigger_call', { id: trigger, input: { tool: 'x' } }), { output: { decision: 'approve', message: 'Check: Look twice.' } });
  await assert.rejects(hub.op('trigger_call', { id: trigger, input: 1 }), /the input must be object/);
  await hub.op('trigger_remove', { id: trigger });
  assert.equal((await call('{"tool": "x"}'))[0], 404);
  await hub.op('agent_remove', { id });
});

test('HA-19: the hub keeps the schedule of an agent and wakes it when something is due', async () => {
  const id = await create('Planner');
  const tell = async (schedule: unknown) => { await running(id); await fetch(`${await address(id)}schedule/${encodeURIComponent(JSON.stringify(schedule))}`); };
  const known = async () => (await hub.op('agent_list')).find((a: any) => a.id === id).schedule;
  await tell('nothing');
  assert.deepEqual(await known(), []);
  const next = new Date(Date.now() + 12_000).toISOString();
  await tell([{ name: 'Report', when: 'Every Friday', next, secret: 1 }, { name: 'Paused', when: 'Every day' }, { name: 'Wrong', next: 'soon' }, { when: 'without a name' }, null]);
  const schedule = [{ name: 'Report', when: 'Every Friday', next }, { name: 'Paused', when: 'Every day' }, { name: 'Wrong', when: '' }];
  assert.deepEqual(await known(), schedule);

  // It is known while the agent sleeps, and what is due wakes it, without anybody using it.
  await asleep(id);
  assert.ok(Date.now() < Date.parse(next), 'it sleeps before that');
  assert.deepEqual(await known(), schedule);
  await waitFor('the hub to wake it', async () => (await state(id)) === 'running', 30_000);
  assert.ok(Date.now() >= Date.parse(next));

  // One whose schedule stays in the past is not started again and again.
  await tell([{ name: 'Report', when: '', next }]);
  await asleep(id);
  await sleep(15_000);
  assert.equal(await state(id), 'asleep');
  await hub.op('agent_remove', { id });
});

test('A-20: the terminal of an agent takes the place of its interface', async () => {
  const id = await create('Mended', { files: changed('server.mjs', (s) => `if (!fs.existsSync('/workspace/mended')) throw new Error('broken');\n${s}`), idle_s: 300 });
  await waitFor('the failure', async () => (await hub.op('agent_get', { id })).error);
  const base = await address(id);
  const page = async () => (await fetch(base, { headers: { Accept: 'text/html' } })).text();
  assert.match(await page(), /could not be started[^]*broken/);

  // HA-13: what is printed and typed passes through operations. This container has no Claude Code, so it is a shell.
  await hub.op('agent_terminal_start', { id });
  await hub.op('agent_terminal_resize', { id, columns: 90, rows: 20 });
  let screen = '';
  const shows = async (what: RegExp) => { while (!what.test(screen)) { const r = await hub.op('agent_terminal_read', { id }); assert.ok(!r.ended, `${r.message} ${screen}`); screen += r.output; } };
  await shows(/\/workspace #/);
  assert.equal(await state(id), 'terminal');
  assert.match(await page(), /The terminal of the agent is open/);
  await hub.op('agent_terminal_write', { id, input: 'stty size; uname -r; echo $TERM; touch mended\r' });
  await shows(/20 90[^]*gvisor[^]*xterm-256color[^]*\/workspace #/);

  // A request waits for the interface, which comes back when the shell has ended.
  const waiting = fetch(base);
  await hub.op('agent_terminal_write', { id, input: 'exit\r' });
  for (let r; !r?.ended;) r = await hub.op('agent_terminal_read', { id });
  assert.equal((await (await waiting).json() as any).count, 1);
  assert.equal((await hub.op('agent_get', { id })).error, null);
  await assert.rejects(hub.op('agent_terminal_write', { id, input: 'x' }), /No terminal is running here/);

  // Opened anew in another window, it is that window's: the first one is told, and leaves it alone.
  const first = { id, ...(await hub.op('agent_terminal_start', { id })) };
  await waitFor('the terminal', async () => (await hub.op('agent_terminal_read', first)).output);
  const second = { id, ...(await hub.op('agent_terminal_start', { id })) };
  assert.deepEqual(await hub.op('agent_terminal_read', first), { output: '', ended: true, message: 'The terminal was started anew elsewhere.' });
  await assert.rejects(hub.op('agent_terminal_write', { ...first, input: 'exit\r' }), /started anew elsewhere/);
  await hub.op('agent_terminal_end', first);
  await waitFor('the second terminal', async () => (await hub.op('agent_terminal_read', second)).output);
  assert.equal(await state(id), 'terminal');

  // It is ended by whoever closes it, and by a restart of the agent.
  await hub.op('agent_terminal_end', second);
  await asleep(id);
  await hub.op('agent_terminal_start', { id });
  await hub.op('agent_restart', { id });
  await running(id);
});

test('A-20: an agent has the tools of its endpoints without a key', async () => {
  const notes = await setupNotes(hub, { endpoint: 'notes', idle_s: 300 });
  await assert.rejects(create('Nowhere', { endpoint_ids: [12345] }), /There is no endpoint 12345/);
  const id = await create('Clerk', { endpoint_ids: [notes.endpointId], idle_s: 300 });
  await running(id);
  const inside = (...command: string[]) => docker('exec', container(id), ...command);

  // HA-16: the part of the hub, which is new at every start.
  assert.match(inside('cat', '/etc/claude-code/CLAUDE.md'), /You are Clerk,/);
  assert.throws(() => inside('touch', '/etc/claude-code/mine'), /Read-only/);
  const servers = JSON.parse(inside('cat', '/etc/claude-code/managed-mcp.json')).mcpServers;
  assert.deepEqual(Object.keys(servers), ['notes']);

  // HA-15: with what is written there, a program in the container calls a tool.
  const request = (server: any, headers = server.headers) => ({
    url: server.url, method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', ...headers },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'notes_add_note', arguments: { text: 'from an agent' } } }),
  });
  const call = `const { url, ...how } = JSON.parse(process.argv[1]); fetch(url, how).then(async (r) => console.log(r.status, await r.text()))`;
  assert.match(inside('node', '-e', call, JSON.stringify(request(servers.notes))), /^200 [^]*Saved note 1/);
  const [entry] = await hub.op('journal_read');
  assert.deepEqual([entry.endpoint, entry.key_label, entry.tool, entry.outcome], ['notes', 'Agent: Clerk', 'add_note', 'ok']);
  assert.deepEqual((await hub.op('endpoint_get', { id: notes.endpointId })).agents, [{ id, name: 'Clerk' }]);

  // The address answers nobody else, and no longer the agent once the endpoint is taken from it.
  const status = async ({ url, ...how }: ReturnType<typeof request>) => (await fetch(url, how)).status;
  assert.equal(await status(request(servers.notes)), 200);
  assert.equal(await status(request(servers.notes, {})), 403);
  assert.equal(await status(request(servers.notes, { Authorization: `Bearer ${notes.key}` })), 403, 'a key is for the public address');
  assert.equal(await status(request({ ...servers.notes, url: servers.notes.url.replace(/\d+$/, '1') })), 403, 'nor for another endpoint');
  await hub.op('agent_update', { id, name: 'Former clerk', endpoint_ids: [] });
  await running(id);
  assert.equal(await status(request(servers.notes)), 403);
  assert.throws(() => inside('cat', '/etc/claude-code/managed-mcp.json'), /No such file/);
  assert.match(inside('cat', '/etc/claude-code/CLAUDE.md'), /You are Former clerk,/);

  // An endpoint that is removed is gone from its agents.
  await hub.op('agent_update', { id, endpoint_ids: [notes.endpointId] });
  await hub.op('endpoint_remove', { id: notes.endpointId });
  assert.deepEqual((await hub.op('agent_get', { id })).endpoint_ids, []);
});

test('A-20: an agent whose folder cannot be made is not left behind', async () => {
  const agents = path.join(hub.dataDir, 'agents');
  const before = await hub.op('agent_list');
  fs.chmodSync(agents, 0o500);
  await assert.rejects(create('No room'), /The folder of the agent could not be made/);
  fs.chmodSync(agents, 0o755);
  assert.deepEqual((await hub.op('agent_list')).map((a: any) => a.name), before.map((a: any) => a.name));
  await hub.op('agent_remove', { id: await create('No room') });
});

test('A-20: all agents have the same sign-in to Claude, but one with a token of its own', async () => {
  const token = async (id: number) => (await (await fetch(await address(id))).json() as any).claude;
  const files = changed('server.mjs', (s) => `console.log('signs in with', process.env.CLAUDE_CODE_OAUTH_TOKEN);\n${s}`);
  const [one, own] = [await create('Signed in', { idle_s: 300 }), await create('Own account', { files, env: [{ name: 'CLAUDE_CODE_OAUTH_TOKEN', value: 'its own', secret: true }], idle_s: 300 })];
  assert.equal(await token(one), undefined);
  assert.equal(await token(own), 'its own');
  assert.match((await hub.op('agent_get', { id: own })).output, /signs in with \*{8}/);

  // What Claude Code keeps of a sign-in in one agent is there for all of them, also when that agent
  // is gone, but not for the one with its own token.
  const inside = (id: number, script: string) => docker('exec', container(id), 'sh', '-c', script);
  assert.equal(inside(one, 'echo "$CLAUDE_SECURESTORAGE_CONFIG_DIR $ANTHROPIC_CONFIG_DIR"'), '/var/sign-in /var/sign-in');
  inside(one, 'echo made-up > /var/sign-in/.credentials.json');
  await hub.op('agent_remove', { id: one });
  const later = await create('Created later', { idle_s: 300 });
  await running(later);
  assert.equal(inside(later, 'cat /var/sign-in/.credentials.json'), 'made-up');
  assert.doesNotMatch(inside(own, 'env; ls /var'), /sign-in/);
});

test('HA-6: a request that offers another protocol than WebSocket is served as usual', async () => {
  const status = await new Promise<number>((resolve, reject) => {
    const req = http.request({ host: 'localhost', port: hub.port, path: '/api/session', headers: { Connection: 'Upgrade, HTTP2-Settings', Upgrade: 'h2c', 'HTTP2-Settings': 'AAMAAABkAAQAoAAAAAIAAAAA' } }, (res) => { res.resume(); resolve(res.statusCode!); });
    req.on('error', reject);
    req.end();
  });
  assert.equal(status, 200);
});
