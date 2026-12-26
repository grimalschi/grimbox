// Which sites a box reaches that is kept to a list (section 17), and asking for approval when it wants others.
import { setTimeout as wait } from 'node:timers/promises';
import { ask, cancel, decide, type Request as Asked } from './approvals.ts';
import type { Guest } from './containers.ts';
import { get, run } from './db.ts';
import { journalEnd, journalStart } from './journal.ts';

// The name at which a box that is kept to a list reaches the hub. No site has it.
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

// How many sites are asked for at the same time for one box. It must not bury the admin in requests.
const MOST_ASKED = 50;

// The list of a box, if it has one, and whether the admin is asked about others. It is read each time, so that a
// change holds at once.
function listOf(boxId: number): { name: string; sites: string[] | null; asks: boolean } {
  const row = get<{ name: string; sites: string | null; sites_approval: number }>('SELECT name, sites, sites_approval FROM boxes WHERE id = ?', boxId);
  return { name: row?.name ?? '', sites: JSON.parse(row ? row.sites ?? 'null' : '[]'), asks: !!row?.sites_approval };
}

const isListed = (boxId: number, site: string) => listOf(boxId).sites?.some((entry) => covers(entry, site)) ?? true;

// Puts sites on the list of a box that has one.
function putOnList(boxId: number, sites: string[]): void {
  const list = listOf(boxId).sites;
  if (list) run('UPDATE boxes SET sites = ? WHERE id = ?', JSON.stringify([...new Set([...list, ...sites])]), boxId);
}

// ---------- what was asked for ----------

// A request for one site or several. `ended` resolves once what was decided holds for them. The chats of
// a box that wait for it are told.
type Request = { id: number; ended: Promise<void>; chats: Map<string, (text: string) => void> };
// The sites that were asked for, each with its last request and with what was decided about it. That holds
// until the container is stopped, or `until` a point in time, or until the site comes on the list. `kept`
// are those that a browser was kept from, the last one last.
type Known = { asked: Map<string, { request: Request; how?: 'approved' | 'rejected'; until?: number }>; kept: Set<string> };
const known = new Map<number, Known>();
function knownOf(boxId: number): Known {
  if (!known.has(boxId)) known.set(boxId, { asked: new Map(), kept: new Set() });
  return known.get(boxId)!;
}

// Whether a site is open to a box: it is on its list, or it was approved.
export function isOpen(boxId: number, site: string): boolean {
  return isListed(boxId, site) || (listOf(boxId).asks && knownOf(boxId).asked.get(site)?.how === 'approved');
}

// Whether nobody has decided about a site yet for which was asked.
function isWaiting(boxId: number, site: string): boolean {
  const it = knownOf(boxId).asked.get(site);
  return !!it && !it.how;
}

const howManyWait = (boxId: number) => [...knownOf(boxId).asked.values()].filter(({ how }) => !how).length;

// Makes a request for sites that are neither open nor asked for. `why` is what the box says about it, and
// `time` for how long it wants them.
function makeRequest(boxId: number, sites: string[], why?: string, time?: Time): void {
  const { name } = listOf(boxId);
  const { asked } = knownOf(boxId);
  const started = Date.now();
  const about = { ...(why && { why }), ...(time && { time: time.words }) };
  const id = journalStart({ label: name, boxId }, { label: 'Sites' }, 'reach_sites', { sites, ...about });
  const wanted: Asked = { who: name, sites, ...about };
  const request: Request = {
    id,
    chats: new Map(),
    ended: ask(id, wanted, { boxId, putOnList: (approved) => putOnList(boxId, approved) }).then((how) => {
      const approved = how === 'approved' ? wanted.sites! : [];
      const rejected = sites.filter((site) => !approved.includes(site));
      const others = rejected.join(', ');
      journalEnd(id, started, how === 'approved' ? 'ok' : how, undefined, { sites: how === 'approved' ? approved : sites, ...(approved.length && rejected.length && { rejected }), ...about });
      const isDecided = how === 'approved' || how === 'rejected';
      for (const site of sites) {
        // Nobody has decided about one that timed out, so the next attempt asks again.
        if (!isDecided || isListed(boxId, site)) asked.delete(site);
        else if (time && approved.includes(site)) asked.set(site, { request, how: 'approved', until: Date.now() + time.ms });
        else asked.set(site, { request, how: approved.includes(site) ? 'approved' : 'rejected' });
      }
      if (time && approved.length) setTimeout(() => closeLate(boxId), time.ms + 1).unref();
      if (how === 'cancelled') return;
      const text = !isDecided ? `Nobody has decided about ${others} in time.`
        : approved.length ? `The admin has allowed ${approved.join(', ')}${time ? ` for ${time.words}` : ''}${others && `, but not ${others}`}.` : `The admin has not allowed ${others}.`;
      for (const tell of request.chats.values()) tell(text);
    }),
  };
  for (const site of sites) asked.set(site, { request });
}

