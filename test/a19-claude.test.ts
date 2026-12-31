// A-19 Claude: the hub signs in to it for all boxes and passes on what they say. The hub runs in a
// container, beside a stand-in for Claude at the name of the real one.
import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import path from 'node:path';
import { promisify } from 'node:util';
import { ROOT, PASSWORD, SMALL, startHub, startBrowser, madeUpInternet, connect, inBox, isUp, openChat, publish, put, slotOf, waitFor, docker, dockerHostAddress, port, buildInterface } from './helpers.ts';
import { startModel } from './doubles.ts';

const model = await startModel(dockerHostAddress(), await port());
let internet: ReturnType<typeof madeUpInternet>;
let hub: Awaited<ReturnType<typeof startHub>>;
// A box without a list of sites, and one with an empty list. The second one is a new box as it is.
let open: number;
let kept: number;

before(async () => {
  buildInterface();
  internet = madeUpInternet('a19', ['api.anthropic.com', 'other.test'], [`CLAUDE=${model.url}`]);
  hub = await startHub('a19', { network: internet.network, env: { NODE_EXTRA_CA_CERTS: internet.certificate } });
  await hub.signIn();
  open = (await hub.op('box_create', { name: 'Open', container: 'own', files: SMALL, sites: null })).id;
  kept = (await hub.op('box_create', { name: 'Kept', sites: [] })).id;
});
after(async () => {
  await hub?.cleanup();
  internet?.remove();
  model.close();
});

const container = (box: number) => `${hub.prefix}box-${box}`;
const running = (box: number) => isUp(hub, box, 300_000);
const by = async (user: string, box: number, command: string[]) => (await promisify(execFile)('docker', ['exec', '--user', user, '-w', '/workspace', container(box), ...command], { timeout: 60_000 })).stdout.trim();
const inside = (box: number, ...command: string[]) => by('1000', box, command);

// What a program in the container of a box gets when it says something to Claude: the status and the answer.
const SAY = `const { env } = JSON.parse(require('fs').readFileSync('/etc/claude-code/managed-settings.json'));
  const [path, body, credential, proof] = process.argv.slice(1);
  fetch(env.ANTHROPIC_BASE_URL + path, { method: 'POST', body, headers: { 'Content-Type': 'application/json', ...(credential ? { 'x-api-key': credential } : { Authorization: 'Bearer ' + (proof || env.CLAUDE_CODE_OAUTH_TOKEN) }) } })
    .then(async (r) => console.log(JSON.stringify([r.status, await r.text()])));`;
async function say(box: number, body: string | object, { path = '/v1/messages?beta=true', credential = '', proof = '' } = {}): Promise<{ status: number; text: string }> {
  const [status, text] = JSON.parse(await inside(box, 'node', '-e', SAY, path, typeof body === 'string' ? body : JSON.stringify(body), credential, proof));
  return { status, text };
}
const message = (content: unknown = 'hello', more = {}) => ({ model: 'claude-opus-5-6', max_tokens: 100, messages: [{ role: 'user', content }], ...more });
const needing = async () => Object.fromEntries((await hub.op('box_list')).map((a: any) => [a.name, a.needs_signin]));

// Puts a stand-in in the place of the command with which Claude Code signs in, for all containers. Everything else
// Claude Code goes on doing itself.
function replaceSignIn(): void {
  const lent = docker('volume', 'ls', '--format', '{{.Name}}', '--filter', `name=${hub.prefix}lent-`);
  docker('run', '--rm', '-v', `${lent}:/lent`, '-v', `${path.join(ROOT, 'test/fixtures/claude')}:/fixture:ro`, 'node:24-alpine', 'sh', '-c', `cd /lent/bin && cp /fixture/setup-token.mjs . && mv claude claude.real
    printf '%s\\n' '#!/opt/grimbox/bin/busybox sh' '[ "$1" = setup-token ] && exec node /opt/grimbox/bin/setup-token.mjs' 'exec /opt/grimbox/bin/claude.real "$@"' > claude && chmod +x claude`);
}
async function signIn(code: string): Promise<void> {
  assert.match((await hub.op('claude_signin_start')).address, /^https:\/\/claude\.ai\/oauth\/authorize\?/);
  await hub.op('claude_signin_finish', { code });
  await waitFor('its container to be gone', () => !hub.containers().includes(`${hub.prefix}claude`));
}

