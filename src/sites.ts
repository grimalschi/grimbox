// Which sites a box reaches that is kept to a list (section 18), and asking the admin for others.
import { ask, awhile, cancel, decide, notYet, type Chat, type Sites } from './approvals.ts';
import type { Guest } from './containers.ts';
import { get, run, zoneOf } from './db.ts';
import { journalEnd, journalStart } from './journal.ts';
import { shown } from './when.ts';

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

// A box and its list, if it has one. It is read each time, so that a change holds at once.
function listOf(boxId: number): { name: string; sites: string[] | null } {
  const row = get<{ name: string; sites: string | null }>('SELECT name, sites FROM boxes WHERE id = ?', boxId);
  return { name: row?.name ?? '', sites: JSON.parse(row ? row.sites ?? 'null' : '[]') };
}

const isListed = (boxId: number, site: string) => listOf(boxId).sites?.some((entry) => covers(entry, site)) ?? true;

// Puts sites on the list of a box that has one.
function putOnList(boxId: number, sites: string[]): void {
  const list = listOf(boxId).sites;
  if (list) run('UPDATE boxes SET sites = ? WHERE id = ?', JSON.stringify([...new Set([...list, ...sites])]), boxId);
}

// ---------- what was asked for and what was refused ----------

// A request for one site or several. `ended` resolves once what was decided holds for them. The chats of
// a box that wait for it are told.
type Request = { id: number; ended: Promise<void>; chats: Map<string, (text: string) => void> };
// The sites that were asked for, each with its last request and with what was decided about it. That holds
// until the container is stopped, or `until` a point in time, or until the site comes on the list. `refused`
// are those that something in a container wanted although they were not open, each with when that was, the last one last.
type Known = { asked: Map<string, { request: Request; how?: 'approved' | 'rejected'; until?: number }>; refused: Map<string, number> };
const known = new Map<number, Known>();
function knownOf(boxId: number): Known {
  if (!known.has(boxId)) known.set(boxId, { asked: new Map(), refused: new Map() });
  return known.get(boxId)!;
}

// For how long a site is open to a box, in words for it, if it is: it is on its list, or it was approved.
function openFor(boxId: number, site: string): string | undefined {
  if (isListed(boxId, site)) return 'for good';
  const { how, until } = knownOf(boxId).asked.get(site) ?? {};
  return how !== 'approved' ? undefined : until ? `until ${shown(until, zoneOf())}` : 'until your container is stopped';
}
export const isOpen = (boxId: number, site: string): boolean => openFor(boxId, site) !== undefined;

// Whether nobody has decided about a site yet for which was asked.
function isWaiting(boxId: number, site: string): boolean {
  const it = knownOf(boxId).asked.get(site);
  return !!it && !it.how;
}

const howManyWait = (boxId: number) => [...knownOf(boxId).asked.values()].filter(({ how }) => !how).length;

// Whether a container of a box may go to a site. When it may not, nobody is asked by that (ST-3). It is only remembered, for a
// box that looks why something failed, and for the admin.
const REFUSED_KEPT = 50;
export function mayReach(boxId: number, site: string): boolean {
  if (isOpen(boxId, site)) return true;
  const { refused } = knownOf(boxId);
  refused.delete(site);
  refused.set(site, Date.now());
  if (refused.size > REFUSED_KEPT) refused.delete(refused.keys().next().value!);
  return false;
}

// The sites that were refused since then and are not open now, the last one first.
const refusedSince = (boxId: number, at: number): string[] => [...knownOf(boxId).refused].filter(([site, when]) => when >= at && !isOpen(boxId, site)).map(([site]) => site).reverse();

// The same in words, for whoever looks why something failed that began then.
export function aboutRefused(boxId: number, at: number): string {
  const sites = refusedSince(boxId, at);
  return sites.length ? `Not open to ${listOf(boxId).name}, and refused meanwhile: ${sites.join(', ')}.` : '';
}

