// A-2 Files server: built by the hub from a list of files with a Dockerfile (classic builder).
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { startHub, mcpClient, textOf, exampleFiles, docker } from './helpers.ts';

const hub = await startHub('a02');
after(() => hub.cleanup());

test('A-2: files server from adding to a journaled call', async () => {
  await hub.setup();
  const server = await hub.api.post('/api/servers', { name: 'Notes', kind: 'files', files: exampleFiles('notes') });
  const conn = await hub.api.post('/api/connections', { name: 'notes', server_id: server.id, values: {} });
  const detail = await hub.api.get(`/api/connections/${conn.id}`);
  assert.equal(detail.error, null);
  assert.ok(detail.tools.length >= 4);
  assert.ok(detail.tools.every((t: any) => !t.confirmed && !t.enabled), 'tools arrive turned off');
  const images = docker('images', '--format', '{{.Repository}}', '--filter', `reference=${hub.prefix}server-*`);
  assert.ok(images.includes(`${hub.prefix}server-${server.id}`), 'the hub built the image itself');

  await hub.api.post(`/api/connections/${conn.id}/tools/confirm`, {});
  await hub.api.post(`/api/connections/${conn.id}/tools/enable`, { enabled: true });
  const ep = await hub.api.post('/api/endpoints', { name: 'files' });
  await hub.api.post(`/api/endpoints/${ep.id}/attachments`, { connection_id: conn.id });
  const { key } = await hub.api.post(`/api/endpoints/${ep.id}/keys`, { label: 'agent' });

  const client = await mcpClient(`${hub.url}/mcp/files`, key);
  const names = (await client.listTools()).tools.map((t) => t.name);
  assert.ok(names.includes('notes_add_note'));
  const r = await client.callTool({ name: 'notes_add_note', arguments: { text: 'hello' } });
  assert.equal(textOf(r), 'Saved note 1.');
  await client.close();

  const journal = await hub.api.get('/api/journal');
  assert.ok(journal.some((e: any) => e.tool === 'add_note' && e.outcome === 'ok' && e.connection === 'notes'));

  // A server in use cannot be removed (SRV-10).
  await assert.rejects(hub.api.del(`/api/servers/${server.id}`), /used by notes/);
});

test('SRV-4: a Dockerfile is produced from a package name', async () => {
  const npm = await hub.api.post('/api/servers/package', { manager: 'npm', package: '@modelcontextprotocol/server-everything' });
  assert.match(npm.files[0].content, /npm install --omit=dev @modelcontextprotocol\/server-everything/);
  const py = await hub.api.post('/api/servers/package', { manager: 'pypi', package: 'mcp-server-fetch' });
  assert.match(py.files[0].content, /pip install --no-cache-dir mcp-server-fetch/);
  assert.match(py.files[0].content, /ENTRYPOINT \["mcp-server-fetch"\]/);
});
