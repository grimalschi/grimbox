// worktree.ts: the hub of this worktree, which runs beside those of the others.
//
//   node dev/worktree.ts up      builds it, starts it, anew if it runs already, and prints its address. The
//                                first time it is given a copy of what the hub of the main checkout has.
//   node dev/worktree.ts remove  stops it and deletes everything it has.
//
// What the hub of the main checkout is started with stands in the file dev/.env there.
import { execFile, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as sleep } from 'node:timers/promises';
import { parseEnv, promisify } from 'node:util';

const IMAGE = 'node:24-slim';
const SOCKET = '/var/run/docker.sock';

const here = path.resolve(import.meta.dirname, '..');
const run = (command: string, args: string[], env = {}) =>
  execFileSync(command, args, { cwd: here, env: { ...process.env, ...env }, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] }).trim();
const docker = (...args: string[]) => run('docker', args);
const main = /^worktree (.+)/.exec(run('git', ['worktree', 'list', '--porcelain']))![1];
// In a worktree .git is a file.
const isMain = fs.statSync(path.join(here, '.git')).isDirectory();

// ---------- the port, by which everything of a worktree is told apart ----------

const PORTS = { first: 4801, count: 20 };
// Links from the ports that are taken to the worktrees that have them, whether their hubs run or not. They
// are the same for all clones of the repository, as the ports and the names in Docker are.
const taken = path.join(os.homedir(), '.local/state/grimbox-worktrees');
fs.mkdirSync(taken, { recursive: true });
const linkOf = (port: number) => path.join(taken, String(port));
const ownPort = () => fs.readdirSync(taken).map(Number).find((port) => fs.readlinkSync(linkOf(port)) === here);

const isFree = (port: number) => new Promise<boolean>((resolve) => {
  const server = net.createServer();
  server.once('error', () => resolve(false)).listen(port, '127.0.0.1', () => server.close(() => resolve(true)));
});

async function takePort(): Promise<number> {
  for (let port = PORTS.first; port < PORTS.first + PORTS.count; port++) {
    // One that leads nowhere is of a worktree that went without a word.
    if (fs.lstatSync(linkOf(port), { throwIfNoEntry: false }) && !fs.existsSync(linkOf(port))) clear(port);
    if (!(await isFree(port))) continue;
    // Of two that try at the same time one fails.
    try { fs.symlinkSync(here, linkOf(port)); return port; } catch {}
  }
  throw new Error(`The ports from ${PORTS.first} to ${PORTS.first + PORTS.count - 1} are all taken: ls -l ${taken}`);
}

// ---------- what a hub is started with ----------

type Settings = { password: string; port: number; address: string; prefix: string; data: string };

function ofMain(): Settings {
  const file = path.join(main, 'dev/.env');
  const given = fs.existsSync(file) ? parseEnv(fs.readFileSync(file, 'utf8')) : {};
  if (!given.GRIMBOX_ADMIN_PASSWORD) throw new Error(`Write into ${file} what the hub of the main checkout is started with: GRIMBOX_ADMIN_PASSWORD at least.`);
  const port = Number(given.GRIMBOX_PORT ?? 8080);
  return {
    password: given.GRIMBOX_ADMIN_PASSWORD,
    port,
    address: given.GRIMBOX_PUBLIC_URL ?? `http://localhost:${port}`,
    prefix: given.GRIMBOX_DOCKER_PREFIX ?? 'grimbox-',
    data: path.resolve(main, given.GRIMBOX_DATA ?? 'data'),
  };
}

const prefixOf = (port: number) => `grimbox-${port}-`;

function ofWorktree(port: number): Settings {
  const { password, address, port: theirs } = ofMain();
  return {
    password,
    port,
    // What leads to the port of the main hub leads to this one in the same way.
    address: address.includes(String(theirs)) ? address.replace(String(theirs), String(port)) : `http://localhost:${port}`,
    prefix: prefixOf(port),
    data: path.join(here, 'data'),
  };
}

// ---------- the copy ----------

// Copies what the hub of the main checkout has, while that goes on with it.
function copy({ data: to, prefix }: Settings): void {
  const { data: from, prefix: theirs } = ofMain();
  if (!fs.existsSync(path.join(from, 'grimbox.db'))) return console.log(`There is no data in ${from}, so this hub begins with none.`);
  console.log(`Copying ${from}`);
  // As root, because containers leave files that belong to others. That one changes meanwhile (1) is no failure.
  docker('run', '--rm', '-v', `${from}:/from:ro`, '-v', `${to}:/to`, IMAGE, 'bash', '-c',
    'set -o pipefail; tar -C /from --exclude="./grimbox.db*" --exclude=./rooms -c . | tar -C /to -x; [ $? -le 1 ]');
  const part = path.join(to, 'copy.db');
  fs.rmSync(part, { force: true });
  const original = new DatabaseSync(path.join(from, 'grimbox.db'), { readOnly: true });
  original.prepare('VACUUM INTO ?').run(part);
  original.close();
  // What the other hub has planned or begun it does itself. What renews a sign-in works once, so it stays there.
  const db = new DatabaseSync(part);
  db.exec(`
    UPDATE agents SET schedule = '[]';
    DELETE FROM approvals WHERE status = 'waiting' OR untold;
    UPDATE connections SET oauth = json_remove(oauth, '$.tokens.refresh_token');
  `);
  db.close();
  // With the images of the other hub the containers start at once.
  for (const image of docker('images', '--format', '{{.Repository}}:{{.Tag}}').split('\n')) {
    const name = image.startsWith(theirs) && /^(?:agent|function|server)-\d+:.+/.exec(image.slice(theirs.length));
    if (name) docker('tag', image, prefix + name[0]);
  }
  // Last, because with it the copy counts as made.
  fs.renameSync(part, path.join(to, 'grimbox.db'));
}

