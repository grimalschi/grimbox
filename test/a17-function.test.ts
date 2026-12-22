// A-17 Functions: an HTTP service of the admin's own that the hub runs in a container and publishes at /fn/<name>/.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { startHub, setupFunction, waitFor, exampleFiles } from './helpers.ts';

const hub = await startHub('a17');
after(() => hub.cleanup());

const call = (rest: string, init?: RequestInit) => fetch(`${hub.url}/fn/echo${rest}`, init);

test('A-17: a function answers at its address, sleeps, and wakes with its data', async () => {
  await hub.signIn();
  const fn = await setupFunction(hub, 'echo', [{ name: 'SECRET', value: 'kept-from-agents', secret: true }], { idle_s: 2 });
  let detail = await hub.op('function_get', { id: fn });
  assert.equal(detail.url, `${hub.url}/fn/echo/`);
  assert.equal(detail.error, null);
  assert.equal(detail.state, 'running', 'saving a function starts it once, to show a mistake at once (FN-9)');

  // FN-4, FN-5: no key is needed; the function receives the request without /fn/<name>, with what was sent.
  const first = await (await call('/hooks/telegram?chat=7', { method: 'POST', body: '{"update_id":1}', headers: { 'Content-Type': 'application/json' } })).json();
  assert.equal(first.method, 'POST');
  assert.equal(first.url, '/hooks/telegram?chat=7');
  assert.equal(first.body, '{"update_id":1}');
  assert.equal(first.prefix, '/fn/echo');
  assert.match(first.forwarded, new RegExp(`host=localhost:${hub.port};proto=http`));
  assert.equal(first.name, 'echo');
  assert.equal(first.secret_is_set, true, 'its environment variables reached it (FN-6)');
  assert.equal(first.count, 1);
  assert.equal((await (await call('')).json()).url, '/', 'the address without a path is the root of the function');
  assert.equal((await (await call('?a=1')).json()).url, '/?a=1');
  assert.equal((await (await call('/', { headers: { 'X-Custom': 'kept' } })).json()).custom, 'kept', 'headers are passed on');

  // The rest of the address reaches the function as it was sent, not tidied up.
  const raw = await new Promise<string>((resolve, reject) => {
    http.get({ host: 'localhost', port: hub.port, path: '/fn/echo/a/../b/%2e%2e?x=%2F' }, (res) => {
      let text = '';
      res.on('data', (c) => { text += c; });
      res.on('end', () => resolve(text));
    }).on('error', reject);
  });
  assert.equal(JSON.parse(raw).url, '/a/../b/%2e%2e?x=%2F');

  // The answer comes back as the function gave it: status, headers and body.
  const teapot = await call('/teapot');
  assert.equal(teapot.status, 418);
  assert.equal(teapot.headers.get('x-made-by'), 'the function');
  assert.equal(await teapot.text(), 'short and stout');

  // FN-11: an approval request reaches a function from the hub only; one sent to its public address is refused.
  assert.equal((await call('/', { method: 'POST', headers: { 'ce-type': 'grimbox.approval.ended', 'Content-Type': 'application/json' }, body: '{"id":1,"status":"approved","arguments":{}}' })).status, 403);
  const forged = await call('/', { method: 'POST', headers: { 'ce-type': 'grimbox.approval.requested', 'Content-Type': 'application/json' }, body: '{"id":1,"arguments":{"text":"auto"}}' });
  assert.equal(forged.status, 403);
  assert.ok(!fs.existsSync(path.join(hub.dataDir, 'functions', String(fn), 'events.jsonl')), 'the function never saw it');

  // FN-8: after the idle time the container is gone; the next request brings it back, with its data (FN-7).
  await waitFor('the container to be gone', () => hub.containers().length === 0, 30_000);
  assert.equal((await hub.op('function_get', { id: fn })).state, 'asleep');
  const folder = path.join(hub.dataDir, 'functions', String(fn));
  assert.match(fs.readFileSync(path.join(folder, 'last-stop.txt'), 'utf8'), /stopped after 5 requests/, 'the function was given the chance to save');
  const woken = await (await call('/again')).json();
  assert.equal(woken.count, 6);
  assert.equal(hub.containers().length, 1);

  // FN-13: what the container printed is shown with the function.
  detail = await hub.op('function_get', { id: fn });
  assert.match(detail.output, /listening on 8080/);
  assert.match(detail.output, /POST \/hooks\/telegram\?chat=7/);
  assert.match(detail.output, /GET \/again/);
  assert.equal(detail.env.find((e: any) => e.name === 'SECRET').value, '********');

  assert.equal((await fetch(`${hub.url}/fn/nothing/`)).status, 404);
});

test('FN-9, FN-10: a function that cannot start is kept with the reason, and its callers are told', async () => {
  const files = exampleFiles('function').map((f) => (f.path === 'server.mjs' ? { ...f, content: 'console.log("starting, then giving up"); process.exit(3);' } : f));
  const broken = await hub.op('function_create', { name: 'broken', kind: 'files', files, stop_s: 1 });
  assert.match(broken.error, /ended before it opened its port/);
  assert.match(broken.error, /starting, then giving up/, 'with what it printed');
  const detail = await hub.op('function_get', { id: broken.id });
  assert.equal(detail.state, 'asleep');
  const answer = await fetch(`${hub.url}/fn/broken/`);
  assert.equal(answer.status, 502);
  assert.match(await answer.text(), /could not serve the request/);

  // Corrected, it works: changing a function builds and starts it again.
  const fixed = await hub.op('function_update', { id: broken.id, files: exampleFiles('function') });
  assert.equal(fixed.error, null);
  assert.equal((await (await fetch(`${hub.url}/fn/broken/`)).json()).count, 1);

  await assert.rejects(hub.op('function_create', { name: 'Broken Name', kind: 'image', image: 'x' }), /lowercase letters/);
  await assert.rejects(hub.op('function_create', { name: 'echo', kind: 'files', files: exampleFiles('function') }), /Another function has this name/);

  // FN-12: removing a function stops its container and deletes its data.
  await hub.op('function_remove', { id: broken.id });
  assert.ok(!fs.existsSync(path.join(hub.dataDir, 'functions', String(broken.id))));
  assert.equal((await fetch(`${hub.url}/fn/broken/`)).status, 404);
});

test('RUN-1: a start that fails is made once for all who wait for it', async () => {
  // A function that notes each start in its data and gives up.
  const files = exampleFiles('function').map((f) => (f.path === 'server.mjs'
    ? { ...f, content: 'import fs from "node:fs";\nfs.appendFileSync("/data/starts", "x");\nprocess.exit(3);\n' } : f));
  const fn = await hub.op('function_create', { name: 'gives-up', kind: 'files', files, stop_s: 1 });
  const starts = () => fs.readFileSync(path.join(hub.dataDir, 'functions', String(fn.id), 'starts'), 'utf8').length;
  assert.equal(starts(), 1, 'saving it started it once');

  const answers = await Promise.all(Array.from({ length: 6 }, () => fetch(`${hub.url}/fn/gives-up/`)));
  assert.deepEqual(answers.map((r) => r.status), Array(6).fill(502));
  assert.equal(starts(), 2, 'six requests that arrived together shared one start');
  await hub.op('function_remove', { id: fn.id });
});
