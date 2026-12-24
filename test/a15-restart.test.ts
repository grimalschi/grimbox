// A-15 Restart: configuration survives; no container of the earlier run is left behind.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { startHub, mcpClient, setupNotes, setupFunction, setRules, textOf, waitFor, ROOT } from './helpers.ts';

const hub = await startHub('a15');
after(() => hub.cleanup());

test('A-15: after an abrupt stop and a start, everything is there and leftovers are removed', async () => {
  await hub.signIn();
  const s = await setupNotes(hub);
  await setRules(hub, s.connectionId, 'send_message', { rate_count: 30, rate_period_s: 3600, approval: true });
  await hub.op('settings_update', { journal_days: 30, approval_wait_s: 600 });
  const fn = await setupFunction(hub, 'kept');
  assert.equal((await (await fetch(`${hub.url}/fn/kept/`)).json()).count, 1);

  const client = await mcpClient(s.endpointUrl, s.key);
  await client.callTool({ name: 'notes_add_note', arguments: { text: 'before restart' } });
  const pending = client.callTool({ name: 'notes_send_message', arguments: { channel: 'a', text: 'b' } }).catch((e) => e);
  await waitFor('a waiting request', async () => (await hub.op('approval_list')).waiting.length === 1);
  assert.equal(hub.containers().length, 2, 'the server and the function run');

  await hub.kill(); // nothing gets cleaned up
  void pending;
  assert.equal(hub.containers().length, 2, 'the containers outlived the hub');

  await hub.start();
  assert.match(hub.output(), /removed 2 container\(s\) left from an earlier run/);
  assert.equal(hub.containers().length, 0, 'no container from the earlier run');

  // AD-3: the sessions of the web interface end with the hub; the admin signs in again.
  await assert.rejects(hub.op('endpoint_list'), /401/);
  await hub.signIn();
  const conn = await hub.op('connection_get', { id: s.connectionId });
  const tool = conn.tools.find((t: any) => t.name === 'send_message');
  assert.equal(tool.approval, true);
  assert.equal(tool.rate_count, 30);
  assert.ok(conn.tools.every((t: any) => t.available));
  assert.equal((await hub.op('settings_get')).journal_days, 30);
  const approvals = await hub.op('approval_list');
  assert.equal(approvals.waiting.length, 0, 'waiting requests were cancelled (AP-10)');
  assert.equal(approvals.ended[0].status, 'cancelled');
  assert.equal((await hub.op('journal_read', { q: 'send_message' }))[0].approval, 'cancelled');
  assert.equal((await hub.op('function_get', { id: fn })).state, 'asleep');

  // EP-8: the agent keeps working with the same address and key, without being set up again.
  const r = await client.callTool({ name: 'notes_add_note', arguments: { text: 'after restart' } });
  assert.ok(!r.isError, textOf(r));
  assert.equal((await (await fetch(`${hub.url}/fn/kept/`)).json()).count, 2, 'the function kept its data');
  assert.equal(hub.containers().length, 2);
  await client.close();

  // RUN-7: a graceful stop stops the containers the hub started.
  await hub.stop();
  assert.equal(hub.containers().length, 0, 'stopping the hub stops its containers');
  await hub.start();
  await hub.signIn();
  assert.deepEqual((await hub.op('endpoint_list')).map((e: any) => e.name), ['admin', 'main']);
});

test('AD-3: the password is a deployment parameter; the hub started with another one takes only that', async () => {
  await hub.stop();
  await hub.start('another-password');
  await assert.rejects(hub.op('endpoint_list'), /401/, 'the session opened with the old password is over');
  await assert.rejects(hub.signIn('test-password'), /401/);
  await hub.signIn();
  assert.equal((await hub.op('endpoint_list')).length, 2);

  const without = spawnSync(process.execPath, [path.join(ROOT, 'src/main.ts')], { env: { ...process.env, GRIMBOX_ADMIN_PASSWORD: '' }, encoding: 'utf8' });
  assert.equal(without.status, 1, 'the hub does not start without a password');
  assert.match(without.stderr, /GRIMBOX_ADMIN_PASSWORD/);
});

test('DEP-7: a hub brings older data up to date and does not start on newer data', async () => {
  await hub.stop();
  const file = path.join(hub.dataDir, 'grimbox.db');
  const layout = (set?: number, change = '') => {
    const db = new DatabaseSync(file);
    try {
      if (set !== undefined) db.exec(`${change}; PRAGMA user_version = ${set}`);
      return (db.prepare('PRAGMA user_version').get() as { user_version: number }).user_version;
    } finally {
      db.close();
    }
  };
  const current = layout();
  assert.ok(current >= 1, 'the data says which layout it has');

  // Data of the time before the layout was counted, when there were no agents either: the hub
  // takes it over as it is and adds what is new.
  const sites = ['functions', 'connections'].map((table) => `ALTER TABLE ${table} DROP COLUMN sites; ALTER TABLE ${table} DROP COLUMN sites_approval;`).join(' ');
  layout(0, `${sites} ALTER TABLE functions DROP COLUMN approval_function_id; DROP TABLE agent_sessions; DROP INDEX connections_agent; ALTER TABLE connections DROP COLUMN agent_id; ALTER TABLE journal DROP COLUMN work; DROP TABLE agent_mailboxes; DROP TABLE emails; DROP TABLE mailboxes; DROP TABLE triggers; DROP TABLE agent_endpoints; DROP TABLE agents; DROP TABLE folders; ALTER TABLE approvals DROP COLUMN untold; ALTER TABLE approvals DROP COLUMN message;
    DELETE FROM tools WHERE name LIKE 'agent_%' OR name LIKE 'mailbox_%'`);
  await hub.start('another-password');
  await hub.signIn();
  assert.deepEqual((await hub.op('endpoint_list')).map((e: any) => e.name), ['admin', 'main'], 'nothing is lost');
  assert.deepEqual(await hub.op('agent_list'), []);
  // AD-11: an agent that was allowed the old operations is not given the new ones by the update.
  const own = (await hub.op('connection_list')).find((c: any) => c.name === 'grimbox').id;
  const { tools } = await hub.op('connection_get', { id: own });
  const enabled = (name: string) => tools.find((t: any) => t.name === name).enabled;
  assert.deepEqual(['agent_create', 'agent_terminal_start', 'mailbox_create', 'endpoint_list'].map(enabled), [false, false, false, true]);
  // ML-1: this one was given no domain for mail.
  assert.deepEqual(await hub.op('mailbox_list'), { domain: null, error: null, dns: { type: 'MX', name: null, value: null, priority: 10 }, mailboxes: [] });
  await assert.rejects(hub.op('mailbox_create', { name: 'bank' }), /has no domain for mail/);
  await hub.stop();
  assert.equal(layout(), current);

  // Data of a version that does not exist yet: this hub leaves it alone.
  layout(current + 1);
  const newer = spawnSync(process.execPath, [path.join(ROOT, 'src/main.ts')], {
    env: { ...process.env, GRIMBOX_ADMIN_PASSWORD: 'x', GRIMBOX_DATA: hub.dataDir, GRIMBOX_PORT: String(hub.port), GRIMBOX_DOCKER_PREFIX: hub.prefix }, encoding: 'utf8',
  });
  assert.equal(newer.status, 1);
  assert.match(newer.stderr, /written by a newer version of grimbox/);
  layout(current);
});
