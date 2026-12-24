// The browser of an agent as the admin uses it (HA-31): an ordinary Chrome on a screen that the hub passes
// on to a page. The hub runs this in a container of its own, made like that of the agent. It begins with
// the session of the browser of the agent: its cookies, and what sites keep in the local storage. At the
// end the hub asks what has changed in it.
import { Database } from 'bun:sqlite';
import fs from 'node:fs';
import net from 'node:net';

type Cookie = { name: string; value: string; domain: string; path: string; expires: number; session: boolean; secure: boolean; httpOnly: boolean; sameSite?: string; priority?: string; partitionKey?: unknown };
type Item = { name: string; value: string };
type Session = { cookies: Cookie[]; origins: { origin: string; localStorage: Item[] }[] };

const { PORT, WINDOW_KEY } = process.env;
const DISPLAY = ':5';
const SCREEN = 5905;
// With a number of our own choice, and nobody connected there, Chrome is a browser like any other to the
// sites. Some let nobody sign in to one that a program drives.
const CHROME = 9333;
const PROFILE = '/tmp/profile';
// The home of the agent, where its browser keeps the session. Here it can only be read.
const SESSION = '/agent/.agent-browser/sessions/v2@.main.main.json';
const STORAGE = '/agent/.config/browser/Default/Local Storage';
const PAGE_MS = 5000;

// The window closes by itself when nobody looks at it any more, and when somebody has left it open.
const UNSEEN_MS = 30_000;
const UNUSED_MS = 10 * 60_000;
let closing: Timer;
function closeIn(ms: number): void {
  clearTimeout(closing);
  closing = setTimeout(() => process.exit(), ms);
}
closeIn(UNSEEN_MS);

// ---------- the screen and Chrome ----------

const run = (...command: string[]) => Bun.spawn(command, { env: { ...process.env, DISPLAY }, stdout: 'ignore', stderr: 'ignore' });
const screen = () => net.connect(SCREEN, '127.0.0.1');

run('Xvnc', DISPLAY, '-geometry', '1280x800', '-depth', '24', '-SecurityTypes', 'None', '-localhost', '-rfbport', String(SCREEN));
while (!await new Promise((resolve) => { const s = screen().on('connect', () => { s.destroy(); resolve(true); }).on('error', () => resolve(false)); })) await Bun.sleep(50);
// It gives every window of Chrome the whole screen, the ones that sites open for a sign-in too.
run('matchbox-window-manager', '-use_titlebar', 'no');

// Chrome would offer to keep passwords, in a profile that is thrown away. Whoever closes the last page
// has another, with the cookies that would end there.
fs.mkdirSync(`${PROFILE}/Default`, { recursive: true });
fs.writeFileSync(`${PROFILE}/Default/Preferences`, JSON.stringify({ credentials_enable_service: false, profile: { password_manager_enabled: false }, session: { restore_on_startup: 1 } }));
try { fs.cpSync(STORAGE, `${PROFILE}/Default/Local Storage`, { recursive: true }); } catch { /* The agent has not used its browser yet. */ }
void (async () => {
  for (;;) {
    await run('google-chrome-stable', `--user-data-dir=${PROFILE}`, `--remote-debugging-port=${CHROME}`, '--password-store=basic',
      '--no-first-run', '--no-default-browser-check', '--allow-browser-signin=false', '--disable-dev-shm-usage', '--disable-features=Translate').exited;
    await Bun.sleep(300);
  }
})();

// ---------- the session ----------

type Ask = (method: string, params?: object, page?: string) => Promise<any>;

// Asks Chrome over its own protocol. It is connected to only for as long as `work` takes.
async function withChrome<T>(work: (ask: Ask) => Promise<T>): Promise<T> {
  let address: string | undefined;
  while (!address) {
    address = await fetch(`http://127.0.0.1:${CHROME}/json/version`).then((r) => r.json()).then((v: any) => v.webSocketDebuggerUrl, () => undefined);
    if (!address) await Bun.sleep(50);
  }
  const chrome = new WebSocket(address);
  const waiting = new Map<number, (answer: any) => void>();
  let last = 0;
  const ask: Ask = (method, params = {}, sessionId) => new Promise((resolve, reject) => {
    const id = ++last;
    waiting.set(id, ({ result, error }) => (error ? reject(new Error(error.message)) : resolve(result)));
    chrome.send(JSON.stringify({ id, method, params, sessionId }));
  });
  chrome.onmessage = ({ data }) => {
    const { method, params, sessionId, ...answer } = JSON.parse(data);
    // No site is asked for a page that only its storage is needed of: some would lead elsewhere.
    if (method === 'Fetch.requestPaused') void ask('Fetch.fulfillRequest', { requestId: params.requestId, responseCode: 200, responseHeaders: [{ name: 'Content-Type', value: 'text/html' }], body: '' }, sessionId).catch(() => {});
    waiting.get(answer.id)?.(answer);
  };
  await new Promise((resolve, reject) => { chrome.onopen = resolve; chrome.onerror = reject; });
  try { return await work(ask); } finally { chrome.close(); }
}