// Makes a request for sites that are neither open nor asked for. `why` is what the box says about it, and
// `time` for how long it wants them. It waits until it is decided, since nothing is held up by it.
function makeRequest(boxId: number, sites: string[], why: string, time?: Time): void {
  const { name } = listOf(boxId);
  const { asked } = knownOf(boxId);
  const started = Date.now();
  const about = { why, ...(time && { time: time.words }) };
  const id = journalStart({ label: name, boxId }, { label: 'Sites' }, 'reach_sites', { sites, ...about });
  const wanted: Sites = { who: name, sites, ...about };
  const request: Request = {
    id,
    chats: new Map(),
    ended: ask(id, wanted, { boxId, isPatient: true, always: (approved) => putOnList(boxId, approved) }).then((how) => {
      const approved = how === 'approved' ? wanted.sites : [];
      const rejected = sites.filter((site) => !approved.includes(site));
      const others = rejected.join(', ');
      journalEnd(id, started, how === 'approved' ? 'ok' : how, undefined, { sites: how === 'approved' ? approved : sites, ...(approved.length && rejected.length && { rejected }), ...about });
      for (const site of sites) {
        if (how === 'cancelled' || isListed(boxId, site)) asked.delete(site);
        else if (!approved.includes(site)) asked.set(site, { request, how: 'rejected' });
        else asked.set(site, { request, how: 'approved', ...(time && { until: Date.now() + time.ms }) });
      }
      if (time && approved.length) setTimeout(() => closeLate(boxId), time.ms + 1).unref();
      if (how === 'cancelled') return;
      const text = approved.length ? `The admin has allowed ${approved.join(', ')} ${time ? `for ${time.words}` : openFor(boxId, approved[0])}${others && `, but not ${others}`}.` : `The admin has not allowed ${others}.`;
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

// ---------- a box asks (ST-4) ----------

// How long a box wants sites, written like 2h: minutes, hours or days, up to a week.
export type Time = { ms: number; words: string };
const UNITS: Record<string, [string, number]> = { m: ['minute', 60_000], h: ['hour', 3_600_000], d: ['day', 86_400_000] };
export function timeOf(text: string): Time | undefined {
  const [, many, unit] = /^([1-9]\d{0,4})([mhd])$/.exec(text.trim()) ?? [];
  if (!unit) return undefined;
  const [name, ms] = UNITS[unit];
  return Number(many) * ms > 7 * 86_400_000 ? undefined : { ms: Number(many) * ms, words: `${many} ${name}${many === '1' ? '' : 's'}` };
}

// Asks for sites by their names, and returns how each of them stands. `chat` is one that can be told later.
export async function askFor(boxId: number, names: string[], why: string, chat?: Chat, time?: Time): Promise<string> {
  const { asked } = knownOf(boxId);
  // An address is as good as the name in it.
  const siteOf = (name: string) => siteName(name.replace(/^https?:\/\//i, '').replace(/[/:?#].*$/, ''));
  const sites = [...new Set(names.map(siteOf).filter((site) => site !== undefined))];
  // One that was rejected is asked for once more.
  const missing = sites.filter((site) => !isOpen(boxId, site) && !isWaiting(boxId, site));
  const tooMany = missing.splice(Math.max(MOST_ASKED - howManyWait(boxId), 0));
  if (missing.length) makeRequest(boxId, missing, why, time);
  const waitedFor = () => sites.filter((site) => isWaiting(boxId, site)).map((site) => asked.get(site)!.request);
  await awhile(Promise.all(waitedFor().map(({ ended }) => ended)), chat);

  const late = waitedFor();
  if (chat) for (const { chats } of late) chats.set(chat.id, chat.tell);
  const standing = (site: string) => {
    const time = openFor(boxId, site);
    return time ? `open ${time}` : tooMany.includes(site) ? 'not asked for, because too many others wait' : isWaiting(boxId, site) ? 'the admin is asked' : 'not allowed';
  };
  return [
    ...names.filter((name) => !siteOf(name)).map((name) => `${name}: this is not the name of a site`),
    ...sites.map((site) => `${site}: ${standing(site)}`),
    ...(late.length ? ['', notYet(chat)] : []),
  ].join('\n');
}

// How the sites of a box stand, in words. What was refused longer ago has nothing to do with what the box does now.
const LATELY_MS = 60 * 60_000;
export function standingOf(boxId: number): string {
  const { asked } = knownOf(boxId);
  const those = (how?: string) => [...asked].filter(([, it]) => it.how === how).map(([site]) => site);
  return [
    ['Open for good', listOf(boxId).sites ?? []],
    ...Map.groupBy(those('approved'), (site) => `Open ${openFor(boxId, site)}`),
    ['The admin is asked', those()],
    ['Not allowed', those('rejected')],
    ['Refused within the last hour, the last ones first', refusedSince(boxId, Date.now() - LATELY_MS).filter((site) => !asked.has(site))],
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
    const { asked } = knownOf(guest.boxId);
    for (const [site, { request, how, until }] of asked) {
      if (how && !until) asked.delete(site);
      // A box sleeps while a chat of it waits.
      else if (!how && !request.chats.size) cancel(request.id);
    }
  });
}

export function listChanged(boxId: number): void {
  const { asked } = knownOf(boxId);
  // From then on the list says what holds for the sites on it, and nobody has to decide about them any more.
  for (const [site, { how }] of asked) if (how && isListed(boxId, site)) asked.delete(site);
  const waiting = new Set([...asked.values()].filter(({ how }) => !how).map(({ request }) => request));
  for (const request of waiting) {
    const sites = [...asked].filter(([, it]) => it.request === request).map(([site]) => site);
    if (sites.every((site) => isListed(boxId, site))) decide(request.id, 'approve');
  }
  for (const { guest, look } of watchers) if (guest.boxId === boxId) look();
}

// A box is removed, and what it waits for with it.
export function forgetSites(boxId: number): void {
  for (const { request, how } of knownOf(boxId).asked.values()) if (!how) cancel(request.id);
  known.delete(boxId);
}