// Sites that were allowed for a time are closed again when it is over.
function closeLate(boxId: number): void {
  const { asked } = knownOf(boxId);
  for (const [site, { until }] of asked) if (until && until <= Date.now()) asked.delete(site);
  for (const { guest, look } of watchers) if (guest.boxId === boxId) look();
}

// Why a container may not reach a site; undefined when it may. Waits for approval where that is asked for.
export async function refusal({ boxId, gone }: Guest, site: string): Promise<string | undefined> {
  if (isOpen(boxId, site)) return undefined;
  if (!listOf(boxId).asks) return `${site} is not on the list of sites that this box reaches.`;
  if (gone.aborted) return `${site} is not asked for any more, because the container is being stopped.`;
  const { asked } = knownOf(boxId);
  if (!asked.has(site)) {
    if (howManyWait(boxId) >= MOST_ASKED) return `${site} was not asked for, because too many other sites wait for approval.`;
    makeRequest(boxId, [site]);
  }
  await asked.get(site)!.request.ended;
  if (isOpen(boxId, site)) return undefined;
  return asked.has(site) ? `${site} was asked for and not approved.` : `${site} was asked for, and nobody approved it in time.`;
}

// ---------- a box asks (ST-4) ----------

// What a box says that it needs sites for stands beside them where somebody decides. So it is one line,
// not a long one, and without signs that nobody sees.
const WHY_MAX = 200;
export function inOneLine(why: string): string {
  const line = why.replace(/[\s\p{C}]+/gu, ' ').trim();
  return line.length > WHY_MAX ? `${line.slice(0, WHY_MAX - 1)}…` : line;
}

// How long a box wants sites, written like 2h: minutes, hours or days, up to a week.
export type Time = { ms: number; words: string };
const UNITS: Record<string, [string, number]> = { m: ['minute', 60_000], h: ['hour', 3_600_000], d: ['day', 86_400_000] };
export function timeOf(text: string): Time | undefined {
  const [, many, unit] = /^([1-9]\d{0,4})([mhd])$/.exec(text.trim()) ?? [];
  if (!unit) return undefined;
  const [name, ms] = UNITS[unit];
  return Number(many) * ms > 7 * 86_400_000 ? undefined : { ms: Number(many) * ms, words: `${many} ${name}${many === '1' ? '' : 's'}` };
}

// How long a box waits for a decision before it hears that there is none yet: only for a moment when its
// chat can be told later. Otherwise for as long as Claude Code lets a command run, which is two minutes.
const SOON_MS = 20_000;
const LATER_MS = 100_000;
const NOT_YET = 'The admin has not decided yet.';
const TOLD = `${NOT_YET} You are told in this chat when it is done, also hours later. Go on with something else until then, or tell people what you wait for and what it is for and end your answer.`;
const NOT_TOLD = `${NOT_YET} Nothing tells you in this chat when it is done: run the command again to go on waiting. If you give that up, say what you waited for and what it is for.`;