// What each of these origins keeps in the local storage. It is read in a page that nobody sees.
async function storageOf(ask: Ask, origins: string[]): Promise<Session['origins']> {
  const kept: Session['origins'] = [];
  const { targetId } = await ask('Target.createTarget', { url: 'about:blank', hidden: true });
  const { sessionId } = await ask('Target.attachToTarget', { targetId, flatten: true });
  await ask('Fetch.enable', {}, sessionId);
  for (const origin of origins) {
    const said = (async () => {
      await ask('Page.navigate', { url: `${origin}/` }, sessionId);
      return ask('Runtime.evaluate', { expression: 'Object.entries(localStorage).map(([name, value]) => ({ name, value }))', returnByValue: true }, sessionId);
    })();
    const answer = await Promise.race([said, Bun.sleep(PAGE_MS)]);
    if (!answer) throw new Error(`The site ${origin} does not answer. If a page of it asks something, answer it first.`);
    kept.push({ origin, localStorage: answer.result?.value ?? [] });
  }
  await ask('Target.closeTarget', { targetId });
  return kept;
}

// The session as the agent had it at the beginning. It may have written anything there.
const had: Session = { cookies: [], origins: [] };
try {
  const { cookies, origins } = JSON.parse(fs.readFileSync(SESSION, 'utf8'));
  had.cookies.push(...cookies);
  had.origins.push(...origins.filter(({ localStorage }: any) => Array.isArray(localStorage)));
} catch { /* The same. */ }
// The storage is in the files of Chrome, but not all cookies are. One that Chrome does not accept must not
// keep the others out.
await withChrome(async (ask) => {
  await Promise.allSettled(had.cookies.map(async ({ name, value, domain, path, secure, httpOnly, sameSite, priority, session, expires, partitionKey }) => ask('Storage.setCookies', { cookies: [{
    name, value, path, secure, httpOnly, sameSite, priority, partitionKey,
    // Without a dot it belongs to this one host.
    ...(domain.startsWith('.') ? { domain } : { url: `http${secure ? 's' : ''}://${domain}${path}` }),
    ...(!session && { expires }),
  }] })));
  had.cookies = (await ask('Storage.getCookies')).cookies;
});

const originOf = (url: string) => (/^https?:/.test(url) ? new URL(url).origin : undefined);

// The origins that were visited here, also in pages that are closed. Chrome writes them down after some
// seconds; of the pages that are open it knows them at once.
async function visited(ask: Ask): Promise<string[]> {
  const urls: string[] = [];
  for (const { targetId, type } of (await ask('Target.getTargets')).targetInfos) {
    if (type !== 'page') continue;
    const { sessionId } = await ask('Target.attachToTarget', { targetId, flatten: true });
    urls.push(...(await ask('Page.getNavigationHistory', {}, sessionId)).entries.map((entry: { url: string }) => entry.url));
  }
  try {
    fs.copyFileSync(`${PROFILE}/Default/History`, '/tmp/history');
    urls.push(...new Database('/tmp/history').query<{ url: string }, []>('SELECT url FROM urls').all().map(({ url }) => url));
  } catch { /* It may be about to be written. */ }
  return [...new Set(urls.map(originOf).filter((origin) => origin !== undefined))];
}

// What is not as it was, and the cookies that are gone. The rest the agent has, perhaps in a newer form.
const changed = (): Promise<Session & { gone: Cookie[] }> => withChrome(async (ask) => {
  const nameOf = ({ name, domain, path, partitionKey }: Cookie) => JSON.stringify([name, domain, path, partitionKey ?? null]);
  const named = (cookies: Cookie[]) => new Map(cookies.map((cookie) => [nameOf(cookie), cookie]));
  const asText = (items: Item[] = []) => JSON.stringify(items.map(({ name, value }) => [name, value]).sort());
  const kept = await storageOf(ask, await visited(ask));
  const { cookies } = await ask('Storage.getCookies') as Session;
  const [before, now] = [named(had.cookies), named(cookies)];
  const storage = new Map(had.origins.map(({ origin, localStorage }) => [origin, localStorage]));
  return {
    cookies: cookies.filter((cookie) => {
      const old = before.get(nameOf(cookie));
      return old?.value !== cookie.value || Math.abs(old.expires - cookie.expires) > 1;
    }),
    gone: had.cookies.filter((cookie) => !now.has(nameOf(cookie))),
    origins: kept.filter(({ origin, localStorage }) => asText(localStorage) !== asText(storage.get(origin))),
  };
});

// ---------- the hub ----------

// With these numbers begins what somebody does with the keys, the mouse and the clipboard. The page says
// other things by itself.
const DONE_BY_HAND = [4, 5, 6, 255];

Bun.serve<{ screen: net.Socket }>({
  port: Number(PORT),
  hostname: '0.0.0.0',
  async fetch(req, server) {
    // Other containers can reach this one, but only the hub knows the key.
    if (req.headers.get('authorization') !== `Bearer ${WINDOW_KEY}`) return new Response(null, { status: 403 });
    if (server.upgrade(req, { data: { screen: screen() } })) return;
    server.timeout(req, 60);
    try { return Response.json(await changed()); } catch (e: any) { return new Response(e.message, { status: 409 }); }
  },
  websocket: {
    open(viewer) {
      closeIn(UNUSED_MS);
      const { screen } = viewer.data;
      // Over a slow line the screen waits until what it has shown is through.
      screen.on('data', (chunk: Buffer) => { if (viewer.sendBinary(chunk) < 0) screen.pause(); });
      screen.on('close', () => viewer.close()).on('error', () => {});
    },
    drain({ data }) {
      data.screen.resume();
    },
    message({ data }, said) {
      if (DONE_BY_HAND.includes(said[0] as number)) closeIn(UNUSED_MS);
      data.screen.write(said);
    },
    close({ data }) {
      closeIn(UNSEEN_MS);
      data.screen.destroy();
    },
  },
});
