// A-16 Containers: what a box runs in, from the build of its image to its removal. A stand-in answers in place of the
// model.
import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { startHub, SMALL, askingModel, call, clientOf, connect, docker, dockerHostAddress, inBox, isUp, keepImage, makeBox, openChat, port, slotOf, waitFor } from './helpers.ts';
import { startModel } from './doubles.ts';

const hub = await startHub('a16');
const model = await startModel(dockerHostAddress(), await port());
before(() => hub.signIn());
after(async () => { model.close(); await hub.cleanup(); });

const SECRET = 'kept-from-the-others';
const env = [...askingModel(model), { name: 'TOKEN', value: SECRET, secret: true }];
const container = (id: number) => `${hub.prefix}box-${id}`;
const data = (id: number, ...names: string[]) => path.join(hub.dataDir, 'boxes', String(id), ...names);
const get = (id: number) => hub.op('box_get', { id });
const state = async (id: number) => (await get(id)).state;
const asleep = (id: number) => waitFor('the box to sleep', async () => (await state(id)) === 'asleep', 30_000);
const dockerfile = (...lines: string[]) => [{ path: 'Dockerfile', content: `FROM node:24-alpine\n${lines.map((line) => `${line}\n`).join('')}` }];
const create = async (name: string, more: object = {}): Promise<number> => (await hub.op('box_create', { name, env, sites: null, ...more })).id;
// What a command printed that Claude ran.
const ran = (items: { kind: string; result?: string }[]) => items.find(({ kind }) => kind === 'tool')?.result ?? JSON.stringify(items);

test('A-16: Claude works in a standard container, in one with a browser, and in one that is made from any image', async () => {
  await keepImage('browser');
  const [standard, browser, alpine, bare] = await Promise.all([
    create('Standard'), create('Browser', { container: 'browser' }), create('Alpine', { container: 'own', files: SMALL }),
    // There is not even a shell in it.
    create('Bare', { container: 'own', files: [{ path: 'Dockerfile', content: 'FROM node:24-alpine AS source\nFROM scratch\nCOPY --from=source /etc/alpine-release /etc/\n' }] }),
  ]);
  const LOOK = 'run: id -u; uname -r; pwd; echo "in $CHAT_ID of $TOKEN" | cut -c 1-3; hub | head -1; command -v git agent-browser node apk | tr "\\n" " "';
  const has = { [standard]: ['git', 'node'], [browser]: ['git', 'agent-browser', 'node'], [alpine]: ['git', 'node', 'apk'], [bare]: [] };
  await Promise.all(Object.entries(has).map(async ([box, commands]) => {
    const id = Number(box);
    await isUp(hub, id);
    const chat = await openChat(hub, id);
    const answer = await chat.say(LOOK);
    chat.close();
    const [user, kernel, folder, own, offers, found = ''] = ran(answer).split('\n');
    assert.deepEqual([user, folder, own, offers], ['1000', '/workspace', 'in ', 'You offer nothing.'], ran(answer));
    assert.match(kernel, /gvisor/i);
    assert.deepEqual(found.trim().split(' ').filter(Boolean).map((file) => path.basename(file)), commands);
    assert.match(answer.at(-1)!.text!, /The command has finished/);
  }));

  // BX-3, RUN-9, RUN-11: gVisor without the filter of Docker, its limits, and nothing of the machine but its two folders, and what
  // the hub brings, which it may only read.
  const [made] = JSON.parse(docker('inspect', container(standard)));
  assert.equal(made.HostConfig.Runtime, 'runsc');
  assert.deepEqual(made.HostConfig.SecurityOpt, ['seccomp=unconfined']);
  assert.deepEqual([made.HostConfig.NanoCpus, made.HostConfig.Memory], [2_000_000_000, 4 * 1024 ** 3]);
  assert.deepEqual(made.Mounts.map((m: any) => [m.Type === 'volume' ? m.Name.replace(/-\w+$/, '') : m.Source, m.Destination, m.RW]).sort(), [
    [data(standard, 'files'), '/workspace', true], [data(standard, 'home'), '/home/agent', true], [data(standard, 'published'), '/published', false], [data(standard, 'mail'), '/mail', false], [data(standard, 'system'), '/etc/claude-code', false], [`${hub.prefix}lent`, '/opt/grimbox', false],
  ].sort());
  for (const place of ['/opt/grimbox/mine', '/etc/claude-code/mine', '/published/mine', '/mail/mine']) assert.throws(() => docker('exec', '--user', '0', container(standard), 'touch', place), /Read-only/);
  // RUN-8: a container that somebody starts from this image is not taken for one of the hub.
  assert.equal(JSON.parse(docker('inspect', made.Config.Image))[0].Config.Labels?.['grimbox.hub'], undefined);

  // The choice can be changed later, and the folders stay.
  await inBox(hub, bare, ['/opt/grimbox/bin/busybox', 'sh', '-c', 'echo kept > /workspace/note.txt']);
  await hub.op('box_update', { id: bare, container: 'standard' });
  await isUp(hub, bare);
  assert.equal((await inBox(hub, bare, ['sh', '-c', 'cat note.txt; ls /etc/debian_version'])).out, 'kept\n/etc/debian_version');
  assert.equal(docker('images', '-q', `${hub.prefix}box-${bare}`), '', 'the image that it had is of no use any more');
  assert.deepEqual((await get(bare)).files, []);

  // BX-12: removing a box ends its container and deletes its folders and its image. What several share stays.
  await hub.op('box_remove', { id: alpine });
  assert.deepEqual([docker('ps', '-aq', '--filter', `name=${container(alpine)}$`), fs.existsSync(data(alpine)), docker('images', '-q', `${hub.prefix}box-${alpine}`)], ['', false, '']);
  await hub.op('box_remove', { id: standard });
  await hub.op('box_remove', { id: browser });
  assert.notEqual(docker('images', '-q', `${hub.prefix}box-standard`), '');
  await hub.op('box_remove', { id: bare });
});

