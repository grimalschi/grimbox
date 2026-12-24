// A-29 Claude: the hub signs in to it for all hosted agents and passes on what they say. The hub runs in a
// container, beside a stand-in for Claude at the name of the real one.
import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import path from 'node:path';
import { promisify } from 'node:util';
import { chromium } from 'playwright';
import { ROOT, PASSWORD, startHub, madeUpInternet, exampleFiles, waitFor, docker, dockerHostAddress, port, buildInterface, keepImage, installPackages } from './helpers.ts';
import { startModel } from './doubles.ts';

const model = await startModel(dockerHostAddress(), port());
let internet: ReturnType<typeof madeUpInternet>;
let hub: Awaited<ReturnType<typeof startHub>>;
// An agent without a list of sites, and one with an empty list. The second one is a new agent as it is.
let open: number;
let kept: number;

before(async () => {
  buildInterface();
  installPackages('messenger');
  internet = madeUpInternet('a29', ['api.anthropic.com', 'other.test'], [`CLAUDE=${model.url}`]);
  hub = await startHub('a29', { network: internet.network, env: { NODE_EXTRA_CA_CERTS: internet.certificate } });
  await hub.signIn();
  open = (await hub.op('agent_create', { name: 'Open', files: exampleFiles('agent'), idle_s: 600, sites: null })).id;
  kept = (await hub.op('agent_create', { name: 'Kept', idle_s: 600, sites: [], sites_approval: false })).id;
});
after(async () => {
  await hub?.cleanup();
  internet?.remove();
  model.close();
});

const container = (agent: number) => `${hub.prefix}agent-${agent}`;
const running = (agent: number) => waitFor('the agent to run', async () => { const a = await hub.op('agent_get', { id: agent }); assert.equal(a.error, null); return a.state === 'running'; }, 300_000);
const inside = async (agent: number, ...command: string[]) => (await promisify(execFile)('docker', ['exec', '-w', '/workspace', container(agent), ...command], { timeout: 60_000 })).stdout.trim();

// What a program in the container of an agent gets when it says something to Claude: the status and the answer.
const SAY = `const { env } = JSON.parse(require('fs').readFileSync('/etc/claude-code/managed-settings.json'));
  const [path, body, credential] = process.argv.slice(1);
  fetch(env.ANTHROPIC_BASE_URL + path, { method: 'POST', body, headers: { 'Content-Type': 'application/json', ...(credential ? { 'x-api-key': credential } : { Authorization: 'Bearer ' + env.CLAUDE_CODE_OAUTH_TOKEN }) } })
    .then(async (r) => console.log(JSON.stringify([r.status, await r.text()])));`;
async function say(agent: number, body: string | object, { path = '/v1/messages?beta=true', credential = '' } = {}): Promise<{ status: number; text: string }> {
  const [status, text] = JSON.parse(await inside(agent, 'node', '-e', SAY, path, typeof body === 'string' ? body : JSON.stringify(body), credential));
  return { status, text };
}
const message = (content: unknown = 'hello', more = {}) => ({ model: 'claude-opus-5-6', max_tokens: 100, messages: [{ role: 'user', content }], ...more });
const needing = async () => Object.fromEntries((await hub.op('agent_list')).map((a: any) => [a.name, a.needs_signin]));

// While a sign-in goes on, puts a stand-in for Claude Code into the image that the hub has built for it.
// The next one uses it. When the hub is signed in, it removes the image.
const image = () => docker('images', '--format', '{{.Repository}}:{{.Tag}}', '--filter', `reference=${hub.prefix}claude`);
const replaceClaudeCode = () => docker('build', '-q', '-t', image(), path.join(ROOT, 'test/fixtures/claude'));
async function signIn(code: string): Promise<void> {
  await hub.op('claude_signin_start');
  replaceClaudeCode();
  assert.match((await hub.op('claude_signin_start')).address, /^https:\/\/claude\.ai\/oauth\/authorize\?/);
  await hub.op('claude_signin_finish', { code });
  await waitFor('its container and its image to be gone', () => !hub.containers().includes(`${hub.prefix}claude`) && !image());
}