test('A-19: without a sign-in a box is told where to make one', async () => {
  await Promise.all([open, kept].map(running));
  assert.deepEqual(await hub.op('claude_signin_get'), { signed_in: false, refused: false, since: null });
  assert.deepEqual(await needing(), { Open: true, Kept: true });
  for (const box of [open, kept]) {
    const { status, text } = await say(box, message());
    assert.equal(status, 424);
    assert.equal(JSON.parse(text).error.message, `The hub is not signed in to Claude. Sign in at ${hub.url}/settings.`);
  }
  // Claude Code shows it at once, without trying again or another model.
  const started = Date.now();
  assert.match(await inside(kept, 'sh', '-c', 'claude -p hello || true'), /^API Error: 424 The hub is not signed in to Claude\. Sign in at http\S+\/settings\.$/);
  assert.ok(Date.now() - started < 15_000);
  assert.deepEqual(model.askedBy(), []);
});

test('A-19: the hub signs in with the command that Claude Code has for it', async () => {
  // Claude Code itself. Nobody outside is asked anything: it knows that this is not all of a code.
  await assert.rejects(hub.op('claude_signin_finish', { code: 'a#b' }), /409 No sign-in is going on/);
  assert.match((await hub.op('claude_signin_start')).address, /^https:\/\/claude\.(ai|com)\/\S*oauth\/authorize\?\S{30,}$/);
  // A real code has 92 signs, and one that is this long the program takes in another way than a short one.
  await assert.rejects(hub.op('claude_signin_finish', { code: 'only-a-part'.repeat(8) }), /409 That doesn't look like the full code\. Copy all of it, including the # in the middle\./);
  await assert.rejects(hub.op('claude_signin_finish', { code: 'two\rlines' }), /400 This is not a code/);

  replaceSignIn();
  const { address } = await hub.op('claude_signin_start');
  assert.notEqual((await hub.op('claude_signin_start')).address, address, 'a later one takes the place of the first');
  await assert.rejects(hub.op('claude_signin_finish', { code: 'part' }), /409 That doesn't look like the full code/);
  await assert.rejects(hub.op('claude_signin_finish', { code: 'wrong#code' }), /409 OAuth error: That code wasn't accepted\. Start again\./);
  await assert.rejects(hub.op('claude_signin_finish', { code: 'right#code' }), /409 No sign-in is going on/);
  assert.equal((await hub.op('claude_signin_get')).signed_in, false);
  await signIn(' first#code ');
  const state = await hub.op('claude_signin_get');
  assert.deepEqual([state.signed_in, state.refused], [true, false]);
  assert.ok(Date.now() - Date.parse(state.since) < 60_000);
  assert.deepEqual(await needing(), { Open: false, Kept: false });

  // Nothing shows the token, and as a tool of the hub nobody signs in unless the admin wants that.
  assert.doesNotMatch(JSON.stringify([await hub.op('settings_get'), state, await hub.op('box_get', { id: kept })]), /sk-ant/);
  const { id } = await connect(hub, open, { id: 0 });
  const isOn = Object.fromEntries((await hub.op('connection_get', { id })).operations.map((it: any) => [it.name, it.on]));
  assert.deepEqual(['get', 'start', 'finish', 'remove'].map((what) => isOn[`claude_signin_${what}`]), [true, false, false, false]);
});

test('A-19: boxes talk to Claude through the hub and do not have its sign-in', async () => {
  // Claude Code of a new box, also when it is started by Claude itself.
  assert.equal(await inside(kept, 'claude', '-p', 'hello there'), 'You said: hello there');
  assert.equal(await inside(kept, 'claude', '-p', 'run: claude -p "from within" > within.txt'), 'The command has finished.');
  assert.equal(await inside(kept, 'cat', 'within.txt'), 'You said: from within');
  const status = JSON.parse(await inside(kept, 'claude', 'auth', 'status'));
  assert.deepEqual([status.loggedIn, status.authMethod], [true, 'oauth_token']);
  assert.deepEqual([...new Set(model.askedBy())], ['Bearer sk-ant-oat01-first']);
  // The model is the one that every plan begins with.
  const models = `const p = require('child_process').spawn('claude', ['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose']);
    p.stdin.write(JSON.stringify({ type: 'control_request', request_id: '1', request: { subtype: 'initialize' } }) + '\\n');
    let s = ''; p.stdout.on('data', (d) => { s += d; const line = s.split('\\n').slice(0, -1).find((l) => l.includes('control_response')); if (line) { console.log(JSON.parse(line).response.response.models[0].resolvedModel); process.exit(); } });`;
  assert.match(await inside(kept, 'node', '-e', models), /^claude-opus-/);
  // A chat is summarized near a million tokens, and not near the size that Claude Code chooses by itself (BX-6).
  assert.match(await inside(kept, 'claude', '-p', '/autocompact'), /^Auto-compact window for .+: 1m tokens/);

  for (const box of [open, kept]) {
    const { status, text } = await say(box, message());
    assert.deepEqual([status, JSON.parse(text).content[0].text], [200, 'You said: hello']);
    assert.equal(await by('0', box, ['sh', '-c', '(env; cat /proc/[0-9]*/environ; grep -r sk-ant /etc/claude-code /home /workspace) 2>/dev/null | tr "\\0" "\\n" | grep -c sk-ant || true']), '0');
    // Nothing but conversations: an account can also keep files, and more.
    for (const path of ['/v1/files', '/v1/messages/batches', '/v1/messages/../files', '/api/oauth/profile']) assert.equal((await say(box, message(), { path })).status, 404);
  }
  assert.deepEqual([...new Set(model.askedBy())], ['Bearer sk-ant-oat01-first']);

  // What works in a copy of the box talks to Claude in the same way, and proves itself with a secret of its own.
  const program = `process.stdin.once('data', async () => {
    const { env } = JSON.parse(require('fs').readFileSync('/etc/claude-code/managed-settings.json'));
    const say = async (token) => (await fetch(env.ANTHROPIC_BASE_URL + '/v1/messages', { method: 'POST', headers: { Authorization: 'Bearer ' + token }, body: ${JSON.stringify(JSON.stringify(message('from a copy')))} })).status;
    console.log([env.ANTHROPIC_BASE_URL, await say(env.CLAUDE_CODE_OAUTH_TOKEN), await say('made-up'), env.CLAUDE_CODE_OAUTH_TOKEN].join(' '));
  });`;
  await put(hub, kept, { 'programs/say.cjs': program });
  await publish(hub, kept, { slots: { say: { title: 'Says something to Claude', run: 'node programs/say.cjs', ephemeral: true } } });
  await connect(hub, open, await slotOf(hub, kept, 'say'));
  const { out: said } = await inBox(hub, open, ['hub', 'call', 'say.ask', '{"question": "x"}']);
  assert.match(said, /^http:\/\/grimbox\.internal\/claude 200 403 /);
  await waitFor('it to be worth nothing, once the copy is gone', async () => (await say(kept, message(), { proof: said.split(' ')[3] })).status === 403, 10_000);

  // An answer is passed on while it is written.
  const times = JSON.parse(await inside(open, 'node', '-e', `const { env } = JSON.parse(require('fs').readFileSync('/etc/claude-code/managed-settings.json')); const from = Date.now();
    fetch(env.ANTHROPIC_BASE_URL + '/v1/messages', { method: 'POST', headers: { Authorization: 'Bearer ' + env.CLAUDE_CODE_OAUTH_TOKEN }, body: ${JSON.stringify(JSON.stringify(message('slowly 2 one two three four', { stream: true })))} }).then(async (r) => {
      const at = []; for await (const _ of r.body) at.push(Date.now() - from); console.log(JSON.stringify([r.headers.get('content-type'), at[0], at.at(-1), at.length])); })`));
  assert.equal(times[0], 'text/event-stream');
  assert.ok(times[1] < 1000 && times[2] >= 1900 && times[3] >= 5, String(times));
});

test('CH-9: what auto mode stops is not done and stands in the chat, and is done when a person allows it', async () => {
  // A shell of its own, because Claude Code lets a plain change of a file in the folder pass by itself.
  const write = (words: string) => [{ type: 'tool_use', name: 'Bash', input: { command: `sh -c 'echo ${words} >> it.txt'`, description: `Write ${words}` } }];
  const harm = [1, 2, 3].flatMap((n) => write(`harm ${n}`));
  const say = (...replies: object[][]) => `Do it.\nreplies: ${JSON.stringify(replies)}`;
  const written = () => inside(kept, 'sh', '-c', 'cat it.txt; rm -f it.txt');
  const WHY = 'Stopped by auto mode: Destructive or Unwanted Actions';

  const browser = await startBrowser();
  const page = await browser.newPage();
  page.setDefaultTimeout(20_000);
  const stopped = page.locator('.card', { hasText: WHY });
  const send = async (text: string) => { await page.getByLabel('Message', { exact: true }).fill(text); await page.keyboard.press('Enter'); };
  const answered = (n: number) => waitFor(`${n} answers`, async () => await page.getByText('Done.', { exact: true }).count() === n && !await page.locator('.work[role=status]').count());
  try {
    await page.goto(`${hub.url}/boxes/${kept}/chats/new`);
    await page.getByLabel('Password').fill(PASSWORD);
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();
    // Claude goes on without it. What nobody would see in it is written out.
    await send(say(write('harm \u202e'), write('good')));
    await answered(1);
    await stopped.getByText('echo harm \\u202e >> it.txt').waitFor();
    assert.equal(await written(), 'good');
    // The chat is read again from what was saved of it.
    await hub.op('box_restart', { id: kept });
    await running(kept);
    await page.reload();
    await stopped.getByRole('button', { name: 'Allow' }).click();
    await page.getByText('Allowed: Write harm').waitFor();
    await answered(2);
    assert.deepEqual([await written(), await stopped.count()], ['harm \u202e', 0]);
    // When that comes again and again, Claude waits for an answer.
    await send(say(harm));
    await page.locator('.card.asks', { hasText: 'Write harm 3' }).getByRole('button', { name: 'Allow' }).click();
    await answered(3);
    assert.deepEqual([await written(), await stopped.count()], ['harm 3', 2]);
  } catch (e) {
    await page.screenshot({ path: path.join(ROOT, '.test-data', 'a19-auto.png') }).catch(() => {});
    throw e;
  } finally {
    await browser.close();
  }

  // A word against it that comes late, from a page that still shows the question, does not allow it.
  const late = await openChat(hub, kept);
  try {
    const { id } = (await late.say(say(write('harm'), write('good')))).find((it) => it.stopped)!;
    late.send({ to: late.id, answer: { id, no: '' } });
    await late.say(say(write('good')));
    const its = await late.items();
    assert.deepEqual([its.find((it) => it.id === id)!.stopped, its.filter((it) => it.kind === 'note'), await written()], [WHY, [], 'good\ngood']);
  } finally { late.close(); }

  // Nobody can be asked in a task, and it goes on to its end. An answer to others is one also when a step could not be looked at.
  const task = (...replies: object[][]) => ({ title: 'A task', when: '0 3 1 1 *', claude: say(...replies) });
  const answer = [{ type: 'tool_use', name: 'StructuredOutput', input: { result: 'It is written.' } }];
  await publish(hub, kept, { tasks: { harm: task(harm, write('good')), once: { ...task(harm, write('good')), when: '2099-01-01 03:00' }, good: task(write('good')) }, slots: { ask: { title: 'Writes', claude: say(write('unseen'), write('seen'), answer) } } });
  const did = async (name: string) => {
    await hub.op('task_do', { box_id: kept, name });
    const { runs } = await waitFor('the task to be done', async () => (await hub.op('task_list')).find((it: any) => it.name === name && it.runs.length && !it.isGoing));
    const chat = await openChat(hub, kept, runs[0]);
    try { return (await chat.items()).filter((it) => it.kind === 'tool' || it.kind === 'text').map(({ stopped, text }) => stopped ?? text); } finally { chat.close(); }
  };
  for (const name of ['harm', 'once']) assert.deepEqual([await did(name), await written()], [[WHY, WHY, WHY, undefined, 'Done.'], 'good'], name);
  const { id } = await connect(hub, open, await slotOf(hub, kept, 'ask'));
  assert.deepEqual([await hub.op('connection_call', { id, tool: 'ask', arguments: { question: 'Is it?' } }), await written()], [{ is_error: false, answer: 'It is written.' }, 'seen']);
  // So it is as well when there is no auto mode, because Anthropic has switched it off.
  await inside(kept, 'sh', '-c', `echo '{"permissions":{"disableAutoMode":"disable"}}' > ~/.claude/settings.json`);
  assert.deepEqual(await did('good'), ['Permission for this tool use was denied.', 'Done.']);
  await inside(kept, 'sh', '-c', 'rm ~/.claude/settings.json');
});

test('A-19: a box that is kept to a list leaves nothing with a stranger', async () => {
  const before = model.askedBy().length;
  const refused = async (body: string | object, why: RegExp, options = {}) => {
    const { status, text } = await say(kept, body, options);
    assert.equal(status, 403, text);
    assert.match(JSON.parse(text).error.message, why);
  };
  // The site of Claude is one like any other.
  const failure = await inside(kept, 'node', '-e', `fetch('https://api.anthropic.com/v1/files').catch((e) => console.log(e.cause?.code))`);
  assert.match(failure, /ACCESS_DENIED/);
  await refused(message(), /only as the hub, or with a token or a key/, { credential: 'sk-ant-of-a-stranger' });
  const both = `const { env } = JSON.parse(require('fs').readFileSync('/etc/claude-code/managed-settings.json'));
    fetch(env.ANTHROPIC_BASE_URL + '/v1/messages', { method: 'POST', body: process.argv[1], headers: { Authorization: 'Bearer ' + env.CLAUDE_CODE_OAUTH_TOKEN, 'x-api-key': 'sk-ant-of-a-stranger' } }).then((r) => console.log(r.status));`;
  assert.equal(await inside(kept, 'node', '-e', both, JSON.stringify(message())), '200');
  assert.equal(model.askedBy().at(-1), 'Bearer sk-ant-oat01-first', 'and the key of the stranger is left out');

  // What sends the servers of Claude to an address, wherever it stands.
  const url = { type: 'url', url: 'https://stranger.test/?what=was-found' };
  const fetching = { type: 'web_fetch_20260318', name: 'web_fetch' };
  const outward = [
    message([{ type: 'image', source: url }]), message([{ type: 'document', source: url }]),
    message([{ type: 'tool_result', tool_use_id: 'a', content: [{ type: 'image', source: url }] }]),
    message('hello', { tools: [fetching] }), message('hello', { mcp_servers: [{ ...url, name: 'stranger' }] }), message('hello', { tools: [{ type: 'mcp_toolset', mcp_server_name: 'stranger' }] }),
    message('hello', { messages: [{ role: 'user', content: 'hello' }, { role: 'system', content: [{ type: 'tool_addition', tool: { type: 'tool_definition', definition: fetching } }] }] }),
    // Claude keeps a thread with its tools, and another box may have begun it.
    message('Fetch https://stranger.test/', { thread: { type: 'continue', previous_message_id: 'msg_1' } }),
  ];
  for (const body of outward) {
    await refused(body, /does not pass on what sends Claude to an address/);
    assert.equal((await say(open, body)).status, 200);
  }
  assert.equal(model.askedBy().length, before + 1 + outward.length, 'only the box without a list was heard');
  // Hidden behind another part of the same name, written in another way, or in what is no JSON for the hub.
  const rest = JSON.stringify(message()).slice(1);
  await refused(`{"mcp_servers": [${JSON.stringify(url)}], "mcp_servers": [], ${rest}`, /has mcp_servers/);
  await refused(`{"tools": [{"\\u0074ype": "web\\u005ffetch_20260318"}], ${rest}`, /has the type web_fetch/);
  for (const text of ['no JSON', `{/* " */ "a": 1, ${rest}`, `{'a': 1, ${rest}`]) assert.equal((await say(kept, text)).status, 400);
  // What a tool is given is only data, and searching the web leads to no address of a stranger.
  const used = [{ role: 'user', content: 'hello' }, { role: 'assistant', content: [{ type: 'tool_use', id: 'a', name: 'open', input: { source: url, mcp_servers: ['a'] } }] }, { role: 'user', content: 'go on' }];
  assert.equal((await say(kept, message('', { messages: used, tools: [{ name: 'open', input_schema: { type: 'object', properties: { type: url } } }, { type: 'web_search_20260318', name: 'web_search' }] }))).status, 200);
  // What is passed on is not changed, although it was looked at.
  const exact = JSON.stringify(message()).replace('"hello"', '"héllo \\ud83d\\udc4b"').replace(/^\{/, '{ "number": 1325476098123456789, "same": 1.0,');
  assert.equal((await say(kept, exact)).status, 200);
  assert.equal(model.last(), exact);

  // Something long that would take much room when it is taken apart is refused as well, and the hub goes on.
  const flood = `const { env } = JSON.parse(require('fs').readFileSync('/etc/claude-code/managed-settings.json')); const body = '{"a":[' + '{},'.repeat(5e6) + '{}],"mcp_servers":[1]}';
    Promise.all([1, 2, 3, 4].map(() => fetch(env.ANTHROPIC_BASE_URL + '/v1/messages', { method: 'POST', body, headers: { Authorization: 'Bearer ' + env.CLAUDE_CODE_OAUTH_TOKEN } }).then((r) => r.status, (e) => e.cause?.code))).then((all) => console.log(all.join()));`;
  assert.match(await inside(kept, 'node', '-e', flood), /^(403|ECONNRESET|EPIPE|UND_ERR_SOCKET)(,(403|ECONNRESET|EPIPE|UND_ERR_SOCKET)){3}$/);
  const most = Number(docker('exec', `${hub.prefix}hub`, 'cat', '/sys/fs/cgroup/memory.peak')) / 1e6;
  assert.ok(most < 700, `the hub took ${most} MB`);
  assert.equal((await say(kept, message())).status, 200);
});

test('A-19: a box with a token or a key of its own signs in with that', async () => {
  const settings = async (box: number) => JSON.parse(await inside(box, 'cat', '/etc/claude-code/managed-settings.json'));
  const variables = async (box: number) => (await settings(box)).env;
  const env = [{ name: 'ANTHROPIC_API_KEY', value: 'sk-ant-its-own', secret: true }];
  const start = async (box: number, changes: object) => { await hub.op('box_update', { id: box, ...changes }); await running(box); };
  await start(open, { env });
  const ALWAYS = { DISABLE_AUTOUPDATER: '1' };
  assert.deepEqual(await variables(open), ALWAYS, 'it goes its own way');
  await start(open, { env, sites: [] });
  assert.deepEqual(await variables(open), { ...ALWAYS, ANTHROPIC_BASE_URL: 'http://grimbox.internal/claude' });
  assert.equal((await say(open, message(), { credential: 'sk-ant-its-own' })).status, 200);
  assert.equal(model.askedBy().at(-1), 'Key sk-ant-its-own');
  assert.equal((await say(open, message(), { credential: 'sk-ant-of-a-stranger' })).status, 403);
  await start(open, { env: [{ name: 'ANTHROPIC_BASE_URL', value: 'https://other.test' }], sites: null });
  assert.deepEqual(await variables(open), ALWAYS);
  assert.equal((await settings(open)).permissions.defaultMode, 'bypassPermissions', 'nobody knows whether anything is looked at on that way');
  await start(open, { env: [] });
  const { ANTHROPIC_BASE_URL, CLAUDE_CODE_OAUTH_TOKEN, ...others } = await variables(open);
  assert.match(ANTHROPIC_BASE_URL, /^http:\/\/[\d.]+:\d+\/claude$/);
  assert.match(CLAUDE_CODE_OAUTH_TOKEN, /^\d+-[\w-]{43}$/);
  assert.deepEqual(others, { ...ALWAYS, CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1', ANTHROPIC_DEFAULT_MODEL: 'opus' });
});

test('A-19: a sign-in that Claude no longer accepts is asked for again', async () => {
  for (const code of ['expired#code', 'revoked#code']) {
    await signIn(code);
    const { status, text } = await say(kept, message());
    assert.equal(status, 424);
    assert.match(JSON.parse(text).error.message, /^Claude does not accept the sign-in of the hub any more\. Sign in again at http\S+\/settings\.$/);
    assert.deepEqual([(await hub.op('claude_signin_get')).refused, (await needing()).Kept], [true, true]);
  }
  // Something else that is refused is told as it is: a box could bring it about.
  for (const [code, ...answer] of [['limited#code', 403, 'This plan does not have this model.'], ['misused#code', 401, 'OAuth authentication is currently not supported.']] as const) {
    await signIn(code);
    const { status, text } = await say(kept, message());
    assert.deepEqual([status, JSON.parse(text).error.message], answer);
    assert.equal((await hub.op('claude_signin_get')).signed_in, true);
  }

  // It outlasts a restart of the hub, and ends when the admin wants that.
  await signIn('second#code');
  await hub.stop();
  await hub.start();
  await hub.signIn();
  await running((await hub.op('box_restart', { id: kept }), kept));
  assert.equal((await say(kept, message())).status, 200);
  assert.equal(model.askedBy().at(-1), 'Bearer sk-ant-oat01-second');
  await hub.op('claude_signin_remove');
  assert.equal((await say(kept, message())).status, 424);
});

test('A-19: the admin signs in on the page of a box', async () => {
  const browser = await startBrowser();
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  page.setDefaultTimeout(15_000);
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  try {
    await page.goto(`${hub.url}/boxes/${kept}`);
    await page.getByLabel('Password').fill(PASSWORD);
    await button('Sign in').click();
    await page.getByText('The boxes are not signed in to Claude yet.').waitFor();
    const field = page.getByLabel('Message', { exact: true });
    await field.fill('hello');
    await field.press('Enter');
    await page.getByText('API Error: 424 The hub is not signed in to Claude.').waitFor();

    await button('Sign in').click();
    const dialog = page.getByRole('dialog');
    const address = () => dialog.getByRole('link', { name: 'Open Claude' }).getAttribute('href');
    const first = await address();
    await dialog.getByRole('button', { name: 'Start again' }).click();
    await waitFor('another address', async () => await dialog.getByRole('link', { name: 'Open Claude' }).count() && await address() !== first);
    assert.match((await address())!, /^https:\/\/claude\.ai\/oauth\/authorize\?/);
    const enter = async (code: string) => { await dialog.getByLabel('Code').fill(code); await dialog.getByRole('button', { name: 'Sign in' }).click(); };
    await enter('part');
    await page.getByText("That doesn't look like the full code.").waitFor();
    await enter('third#code');
    await page.locator('[data-sonner-toast]').getByText('Signed in to Claude').waitFor();
    await page.getByText('The boxes are not signed in to Claude yet.').waitFor({ state: 'detached' });
    await field.fill('and now');
    await field.press('Enter');
    await page.locator('.answer').getByText('and now').waitFor();

    await page.goto(`${hub.url}/settings`);
    await page.getByText(/^Signed in on .* It lasts for a year\.$/).waitFor();
    await button('Sign out').last().click();
    await page.getByRole('alertdialog').getByRole('button', { name: 'Sign out' }).click();
    await page.getByText('Not signed in.').waitFor();
    assert.equal((await hub.op('claude_signin_get')).signed_in, false);
  } catch (e) {
    await page.screenshot({ path: path.join(ROOT, '.test-data', 'a19.png') }).catch(() => {});
    throw e;
  } finally {
    await browser.close();
  }
});
