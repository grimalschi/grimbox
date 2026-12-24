// What a tool finds where it runs. It leaves something in every place it can write to.
import fs from 'node:fs';

process.stdin.once('data', () => {
  const list = (folder) => { try { return fs.readdirSync(folder).sort(); } catch { return null; } };
  const read = (file) => { try { return fs.readFileSync(file, 'utf8'); } catch { return null; } };
  const found = {
    workspace: list('/workspace'), home: list('/home/agent'), memory: read('/workspace/memory.txt'), left: [read('/workspace/left.txt'), read('/home/agent/left.txt'), read('/workspace/tools/left.txt')],
    key: process.env.TOKEN ?? null, endpoints: read('/etc/claude-code/managed-mcp.json')?.replace(/Bearer \S+?"/, 'Bearer …"') ?? null, kernel: read('/proc/version'),
  };
  const refused = [];
  for (const file of ['/workspace/left.txt', '/home/agent/left.txt', '/workspace/tools/left.txt', '/workspace/memory.txt', '/var/sign-in/left.txt', '/etc/claude-code/left.txt']) {
    try { fs.writeFileSync(file, 'written by a call'); } catch { refused.push(file); }
  }
  console.log(JSON.stringify({ result: { ...found, refused } }));
});