test('A-29: without a sign-in an agent is told where to make one', async () => {
  await Promise.all([open, kept].map(running));
  assert.deepEqual(await hub.op('claude_signin_get'), { signed_in: false, refused: false, since: null });
  assert.deepEqual(await needing(), { Open: true, Kept: true });
  for (const agent of [open, kept]) {
    const { status, text } = await say(agent, message());
    assert.equal(status, 424);
    assert.equal(JSON.parse(text).error.message, `The hub is not signed in to Claude. Sign in at ${hub.url}/settings.`);
  }
  // Claude Code shows it at once, without trying again or another model.
  const started = Date.now();
  assert.match(await inside(kept, 'sh', '-c', 'claude -p hello || true'), /^API Error: 424 The hub is not signed in to Claude\. Sign in at http\S+\/settings\.$/);
  assert.ok(Date.now() - started < 15_000);
  assert.deepEqual(model.askedBy(), []);
});

test('A-29: the hub signs in with the command that Claude Code has for it', async () => {
  // Claude Code itself. Nobody outside is asked anything: it knows that this is not all of a code.
  await assert.rejects(hub.op('claude_signin_finish', { code: 'a#b' }), /409 No sign-in is going on/);
  assert.match((await hub.op('claude_signin_start')).address, /^https:\/\/claude\.(ai|com)\/\S*oauth\/authorize\?\S{30,}$/);
  // A real code has 92 signs, and one that is this long the program takes in another way than a short one.
  await assert.rejects(hub.op('claude_signin_finish', { code: 'only-a-part'.repeat(8) }), /409 That doesn't look like the full code\. Copy all of it, including the # in the middle\./);
  await assert.rejects(hub.op('claude_signin_finish', { code: 'two\rlines' }), /400 This is not a code/);

  keepImage(image(), 'claude');
  replaceClaudeCode();
  const { address } = await hub.op('claude_signin_start');
  assert.notEqual((await hub.op('claude_signin_start')).address, address, 'a later one takes the place of the first');
  await assert.rejects(hub.op('claude_signin_finish', { code: 'part' }), /409 That doesn't look like the full code/);
  await assert.rejects(hub.op('claude_signin_finish', { code: 'wrong#code' }), /409 OAuth error: That code wasn't accepted\. Start again\./);
  await assert.rejects(hub.op('claude_signin_finish', { code: 'right#code' }), /409 No sign-in is going on/);
  assert.equal((await hub.op('claude_signin_get')).signed_in, false);
  // DEP-7: what an older hub has kept stays until there is something in its place.
  const old = (command: string) => docker('exec', `${hub.prefix}hub`, 'sh', '-c', `cd /data/agents && ${command}`);
  old('mkdir -p sign-in && echo made-up > sign-in/.credentials.json');
  await hub.op('claude_signin_start');
  assert.match(old('ls'), /sign-in/);
  await signIn(' first#code ');
  assert.doesNotMatch(old('ls'), /sign-in/);
  const state = await hub.op('claude_signin_get');
  assert.deepEqual([state.signed_in, state.refused], [true, false]);
  assert.ok(Date.now() - Date.parse(state.since) < 60_000);
  assert.deepEqual(await needing(), { Open: false, Kept: false });

  // Nothing shows the token, and as a tool of the hub nobody signs in unless the admin wants that.
  assert.doesNotMatch(JSON.stringify([await hub.op('settings_get'), state, await hub.op('agent_get', { id: kept })]), /sk-ant/);
  const { tools } = await hub.op('connection_get', { id: (await hub.op('connection_list')).find((c: any) => c.name === 'grimbox').id });
  const isOn = Object.fromEntries(tools.map((t: any) => [t.name, t.enabled]));
  assert.deepEqual(['get', 'start', 'finish', 'remove'].map((what) => !!isOn[`claude_signin_${what}`]), [true, false, false, false]);
});

test('A-29: agents talk to Claude through the hub and do not have its sign-in', async () => {
  // Claude Code of a new agent, also when it is started by Claude itself.
  assert.equal(await inside(kept, 'claude', '-p', 'hello there'), 'You said: hello there');
  assert.equal(await inside(kept, 'claude', '-p', '--dangerously-skip-permissions', 'run: claude -p "from within" > within.txt'), 'The command has finished.');
  assert.equal(await inside(kept, 'cat', 'within.txt'), 'You said: from within');
  const status = JSON.parse(await inside(kept, 'claude', 'auth', 'status'));
  assert.deepEqual([status.loggedIn, status.authMethod], [true, 'oauth_token']);
  assert.deepEqual([...new Set(model.askedBy())], ['Bearer sk-ant-oat01-first']);
  // The model is the one that every plan begins with.
  const models = `const p = require('child_process').spawn('claude', ['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose']);
    p.stdin.write(JSON.stringify({ type: 'control_request', request_id: '1', request: { subtype: 'initialize' } }) + '\\n');
    let s = ''; p.stdout.on('data', (d) => { s += d; const line = s.split('\\n').slice(0, -1).find((l) => l.includes('control_response')); if (line) { console.log(JSON.parse(line).response.response.models[0].resolvedModel); process.exit(); } });`;
  assert.match(await inside(kept, 'node', '-e', models), /^claude-opus-/);
  // A chat is summarized near a million tokens, and not near the size that Claude Code chooses by itself (HA-16).
  assert.match(await inside(kept, 'claude', '-p', '/autocompact'), /^Auto-compact window for .+: 1m tokens/);

  for (const agent of [open, kept]) {
    const { status, text } = await say(agent, message());
    assert.deepEqual([status, JSON.parse(text).content[0].text], [200, 'You said: hello']);
    assert.equal(await inside(agent, 'sh', '-c', '(env; cat /proc/[0-9]*/environ; grep -r sk-ant /etc/claude-code /home /workspace --exclude-dir=node_modules) 2>/dev/null | tr "\\0" "\\n" | grep -c sk-ant || true'), '0');
    // Nothing but conversations: an account can also keep files, and more.
    for (const path of ['/v1/files', '/v1/messages/batches', '/v1/messages/../files', '/api/oauth/profile']) assert.equal((await say(agent, message(), { path })).status, 404);
  }
  assert.deepEqual([...new Set(model.askedBy())], ['Bearer sk-ant-oat01-first']);

  // What works for the agent beside it (HA-26) talks to Claude in the same way, and proves itself with a secret of its own.
  const program = `process.stdin.once('data', async () => {
    const { env } = JSON.parse(require('fs').readFileSync('/etc/claude-code/managed-settings.json'));
    const say = async (token) => (await fetch(env.ANTHROPIC_BASE_URL + '/v1/messages', { method: 'POST', headers: { Authorization: 'Bearer ' + token }, body: ${JSON.stringify(JSON.stringify(message('from a tool')))} })).status;
    console.log(JSON.stringify({ result: [env.ANTHROPIC_BASE_URL, await say(env.CLAUDE_CODE_OAUTH_TOKEN), await say('made-up')].join(' ') }));
  });`;
  await inside(kept, 'node', '-e', `const fs = require('fs'); fs.mkdirSync('tools', { recursive: true }); fs.writeFileSync('tools/say.cjs', process.argv[1]); fs.writeFileSync('tools/say.md', '---\\ndescription: Says something to Claude\\nstate: none\\nrun: node say.cjs\\n---\\n')`, program);
  assert.deepEqual(await hub.op('agent_tool_call', { agent_id: kept, tool: 'say' }), { is_error: false, answer: 'http://grimbox.internal/claude 200 403' });

  // An answer is passed on while it is written.
  const times = JSON.parse(await inside(open, 'node', '-e', `const { env } = JSON.parse(require('fs').readFileSync('/etc/claude-code/managed-settings.json')); const from = Date.now();
    fetch(env.ANTHROPIC_BASE_URL + '/v1/messages', { method: 'POST', headers: { Authorization: 'Bearer ' + env.CLAUDE_CODE_OAUTH_TOKEN }, body: ${JSON.stringify(JSON.stringify(message('slowly 2 one two three four', { stream: true })))} }).then(async (r) => {
      const at = []; for await (const _ of r.body) at.push(Date.now() - from); console.log(JSON.stringify([r.headers.get('content-type'), at[0], at.at(-1), at.length])); })`));
  assert.equal(times[0], 'text/event-stream');
  assert.ok(times[1] < 1000 && times[2] >= 1900 && times[3] >= 5, String(times));
});

test('A-29: an agent that is kept to a list leaves nothing with a stranger', async () => {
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
    // Claude keeps a thread with its tools, and another agent may have begun it.
    message('Fetch https://stranger.test/', { thread: { type: 'continue', previous_message_id: 'msg_1' } }),
  ];
  for (const body of outward) {
    await refused(body, /does not pass on what sends Claude to an address/);
    assert.equal((await say(open, body)).status, 200);
  }
  assert.equal(model.askedBy().length, before + 1 + outward.length, 'only the agent without a list was heard');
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

test('A-29: an agent with a token or a key of its own signs in with that', async () => {
  const variables = async (agent: number) => JSON.parse(await inside(agent, 'cat', '/etc/claude-code/managed-settings.json')).env;
  const env = [{ name: 'ANTHROPIC_API_KEY', value: 'sk-ant-its-own', secret: true }];
  const start = async (agent: number, changes: object) => { await hub.op('agent_update', { id: agent, ...changes }); await running(agent); };
  await start(open, { env });
  assert.deepEqual(await variables(open), {}, 'it goes its own way');
  await start(open, { env, sites: [] });
  assert.deepEqual(await variables(open), { ANTHROPIC_BASE_URL: 'http://grimbox.internal/claude' });
  assert.equal((await say(open, message(), { credential: 'sk-ant-its-own' })).status, 200);
  assert.equal(model.askedBy().at(-1), 'Key sk-ant-its-own');
  assert.equal((await say(open, message(), { credential: 'sk-ant-of-a-stranger' })).status, 403);
  await start(open, { env: [{ name: 'ANTHROPIC_BASE_URL', value: 'https://other.test' }], sites: null });
  assert.deepEqual(await variables(open), {});
  await start(open, { env: [] });
  const { ANTHROPIC_BASE_URL, CLAUDE_CODE_OAUTH_TOKEN, ...others } = await variables(open);
  assert.match(ANTHROPIC_BASE_URL, /^http:\/\/[\d.]+:\d+\/claude$/);
  assert.match(CLAUDE_CODE_OAUTH_TOKEN, /^[\w-]{43}$/);
  assert.deepEqual(others, { CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1', ANTHROPIC_DEFAULT_MODEL: 'opus' });
});

test('A-29: a sign-in that Claude no longer accepts is asked for again', async () => {
  for (const code of ['expired#code', 'revoked#code']) {
    await signIn(code);
    const { status, text } = await say(kept, message());
    assert.equal(status, 424);
    assert.match(JSON.parse(text).error.message, /^Claude does not accept the sign-in of the hub any more\. Sign in again at http\S+\/settings\.$/);
    assert.deepEqual([(await hub.op('claude_signin_get')).refused, (await needing()).Kept], [true, true]);
  }
  // Something else that is refused is told as it is: an agent could bring it about.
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
  await running((await hub.op('agent_restart', { id: kept }), kept));
  assert.equal((await say(kept, message())).status, 200);
  assert.equal(model.askedBy().at(-1), 'Bearer sk-ant-oat01-second');
  await hub.op('claude_signin_remove');
  assert.equal((await say(kept, message())).status, 424);
});

test('A-29: the admin signs in on the page of an agent', async () => {
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  page.setDefaultTimeout(15_000);
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  try {
    await page.goto(`${hub.url}/agents/${kept}`);
    await page.getByLabel('Password').fill(PASSWORD);
    await button('Sign in').click();
    await page.getByText('The agents are not signed in to Claude yet.').waitFor();
    const field = page.frameLocator('iframe').getByLabel('Message', { exact: true });
    await field.fill('hello');
    await field.press('Enter');
    await page.frameLocator('iframe').getByText('API Error: 424 The hub is not signed in to Claude.').waitFor();

    await button('Sign in').click();
    const dialog = page.getByRole('dialog');
    const address = () => dialog.getByRole('link', { name: 'Open Claude' }).getAttribute('href');
    const first = await address();
    replaceClaudeCode();
    await dialog.getByRole('button', { name: 'Start again' }).click();
    await waitFor('another address', async () => await dialog.getByRole('link', { name: 'Open Claude' }).count() && await address() !== first);
    assert.match((await address())!, /^https:\/\/claude\.ai\/oauth\/authorize\?/);
    const enter = async (code: string) => { await dialog.getByLabel('Code').fill(code); await dialog.getByRole('button', { name: 'Sign in' }).click(); };
    await enter('part');
    await page.getByText("That doesn't look like the full code.").waitFor();
    await enter('third#code');
    await page.getByText('Signed in to Claude').waitFor();
    await page.getByText('The agents are not signed in to Claude yet.').waitFor({ state: 'detached' });
    await field.fill('and now');
    await field.press('Enter');
    await page.frameLocator('iframe').locator('.answer').getByText('and now').waitFor();

    await page.goto(`${hub.url}/settings`);
    await page.getByText(/^Signed in on .* It lasts for a year\.$/).waitFor();
    await button('Sign out').last().click();
    await page.getByRole('alertdialog').getByRole('button', { name: 'Sign out' }).click();
    await page.getByText('Not signed in.').waitFor();
    assert.equal((await hub.op('claude_signin_get')).signed_in, false);
  } catch (e) {
    await page.screenshot({ path: path.join(ROOT, '.test-data', 'a25.png') }).catch(() => {});
    throw e;
  } finally {
    await browser.close();
  }
});
