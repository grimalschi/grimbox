// Puts a changed interface in place if it works: `bun restart.ts`. It is started on another port
// first and looked at. If something is wrong, that is printed and the running one is left alone.
// In a copy of the folder, and in the terminal of the hub, it only says whether the interface works.
import fs from 'node:fs';

const TRIAL = `http://localhost:${20_000 + Math.floor(Math.random() * 10_000)}/`;
// Set in the console of a chat, where an interface is running; not in the terminal of the hub.
const { INTERFACE_PORT } = process.env;
const LOG = '/tmp/interface.log';
const log = () => (fs.existsSync(LOG) ? fs.readFileSync(LOG, 'utf8') : '');

// Waits until something answers at an address, for as long as `running` says that it may.
async function answers(address: string, running = () => true): Promise<void> {
  for (const until = Date.now() + 20_000; Date.now() < until && running(); await Bun.sleep(100)) {
    if (await fetch(address).catch(() => undefined)) return;
  }
  throw new Error('The interface does not answer.');
}

// Loads a part of the interface as a browser would. What the page has from elsewhere is not looked at.
async function load(address: string, from = TRIAL): Promise<string> {
  const url = new URL(address, from);
  if (url.origin !== new URL(TRIAL).origin) return '';
  const answer = await fetch(url);
  if (!answer.ok) throw new Error(`${url} answers with status ${answer.status}.`);
  return answer.text();
}

// Starts the changed interface, and loads its page with everything the page asks for.
async function tryOut(): Promise<void> {
  if (!Bun.spawnSync(['bun', 'install', '--silent'], { stderr: 'inherit' }).success) throw new Error('Its packages cannot be installed.');
  const trial = Bun.spawn(['bun', 'server.ts'], { env: { ...process.env, PORT: new URL(TRIAL).port, TRIAL: '1' }, stdout: 'ignore', stderr: 'inherit' });
  try {
    await answers(TRIAL, () => trial.exitCode === null);
    // The scripts of the page with where they are from, and the page without what is in them.
    const scripts: [string, string][] = [];
    const page = (await load('')).replace(/(<script\b[^>]*>)([^]*?)<\/script>/g, (_, tag, script) => {
      if (!/ type="(?!module|text\/javascript)/.test(tag)) scripts.push([script, TRIAL]);
      return tag;
    });
    for (const [, tag, address] of page.matchAll(/<(link|script|img)\b[^>]*? (?:src|href)="([^"]+)"/g)) {
      const part = await load(address);
      if (tag === 'script') scripts.push([part, new URL(address, TRIAL).href]);
    }
    // Reading a script finds what is not written correctly in it, and what it loads in turn.
    for (const [script, from] of scripts) {
      for (const { path } of new Bun.Transpiler({ loader: 'js' }).scan(script).imports) if (/^[./]/.test(path)) await load(path, from);
    }
  } finally {
    trial.kill();
    await trial.exited;
  }
}

process.chdir(import.meta.dir);
try {
  await tryOut();
} catch (e) {
  // What was noticed here is told in a sentence; a mistake in a script with its place.
  console.error((e as Error).constructor === Error ? (e as Error).message : e);
  console.error('The changed interface does not work. The one that is running was left alone.');
  process.exit(1);
}
if (import.meta.dir !== '/workspace/interface') {
  console.log('This copy of the interface works.');
  process.exit();
}
if (!INTERFACE_PORT) {
  console.log('The interface works. The hub starts it when this terminal is closed.');
  process.exit();
}

const before = log().length;
// The first process of the container passes this on to start.sh.
process.kill(1, 'SIGHUP');
await Bun.sleep(1000);
try {
  await answers(`http://localhost:${INTERFACE_PORT}/`);
} catch {
  console.error('The interface worked when it was tried, but it did not come back. Nobody can open it now. Correct it and run this again.');
  process.exit(1);
}
// The pages that are open load the new interface, and report what goes wrong in them.
await Bun.sleep(3000);
const wrong = log().slice(before);
console.log(wrong ? `The interface is restarted, but this went wrong since:\n${wrong}` : 'The interface is restarted.');