test('BX-4: a container of the admin lies on a standard one, and takes only the room of what it adds', async () => {
  const id = await create('Adds', { container: 'own', files: [{ path: 'Dockerfile', content: 'FROM standard\nUSER root\nRUN echo hello > /etc/greeting\nUSER agent\n' }] });
  await isUp(hub, id);
  assert.match((await inBox(hub, id, ['sh', '-c', 'cat /etc/greeting; id -un; command -v uv'])).out, /^hello\nagent\n\S+\/uv$/);
  assert.doesNotMatch((await inBox(hub, id, ['cat', '/etc/claude-code/CLAUDE.md'])).out, /starts with this command/);
  const layersOf = (owner: string): string[] => JSON.parse(docker('image', 'inspect', docker('images', '-q', `${hub.prefix}box-${owner}`), '--format', '{{json .RootFS.Layers}}'));
  const [its, shared] = [layersOf(String(id)), layersOf('standard')];
  assert.deepEqual([its.slice(0, shared.length), its.length], [shared, shared.length + 1]);
  await hub.op('box_remove', { id });
});

test('A-16: an image that is being built is waited for, and one that cannot start says why until it is corrected', async () => {
  const slow = await create('Slow', { container: 'own', files: dockerfile(`RUN sleep 4 # ${Date.now()}`) });
  assert.equal(await state(slow), 'starting', 'nobody waits for it');
  const chat = await openChat(hub, slow);
  const answer = await chat.say('Is anybody there?');
  assert.ok(chat.heard.some((m) => m.doing === 'Starting the box'), 'who says something meanwhile is told so');
  assert.equal(answer.at(-1)!.text, 'You said: Is anybody there?');
  chat.close();
  await hub.op('box_remove', { id: slow });

  // What it is made from is wrong, once in the build and once at the start.
  const failure = async (id: number): Promise<string> => { await waitFor('the failure', async () => (await get(id)).error); return (await get(id)).error; };
  const broken = await create('Broken', { container: 'own', files: dockerfile('RUN echo the reason is this >&2 && false') });
  assert.match(await failure(broken), /the reason is this/);
  await hub.op('box_update', { id: broken, files: dockerfile('USER stranger') });
  assert.match(await failure(broken), /stranger/);
  // BX-8: nobody who comes starts it again.
  const told = await openChat(hub, broken);
  told.send({ to: told.id, say: { id: crypto.randomUUID(), text: 'Hello?' } });
  await waitFor('the chat to say so', () => told.heard.some((m) => [m.item, ...m.chat?.items ?? []].some((item) => /could not be started.*Its page says why/.test(item?.text ?? ''))));
  told.close();
  assert.equal(await state(broken), 'asleep');
  assert.match((await hub.op('box_list')).find((b: any) => b.id === broken).error, /stranger/);
  // Corrected, it works.
  await hub.op('box_update', { id: broken, files: SMALL });
  await isUp(hub, broken);
  assert.equal((await get(broken)).error, null);
  await hub.op('box_remove', { id: broken });

  // Nobody waits either for a build that is no longer needed: it is given up.
  const step = `sleep 60 # ${Date.now()}`;
  const long = await create('Long', { container: 'own', files: dockerfile(`RUN ${step}`) });
  const building = () => docker('ps', '--no-trunc', '--format', '{{.Command}}').split('\n').filter((c) => c.includes(step)).length;
  await waitFor('the build', () => building() === 1);
  const asked = Date.now();
  await hub.op('box_remove', { id: long });
  assert.ok(Date.now() - asked < 5000, `it took ${Date.now() - asked} ms`);
  await waitFor('the build to end', () => building() === 0);
});

