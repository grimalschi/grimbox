// Which sites a container reaches that is kept to a list (RUN-11), and asking for approval when it
// wants others (AP-13).
import { setTimeout as wait } from 'node:timers/promises';
import { REACH_SITES, cancelRequest, decideById, requestApproval, sitesOf, type ApprovalRequest } from './approvals.ts';
import type { Guest } from './containers.ts';
import { get, run } from './db.ts';

// The name at which an agent that is kept to a list reaches Claude and its endpoints (HA-14, HA-15), and
// asks for other sites (HA-23). No site has it.
export const HUB_NAME = 'grimbox.internal';

// The name of a site as the hub compares it, or undefined when it is none. An address in numbers is none.
export function siteName(text: string): string | undefined {
  if (!/^[^\s/\\?#@:]+$/.test(text)) return undefined;
  let name: string;
  try { name = new URL(`http://${text}`).hostname.replace(/\.$/, ''); } catch { return undefined; }
  return name.length <= 253 && /^([a-z\d_-]{1,63}\.)+(?=[a-z\d-]*[a-z])[a-z\d-]{1,63}$/.test(name) ? name : undefined;
}

// What an entry of a list stands for: a site, every name below one, or every site.
const covers = (entry: string, site: string) => entry === '*' || (entry.startsWith('*.') ? site.endsWith(entry.slice(1)) : site === entry);

const TABLES = { agent: 'agents', function: 'functions', connection: 'connections' };
const KINDS = { agent: 'Agent', function: 'Function', connection: 'Connection' };
// How many sites are asked for at the same time for one container. It must not bury the admin in requests.
const MOST_ASKED = 50;

// Whose container it is.
type Owner = Pick<Guest, 'what' | 'id'>;

// The list of a container, if it has one, and who is asked about others. It is read each time, so that a
// change holds at once.
function listOf({ what, id }: Owner) {
  const row = get<{ name: string; sites: string | null; sites_approval: number; approval_function_id: number | null }>(
    `SELECT name, sites, sites_approval, approval_function_id FROM ${TABLES[what]} WHERE id = ?`, id);
  const sites: string[] | null = JSON.parse(row ? row.sites ?? 'null' : '[]');
  return { name: row?.name ?? '', sites, asks: !!row?.sites_approval, approver: row?.approval_function_id ?? null };
}

const isListed = (owner: Owner, site: string) => listOf(owner).sites?.some((entry) => covers(entry, site)) ?? true;

// Puts sites on the list of a container that has one.
function putOnList(owner: Owner, sites: string[]): void {
  const list = listOf(owner).sites;
  if (list) run(`UPDATE ${TABLES[owner.what]} SET sites = ? WHERE id = ?`, JSON.stringify([...new Set([...list, ...sites])]), owner.id);
}

// ---------- what was asked for ----------

// A request for one site or several. `ended` resolves once what was decided holds for them. The chats of an
// agent that wait for it are told.
type Request = { id: number; ended: Promise<void>; chats: Map<string, (text: string) => void> };
// The sites that were asked for, each with its last request and with what was decided about it. That holds
// until the container is stopped, or until the site comes on the list. `kept` are those that a browser was
// kept from, the last one last.
type Known = { asked: Map<string, { request: Request; how?: 'approved' | 'rejected' }>; kept: Set<string> };
const known = new Map<string, Known>();
const keyOf = ({ what, id }: Owner) => `${what} ${id}`;
function knownOf(owner: Owner): Known {
  if (!known.has(keyOf(owner))) known.set(keyOf(owner), { asked: new Map(), kept: new Set() });
  return known.get(keyOf(owner))!;
}

// Whether a site is open to a container: it is on its list, or it was approved.
export function isOpen(owner: Owner, site: string): boolean {
  return isListed(owner, site) || (listOf(owner).asks && knownOf(owner).asked.get(site)?.how === 'approved');
}

// Whether nobody has decided about a site yet for which was asked.
function isWaiting(owner: Owner, site: string): boolean {
  const it = knownOf(owner).asked.get(site);
  return !!it && !it.how;
}

const howManyWait = (owner: Owner) => [...knownOf(owner).asked.values()].filter(({ how }) => !how).length;

// Makes a request for sites that are neither open nor asked for. `why` is what an agent says about it.
function makeRequest(owner: Owner, sites: string[], why?: string): void {
  const { name, approver } = listOf(owner);
  const { asked } = knownOf(owner);
  const req: ApprovalRequest = { endpoint: '', key: `${KINDS[owner.what]}: ${name}`, connection: '', tool: REACH_SITES, arguments: { sites, ...(why && { why }) } };
  const { id, ended } = requestApproval(req, approver, null, undefined, (approved) => putOnList(owner, approved));
  const request: Request = {
    id,
    chats: new Map(),
    ended: ended.then((how) => {
      const approved = how === 'approved' ? sitesOf(req)! : [];
      const others = sites.filter((site) => !approved.includes(site)).join(', ');
      const isDecided = how === 'approved' || how === 'rejected';
      for (const site of sites) {
        // Nobody has decided about one that timed out, so the next attempt asks again.
        if (!isDecided || isListed(owner, site)) asked.delete(site);
        else asked.set(site, { request, how: approved.includes(site) ? 'approved' : 'rejected' });
      }
      if (how === 'cancelled') return;
      const text = !isDecided ? `Nobody has decided about ${others} in time.`
        : approved.length ? `The admin has allowed ${approved.join(', ')}${others && `, but not ${others}`}.` : `The admin has not allowed ${others}.`;
      for (const tell of request.chats.values()) tell(text);
    }),
  };
  for (const site of sites) asked.set(site, { request });
}

// Why a container may not reach a site; undefined when it may. Waits for approval where that is asked for.
export async function refusal(guest: Guest, site: string): Promise<string | undefined> {
  if (isOpen(guest, site)) return undefined;
  if (!listOf(guest).asks) return `${site} is not on the list of sites that this container reaches.`;
  if (guest.gone.aborted) return `${site} is not asked for any more, because the container is being stopped.`;
  const { asked } = knownOf(guest);
  if (!asked.has(site)) {
    if (howManyWait(guest) >= MOST_ASKED) return `${site} was not asked for, because too many other sites wait for approval.`;
    makeRequest(guest, [site]);
  }
  await asked.get(site)!.request.ended;
  if (isOpen(guest, site)) return undefined;
  return asked.has(site) ? `${site} was asked for and not approved.` : `${site} was asked for, and nobody approved it in time.`;
}

// ---------- an agent asks (HA-23) ----------

// What an agent says that it needs sites for stands beside them where somebody decides. So it is one line,
// not a long one, and without signs that nobody sees.
const WHY_MAX = 200;
export function inOneLine(why: string): string {
  const line = why.replace(/[\s\p{C}]+/gu, ' ').trim();
  return line.length > WHY_MAX ? `${line.slice(0, WHY_MAX - 1)}…` : line;
}

// How long an agent waits for a decision before it hears that there is none yet: only for a moment when its
// chat can be told later. Otherwise for as long as Claude Code lets a command run, which is two minutes.
const SOON_MS = 20_000;
const LATER_MS = 100_000;
const NOT_YET = 'The admin has not decided yet.';
const TOLD = `${NOT_YET} You are told in this chat when it is done, also hours later. Go on with something else until then, or tell people what you wait for and what it is for and end your answer.`;
const NOT_TOLD = `${NOT_YET} Nothing tells you in this chat when it is done: run the command again to go on waiting. If you give that up, say what you waited for and what it is for.`;

// Asks for sites by their names, and returns how each of them stands. `chat` is one that can be told later.
export async function askFor(owner: Owner, names: string[], why: string, chat?: { id: string; tell: (text: string) => void }): Promise<string> {
  const { asked } = knownOf(owner);
  const { asks } = listOf(owner);
  // An address is as good as the name in it.
  const siteOf = (name: string) => siteName(name.replace(/^https?:\/\//i, '').replace(/[/:?#].*$/, ''));
  const sites = [...new Set(names.map(siteOf).filter((site) => site !== undefined))];
  // One that was rejected is asked for once more.
  const missing = sites.filter((site) => asks && !isOpen(owner, site) && !isWaiting(owner, site));
  const tooMany = missing.splice(Math.max(MOST_ASKED - howManyWait(owner), 0));
  if (missing.length) makeRequest(owner, missing, why);
  const waitedFor = () => sites.filter((site) => isWaiting(owner, site)).map((site) => asked.get(site)!.request);
  const decided = Promise.all(waitedFor().map(({ ended }) => ended));
  await Promise.race([decided, wait(chat ? SOON_MS : LATER_MS, undefined, { ref: false })]);

  const late = waitedFor();
  if (chat) for (const { chats } of late) chats.set(chat.id, chat.tell);
  const standing = (site: string) => (isOpen(owner, site) ? 'open' : !asks ? 'not on your list' : tooMany.includes(site) ? 'not asked for, because too many others wait'
    : isWaiting(owner, site) ? 'the admin is asked' : asked.has(site) ? 'not allowed' : 'nobody has decided in time');
  return [
    ...names.filter((name) => !siteOf(name)).map((name) => `${name}: this is not the name of a site`),
    ...sites.map((site) => `${site}: ${standing(site)}`),
    ...(late.length ? ['', chat ? TOLD : NOT_TOLD] : []),
  ].join('\n');
}

// A browser was kept from a site, without a request.
export function keptFromBrowser(owner: Owner, site: string): void {
  const { kept } = knownOf(owner);
  kept.delete(site);
  kept.add(site);
  if (kept.size > MOST_ASKED) kept.delete(kept.values().next().value!);
}

// How the sites of an agent stand, in words.
export function standingOf(owner: Owner): string {
  const { asked, kept } = knownOf(owner);
  const those = (how?: string) => [...asked].filter(([, it]) => it.how === how).map(([site]) => site);
  return [
    ['Open', [...listOf(owner).sites ?? [], ...those('approved')]],
    ['The admin is asked', those()],
    ['Not allowed', those('rejected')],
    ['Kept from the browser without asking, the last ones first', [...kept].filter((site) => !isOpen(owner, site)).reverse()],
  ].filter(([, sites]) => sites.length).map(([what, sites]) => `${what}: ${(sites as string[]).join(', ')}`).join('\n') || 'No site is open.';
}

// ---------- changes ----------

// Whoever keeps connections open for a container looks at them again when its list has changed.
const watchers = new Set<{ guest: Guest; look: () => void }>();

export function watchList(guest: Guest, look: () => void): void {
  const watcher = { guest, look };
  watchers.add(watcher);
  guest.gone.addEventListener('abort', () => {
    watchers.delete(watcher);
    // For an agent several can run at once (HA-26).
    if ([...watchers].some(({ guest: { what, id } }) => what === guest.what && id === guest.id)) return;
    const { asked, kept } = knownOf(guest);
    kept.clear();
    for (const [site, { request, how }] of asked) {
      if (how) asked.delete(site);
      // An agent sleeps while a chat of it waits.
      else if (!request.chats.size) cancelRequest(request.id);
    }
  });
}

export function listChanged(what: Guest['what'], id: number): void {
  const owner = { what, id };
  const { asked } = knownOf(owner);
  // From then on the list says what holds for the sites on it. Nobody has to decide about them any more, nor
  // about any when others are refused from now on.
  for (const [site, { how }] of asked) if (how && isListed(owner, site)) asked.delete(site);
  const waiting = new Set([...asked.values()].filter(({ how }) => !how).map(({ request }) => request));
  for (const request of waiting) {
    const sites = [...asked].filter(([, it]) => it.request === request).map(([site]) => site);
    if (sites.every((site) => isListed(owner, site))) decideById(request.id, 'approve');
    else if (!listOf(owner).asks) decideById(request.id, 'reject');
  }
  for (const { guest, look } of watchers) if (guest.what === what && guest.id === id) look();
}

// An agent is removed, and what it waits for with it.
export function forgetSites(owner: Owner): void {
  for (const { request, how } of knownOf(owner).asked.values()) if (!how) cancelRequest(request.id);
  known.delete(keyOf(owner));
}