// Asks for sites by their names, and returns how each of them stands. `chat` is one that can be told later.
export async function askFor(boxId: number, names: string[], why: string, chat?: { id: string; tell: (text: string) => void }, time?: Time): Promise<string> {
  const { asked } = knownOf(boxId);
  const { asks } = listOf(boxId);
  // An address is as good as the name in it.
  const siteOf = (name: string) => siteName(name.replace(/^https?:\/\//i, '').replace(/[/:?#].*$/, ''));
  const sites = [...new Set(names.map(siteOf).filter((site) => site !== undefined))];
  // One that was rejected is asked for once more.
  const missing = sites.filter((site) => asks && !isOpen(boxId, site) && !isWaiting(boxId, site));
  const tooMany = missing.splice(Math.max(MOST_ASKED - howManyWait(boxId), 0));
  if (missing.length) makeRequest(boxId, missing, why, time);
  const waitedFor = () => sites.filter((site) => isWaiting(boxId, site)).map((site) => asked.get(site)!.request);
  const decided = Promise.all(waitedFor().map(({ ended }) => ended));
  await Promise.race([decided, wait(chat ? SOON_MS : LATER_MS, undefined, { ref: false })]);

  const late = waitedFor();
  if (chat) for (const { chats } of late) chats.set(chat.id, chat.tell);
  const standing = (site: string) => (isOpen(boxId, site) ? 'open' : !asks ? 'not on your list' : tooMany.includes(site) ? 'not asked for, because too many others wait'
    : isWaiting(boxId, site) ? 'the admin is asked' : asked.has(site) ? 'not allowed' : 'nobody has decided in time');
  return [
    ...names.filter((name) => !siteOf(name)).map((name) => `${name}: this is not the name of a site`),
    ...sites.map((site) => `${site}: ${standing(site)}`),
    ...(late.length ? ['', chat ? TOLD : NOT_TOLD] : []),
  ].join('\n');
}

// A browser was kept from a site, without a request.
export function keptFromBrowser(boxId: number, site: string): void {
  const { kept } = knownOf(boxId);
  kept.delete(site);
  kept.add(site);
  if (kept.size > MOST_ASKED) kept.delete(kept.values().next().value!);
}

// How the sites of a box stand, in words.
export function standingOf(boxId: number): string {
  const { asked, kept } = knownOf(boxId);
  const those = (how?: string) => [...asked].filter(([, it]) => it.how === how).map(([site]) => site);
  return [
    ['Open', [...listOf(boxId).sites ?? [], ...those('approved')]],
    ['The admin is asked', those()],
    ['Not allowed', those('rejected')],
    ['Kept from the browser without asking, the last ones first', [...kept].filter((site) => !isOpen(boxId, site)).reverse()],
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
    // For a box several can run at once.
    if ([...watchers].some(({ guest: { boxId } }) => boxId === guest.boxId)) return;
    const { asked, kept } = knownOf(guest.boxId);
    kept.clear();
    for (const [site, { request, how, until }] of asked) {
      if (how && !until) asked.delete(site);
      else if (how) continue;
      // A box sleeps while a chat of it waits.
      else if (!request.chats.size) cancel(request.id);
    }
  });
}

export function listChanged(boxId: number): void {
  const { asked } = knownOf(boxId);
  // From then on the list says what holds for the sites on it. Nobody has to decide about them any more, nor
  // about any when others are refused from now on.
  for (const [site, { how }] of asked) if (how && isListed(boxId, site)) asked.delete(site);
  const waiting = new Set([...asked.values()].filter(({ how }) => !how).map(({ request }) => request));
  for (const request of waiting) {
    const sites = [...asked].filter(([, it]) => it.request === request).map(([site]) => site);
    if (sites.every((site) => isListed(boxId, site))) decide(request.id, 'approve');
    else if (!listOf(boxId).asks) decide(request.id, 'reject');
  }
  for (const { guest, look } of watchers) if (guest.boxId === boxId) look();
}

// A box is removed, and what it waits for with it.
export function forgetSites(boxId: number): void {
  for (const { request, how } of knownOf(boxId).asked.values()) if (!how) cancel(request.id);
  known.delete(boxId);
}