test('A-16: a box sleeps when nothing goes on in it, and wakes with everything that was in it', async () => {
  const id = await makeBox(hub, 'Sleeper', {
    env, files: { 'programs/echo.mjs': 'process.stdin.once("data", (d) => console.log(JSON.parse(d).question));' },
    offers: { slots: { echo: { title: 'Echo', run: 'node programs/echo.mjs' } } }, idle_s: 3,
  });
  const chat = await openChat(hub, id);
  await chat.say('run: sleep 5; echo first > note.txt');
  assert.equal(await state(id), 'running', 'it is awake for as long as Claude works, which is longer than its idle time');
  // The page of its chats is still open.
  await asleep(id);
  assert.deepEqual(hub.containers().filter((name) => name.includes(`box-${id}`)), []);
  // What was said is read without waking it.
  assert.equal((await chat.items())[0].text, 'run: sleep 5; echo first > note.txt');
  assert.equal(await state(id), 'asleep');
  assert.match(ran(await chat.say('run: cat note.txt')), /^first/);
  assert.match(model.last(), /echo first > note.txt/, 'Claude knows what was said before');
  chat.close();
  await asleep(id);
  // A call wakes it as well when what answers works in the box itself.
  const caller = await makeBox(hub, 'Caller');
  await connect(hub, caller, await slotOf(hub, id, 'echo'));
  const client = await clientOf(hub, caller, 'echo');
  assert.equal(await call(client, 'ask', { question: 'Are you awake?' }), 'Are you awake?');
  assert.equal(await state(id), 'running');
  await client.close();
  await hub.op('box_remove', { id });
});

test('BX-10: a terminal in the box, beside everything else that goes on there', async () => {
  const id = await makeBox(hub, 'Terminal', { env });
  await hub.op('box_terminal_start', { id });
  await hub.op('box_terminal_resize', { id, columns: 90, rows: 20 });
  let screen = '';
  const shows = async (what: RegExp) => { while (!what.test(screen)) { const r = await hub.op('box_terminal_read', { id }); assert.ok(!r.ended, `${r.message} ${screen}`); screen += r.output; } screen = ''; };
  // It begins with Claude Code, and goes on with a shell.
  await shows(/bypass permissions on/);
  const chat = await openChat(hub, id);
  assert.equal((await chat.say('Meanwhile here')).at(-1)!.text, 'You said: Meanwhile here');
  chat.close();
  await hub.op('box_terminal_write', { id, input: '/exit' });
  await shows(/Exit/);
  await hub.op('box_terminal_write', { id, input: '\r' });
  await shows(/\/workspace \$ $/);
  await hub.op('box_terminal_write', { id, input: 'stty size; uname -r; echo $TERM; id -u\r' });
  await shows(/20 90[^]*gvisor[^]*xterm-256color[^]*1000/);
  await hub.op('box_terminal_write', { id, input: 'exit\r' });
  for (let r; !r?.ended;) r = await hub.op('box_terminal_read', { id });
  await assert.rejects(hub.op('box_terminal_write', { id, input: 'x' }), /No terminal is running here/);

  // Opened anew in another window, it is that window's: the first one is told, and leaves it alone.
  const first = { id, ...(await hub.op('box_terminal_start', { id })) };
  await waitFor('the terminal', async () => (await hub.op('box_terminal_read', first)).output);
  const second = { id, ...(await hub.op('box_terminal_start', { id })) };
  assert.deepEqual(await hub.op('box_terminal_read', first), { output: '', ended: true, message: 'The terminal was started anew elsewhere.' });
  await assert.rejects(hub.op('box_terminal_write', { ...first, input: 'exit\r' }), /started anew elsewhere/);
  await hub.op('box_terminal_end', first);
  await waitFor('the second terminal', async () => (await hub.op('box_terminal_read', second)).output);
  // Whoever closes it ends it, with what runs in it. So does the box when it is started again.
  const terminals = () => inBox(hub, id, ['sh', '-c', 'ps -o args | grep -c "[d]angerously-skip-permissions$"']).then(({ out }) => Number(out));
  await waitFor('Claude Code', async () => (await terminals()) === 1);
  await hub.op('box_terminal_end', second);
  await waitFor('nothing to be left of it', async () => (await terminals()) === 0);
  const third = { id, ...(await hub.op('box_terminal_start', { id })) };
  await waitFor('the third terminal', async () => (await hub.op('box_terminal_read', third)).output);
  await hub.op('box_restart', { id });
  for (let r; !r?.ended;) r = await hub.op('box_terminal_read', third);
  await isUp(hub, id);
  await hub.op('box_remove', { id });
});

test('A-16: a box whose folder cannot be made is not left behind', async () => {
  const boxes = path.join(hub.dataDir, 'boxes');
  const names = async () => (await hub.op('box_list')).map((b: any) => b.name);
  const before = await names();
  fs.chmodSync(boxes, 0o500);
  await assert.rejects(create('No room'), /The folder of the box could not be made/);
  fs.chmodSync(boxes, 0o755);
  assert.deepEqual(await names(), before);
  const id = await create('No room', { container: 'own', files: SMALL });
  await assert.rejects(create('No room'), /Another box has this name/);
  await hub.op('box_remove', { id });
});
