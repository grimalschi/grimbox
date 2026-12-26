// A-22 Restart: what was configured is there; no container of the earlier run is left behind.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { startHub, isUp, setupNotes, textOf, waitFor, ROOT } from './helpers.ts';

const hub = await startHub('a22');
after(() => hub.cleanup());

test('A-22: after an abrupt stop and a start, everything is there and leftovers are removed', async () => {
  await hub.signIn();
  const s = await setupNotes(hub, { rules: { send_message: { approval: true, limit: '30 per hour' } } });
  await hub.op('settings_update', { journal_days: 30, approval_wait_s: 600, calls_per_hour: 40 });
  const client = await s.client();
  await client.callTool({ name: 'add_note', arguments: { text: 'before the restart' } });
  // Its caller does not hear the end of it.
  const pending = client.callTool({ name: 'send_message', arguments: { channel: 'a', text: 'b' } }).catch((e) => e);
  await waitFor('a waiting request', async () => (await hub.op('approval_list')).length === 1);
  assert.equal(hub.containers().length, 3, 'the two boxes and the server run');

  await hub.kill(); // nothing gets cleaned up
  void pending;
  assert.equal(hub.containers().length, 3, 'the containers outlived the hub');
  await hub.start();
  assert.match(hub.output(), /removed 3 container\(s\) left from an earlier run/);
  assert.deepEqual(hub.containers(), []);

  // AD-3: the sessions of the web interface end with the hub; the admin signs in again.
  await assert.rejects(hub.op('box_list'), /401/);
  await hub.signIn();
  const { tools, state } = await hub.op('connection_get', { id: s.connectionId });
  const tool = tools.find((t: any) => t.name === 'send_message');
  assert.deepEqual([tool.approval, tool.limit, state], [true, '30 per hour', 'asleep']);
  assert.deepEqual(await hub.op('settings_get'), { journal_days: 30, approval_wait_s: 600, calls_per_hour: 40 });
  // AP-3: what waited does not wait any more.
  assert.deepEqual(await hub.op('approval_list'), []);
  const [entry] = await hub.op('journal_read', { q: 'send_message' });
  assert.deepEqual([entry.approval, entry.outcome, entry.reason], ['cancelled', 'cancelled', 'The hub stopped meanwhile.']);

  // A box that runs again uses what it is connected to, whose box is not woken for that.
  await hub.op('box_restart', { id: s.userId });
  await isUp(hub, s.userId);
  const again = await s.client();
  assert.match(textOf(await again.callTool({ name: 'add_note', arguments: { text: 'after the restart' } })), /^Saved note /);
  assert.deepEqual((await hub.op('box_list')).map((box: any) => [box.name, box.state]), [['Notes of User', 'asleep'], ['User', 'running']]);
  await again.close();
  await client.close();

  // RUN-7: a graceful stop stops the containers that the hub started.
  await hub.stop();
  assert.deepEqual(hub.containers(), []);
  await hub.start();
  await hub.signIn();
  assert.equal((await hub.op('box_list')).length, 2);
});

test('AD-3: the password is a deployment parameter; the hub started with another one takes only that', async () => {
  await hub.stop();
  await hub.start('another-password');
  await assert.rejects(hub.op('box_list'), /401/, 'the session opened with the old password is over');
  await assert.rejects(hub.signIn('test-password'), /401/);
  await hub.signIn();
  assert.equal((await hub.op('box_list')).length, 2);

  const without = spawnSync(process.execPath, [path.join(ROOT, 'src/main.ts')], { env: { ...process.env, GRIMBOX_ADMIN_PASSWORD: '' }, encoding: 'utf8' });
  assert.equal(without.status, 1, 'the hub does not start without a password');
  assert.match(without.stderr, /GRIMBOX_ADMIN_PASSWORD/);
});

test('DEP-7: a hub does not start on newer data', async () => {
  await hub.stop();
  const file = path.join(hub.dataDir, 'grimbox.db');
  const layout = (set?: number) => {
    const db = new DatabaseSync(file);
    try {
      if (set !== undefined) db.exec(`PRAGMA user_version = ${set}`);
      return (db.prepare('PRAGMA user_version').get() as { user_version: number }).user_version;
    } finally {
      db.close();
    }
  };
  const current = layout();
  assert.ok(current >= 1, 'the data says which layout it has');

  // Data of a version that does not exist yet: this hub leaves it alone.
  layout(current + 1);
  const newer = spawnSync(process.execPath, [path.join(ROOT, 'src/main.ts')], {
    env: { ...process.env, GRIMBOX_ADMIN_PASSWORD: 'x', GRIMBOX_DATA: hub.dataDir, GRIMBOX_PORT: String(hub.port), GRIMBOX_DOCKER_PREFIX: hub.prefix }, encoding: 'utf8',
  });
  assert.equal(newer.status, 1);
  assert.match(newer.stderr, /written by a newer version of grimbox/);
  layout(current);
});