// ---------- the hub ----------

// Installs the packages, if others are wanted than there are, and builds the web interface. New agents are
// given the packages of their interface as well, as by the image of the hub: they start without fetching any.
function build(): Promise<unknown> {
  const [installed, wanted] = ['node_modules/.package-lock.json', 'package-lock.json'].map((file) => fs.statSync(path.join(here, file), { throwIfNoEntry: false })?.mtimeMs ?? 0);
  const install = installed < wanted ? 'npm ci --prefer-offline --no-audit --no-fund --loglevel=error && ' : '';
  const start = promisify(execFile);
  return Promise.all([
    start('sh', ['-c', `${install}npm run build -- --logLevel error`], { cwd: here }),
    start('docker', ['run', '--rm', '--user', `${process.getuid!()}`, '-e', 'HOME=/tmp', '-v', `${here}/agent:/agent`, 'oven/bun:1-slim', 'sh', '-c',
      'for folder in /agent/templates/*/interface; do cd $folder && bun install --frozen-lockfile --config=/agent/files/interface/bunfig.toml || exit; done']),
  ]);
}

function stop(name: string): void {
  if (!docker('ps', '-aq', '--filter', `name=^${name}$`)) return;
  docker('stop', '-t', '60', name);
  docker('rm', name);
}

async function up(): Promise<void> {
  const settings = isMain ? ofMain() : ofWorktree(ownPort() ?? await takePort());
  const { password, port, address, prefix, data } = settings;
  const building = build();
  fs.mkdirSync(data, { recursive: true });
  if (!isMain) {
    // The tests of several worktrees can run at once.
    fs.writeFileSync(path.join(here, '.env.test'), `GRIMBOX_TEST_PORT=${10_000 + (port - PORTS.first) * 200}\nGRIMBOX_DOCKER_PREFIX=${prefix}\n`);
    if (!fs.existsSync(path.join(data, 'grimbox.db'))) copy(settings);
  }
  await building;

  const name = `${prefix}hub`;
  stop(name);
  const env = {
    GRIMBOX_ADMIN_PASSWORD: password, GRIMBOX_PUBLIC_URL: address, GRIMBOX_DOCKER_PREFIX: prefix, GRIMBOX_DATA: data,
    GRIMBOX_HOST: '0.0.0.0', GRIMBOX_PORT: '8080', FRONT_PORT: String(port),
  };
  // In a container, as a hub is meant to be run, but with what is in this folder.
  run('docker', ['run', '-d', '--name', name, '--restart', 'unless-stopped', '--user', `${process.getuid!()}:${fs.statSync(SOCKET).gid}`,
    '-p', `127.0.0.1:${port}:${port}`, '-v', `${here}:${here}:ro`, '-w', here, '-v', `${data}:${data}`, '-v', `${SOCKET}:${SOCKET}`,
    ...Object.keys(env).flatMap((variable) => ['-e', variable]), IMAGE, 'node', '--import', './dev/front.ts', 'src/main.ts'], env);
  for (let tries = 0; tries < 150; tries++) {
    if (await fetch(`http://127.0.0.1:${port}/`).then(({ ok }) => ok, () => false)) return console.log(address);
    if (docker('inspect', '--format', '{{.RestartCount}}', name) !== '0') break;
    await sleep(200);
  }
  run('sh', ['-c', `docker logs --tail 20 ${name} >&2`]);
  docker('rm', '-f', name);
  throw new Error('The hub did not start.');
}

// Stops the hub at a port and gives the port back. What a hub or a test that was killed has left goes too.
function clear(port: number): void {
  stop(`${prefixOf(port)}hub`);
  for (const [list, drop] of [
    [['ps', '-a', '--format', '{{.Names}}'], ['rm', '-f']],
    [['network', 'ls', '--format', '{{.Name}}'], ['network', 'rm']],
    [['volume', 'ls', '--format', '{{.Name}}'], ['volume', 'rm']],
    [['images', '--format', '{{.Repository}}:{{.Tag}}'], ['rmi']],
  ]) {
    const own = docker(...list).split('\n').filter((name) => name.startsWith(prefixOf(port)));
    if (own.length) docker(...drop, ...own);
  }
  fs.rmSync(linkOf(port));
}

function remove(): void {
  if (isMain) throw new Error('This is the main checkout. What its hub has is what the others are copied from.');
  const port = ownPort();
  if (!port) return;
  clear(port);
  // As root too.
  docker('run', '--rm', '-v', `${here}:/worktree`, IMAGE, 'rm', '-rf', '/worktree/data', '/worktree/.test-data', '/worktree/.env.test');
}

const commands: Record<string, () => void | Promise<void>> = { up, remove };
try {
  const command = commands[process.argv[2]];
  if (!command) throw new Error('node dev/worktree.ts up | remove');
  await command();
} catch (e: any) {
  console.error(e.message);
  process.exit(1);
}
