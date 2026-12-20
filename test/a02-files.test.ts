// A-2 Files server: built by the hub from a list of files with a Dockerfile (classic builder).
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { startHub, mcpClient, textOf, exampleFiles, docker, confirmTools } from './helpers.ts';

const hub = await startHub('a02');
after(() => hub.cleanup());

test('A-2: files server from adding to a journaled call', async () => {
  await hub.signIn();
  const server = await hub.op('server_create', { name: 'Notes', kind: 'files', files: exampleFiles('notes') });
  const conn = await hub.op('connection_create', { name: 'notes', server_id: server.id, values: {} });
  const detail = await hub.op('connection_get', { id: conn.id });
  assert.equal(detail.error, null);
  assert.ok(detail.tools.length >= 4);
  assert.ok(detail.tools.every((t: any) => !t.confirmed && !t.enabled), 'tools arrive turned off');
  const images = docker('images', '--format', '{{.Repository}}', '--filter', `reference=${hub.prefix}server-*`);
  assert.ok(images.includes(`${hub.prefix}server-${server.id}`), 'the hub built the image itself');

  await confirmTools(hub, conn.id);
  await hub.op('tool_enable', { connection_id: conn.id });
  const ep = await hub.op('endpoint_create', { name: 'files' });
  await hub.op('endpoint_attach', { endpoint_id: ep.id, connection_id: conn.id });
  const { key } = await hub.op('key_issue', { endpoint_id: ep.id, label: 'agent' });

  const client = await mcpClient(`${hub.url}/mcp/files`, key);
  const names = (await client.listTools()).tools.map((t) => t.name);
  assert.ok(names.includes('notes_add_note'));
  const r = await client.callTool({ name: 'notes_add_note', arguments: { text: 'hello' } });
  assert.equal(textOf(r), 'Saved note 1.');
  await client.close();

  const journal = await hub.op('journal_read');
  assert.ok(journal.some((e: any) => e.tool === 'add_note' && e.outcome === 'ok' && e.connection === 'notes'));

  // A server in use cannot be removed (SRV-10).
  await assert.rejects(hub.op('server_remove', { id: server.id }), /used by notes/);

  // CON-9: removing a connection stops its server and deletes its data; then the server can go, with its image.
  assert.equal(hub.containers().length, 1);
  await hub.op('connection_remove', { id: conn.id });
  assert.equal(hub.containers().length, 0, 'the server of the removed connection is stopped');
  assert.ok(!fs.existsSync(path.join(hub.dataDir, 'connections', String(conn.id))), 'its data is deleted');
  await hub.op('server_remove', { id: server.id });
  assert.equal(docker('images', '--format', '{{.Repository}}', '--filter', `reference=${hub.prefix}server-*`), '', 'the image the hub built is removed');
});

test('SRV-4: a Dockerfile is produced from a package name', async () => {
  const npm = await hub.op('server_files_from_package', { manager: 'npm', package: '@modelcontextprotocol/server-everything' });
  assert.match(npm.files[0].content, /npm install --omit=dev @modelcontextprotocol\/server-everything/);
  const py = await hub.op('server_files_from_package', { manager: 'pypi', package: 'mcp-server-fetch' });
  assert.match(py.files[0].content, /pip install --no-cache-dir mcp-server-fetch/);
  assert.match(py.files[0].content, /ENTRYPOINT \["mcp-server-fetch"\]/);
  // Nothing a shell would read as more than a package name gets into the Dockerfile.
  await assert.rejects(hub.op('server_files_from_package', { manager: 'pypi', package: 'pkg>=2' }), /package name/);
});
