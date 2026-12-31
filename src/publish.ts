// Publishing (OF-5, OF-6): what a box says in its file takes effect when it says so, all of it or nothing. What it offers
// others becomes a version then, with the programs as they are, and the versions before are kept to go back to.
import fs from 'node:fs';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { allowedOf, askedAbout, commonLimit, forgetAllowed, lookAgain } from './allowances.ts';
import { BOX_FILE, SECTIONS, limitText, understandFile, type BoxFile, type Restriction, type Section, type Slot } from './box-file.ts';
import { boxRunners, discard } from './boxes.ts';
import { chatsOf } from './chats.ts';
import { dataFolder } from './containers.ts';
import { getBox, run, tx, type Connection } from './db.ts';
import { entriesOf, getEntry, writtenIn, type Entry } from './entries.ts';
import { journalEnd, journalStart, keepWork } from './journal.ts';
import { pageInWords, renewPages } from './pages.ts';
import { runners, serverAt } from './runtime.ts';
import { endSessions } from './sessions.ts';
import { HUB_SLOT } from './operations/registry.ts';
import { advisedBy, connectedOf, connectedTo, connectedToBox, problemOf, shownBy } from './slots.ts';
import { tellConnections } from './system.ts';
import { beginAnew, taskInWords } from './tasks.ts';
import { HERE, hasSamePrograms, isInForce, keepOffers, madeAt, offersOf, publishedIn, readFile, versionsOf, type Offers } from './versions.ts';
import { newAddress, webhookInWords } from './webhooks.ts';

const KEPT_VERSIONS = 3;
const PROGRAMS_MAX_MB = 500;
// How long is waited for the servers to start again before their box is told how that went.
const TRY_MS = 60_000;

// A box publishes one thing after the other.
const publishing = new Map<number, Promise<unknown>>();
function alone<T>(boxId: number, work: () => Promise<T>): Promise<T> {
  const mine = (publishing.get(boxId) ?? Promise.resolve()).then(work, work);
  publishing.set(boxId, mine);
  void mine.catch(() => {}).then(() => { if (publishing.get(boxId) === mine) publishing.delete(boxId); });
  return mine;
}

// Makes a version of what the box offers and of its programs, and returns its number.
async function makeVersion(boxId: number, offers: Offers): Promise<number> {
  const version = 1 + (getBox(boxId)!.published ?? 0);
  const to = publishedIn(boxId, version);
  // One that was not made to its end.
  await discard(boxId, to);
  fs.mkdirSync(dataFolder(to), { recursive: true });
  try {
    await boxRunners.of(boxId).copyPrograms(to, PROGRAMS_MAX_MB);
    const programs = fs.lstatSync(path.join(dataFolder(to), 'programs'), { throwIfNoEntry: false });
    if (programs && !programs.isDirectory()) throw new Error('programs has to be a folder, and no link to one');
    keepOffers(boxId, version, offers);
    return version;
  } catch (e) {
    await discard(boxId, to);
    throw e;
  }
}

// Where the server behind a slot is, if there is one.
const whereBehind = (slot?: Entry<'slots'>): string | undefined => slot?.says?.server && serverAt(slot.says.server);

// Lets these entries hold from now on, with the programs of this version if one is given. An entry that is not among them
// any more is off.
function takeEffect(boxId: number, says: Partial<Pick<BoxFile, Section>>, version?: number): void {
  tx(() => {
    for (const [section, entries] of Object.entries(says) as [Section, Record<string, unknown>][]) {
      const before = new Map(entriesOf(boxId, section).map((entry) => [entry.name, entry]));
      for (const { id, name } of before.values()) if (!(name in entries)) run('UPDATE entries SET says = NULL WHERE id = ?', id);
      for (const [name, its] of Object.entries(entries)) {
        run('INSERT INTO entries (box_id, section, name, says) VALUES (?, ?, ?, ?) ON CONFLICT (box_id, section, name) DO UPDATE SET says = excluded.says', boxId, section, name, JSON.stringify(its));
      }
      for (const entry of entriesOf(boxId, section)) {
        if (section === 'webhooks' && !(entry as Entry<'webhooks'>).state.key) newAddress(entry.id);
        if (section === 'tasks') beginAnew(entry as Entry<'tasks'>, before.get(entry.name) as Entry<'tasks'> | undefined);
        if (section !== 'slots') continue;
        // What the admin has entered and allowed for a server elsewhere, or for a program, is for no other server (CN-3).
        const at = whereBehind(entry as Entry<'slots'>);
        if (at !== undefined) run(`UPDATE connections SET vals = '{}', oauth = '{}', address = '' WHERE slot_id = ? AND address != ?`, entry.id, at);
        if (at !== whereBehind(before.get(entry.name) as Entry<'slots'> | undefined)) forgetAllowed(entry.id);
      }
    }
    if (version) run('UPDATE boxes SET published = ?, published_at = ? WHERE id = ?', version, madeAt(boxId, version), boxId);
  });
  for (const { id, says } of entriesOf(boxId, 'slots')) if (!says) endSessions('The slot is not offered any more.', id);
  lookAgain();
}

// The servers of whoever is connected and the pages start again with the version that holds now. After that nobody needs the
// oldest versions, nor those from which the admin went back.
async function startAgain(boxId: number, isNew = true): Promise<void> {
  // What did not work is tried again, although nothing is new: a site that it needs may be open now. Whoever is signing in to
  // it is not interrupted for that.
  const connections = connectedToBox(boxId).filter(({ id, error }) => isNew || (!!error && runners.of(id).state !== 'signing in'));
  for (const user of new Set(connections.map(({ box_id }) => box_id))) tellConnections(user);
  let timer: NodeJS.Timeout | undefined;
  await Promise.race([Promise.all([renewPages(boxId, isNew), ...connections.map(({ id }) => runners.of(id).tryOut())]), new Promise((resolve) => { timer = setTimeout(resolve, TRY_MS); })]);
  clearTimeout(timer);
  const kept = versionsOf(boxId).filter((n) => n <= getBox(boxId)!.published!).slice(-KEPT_VERSIONS);
  for (const other of versionsOf(boxId)) if (!kept.includes(other)) await discard(boxId, publishedIn(boxId, other));
}

// Nobody is asked before something holds, so it is recorded what held from when.
function record(boxId: number, who: string, what: string, how: string): void {
  const box = { label: getBox(boxId)!.name, boxId };
  const jid = journalStart(who ? { label: who } : box, box, what, {});
  keepWork(jid, how);
  journalEnd(jid, Date.now(), 'ok');
}

// Why nothing was published.
export class NotPublished extends Error {}

// Makes what a box says in its file take effect, and returns how that went, in words for it. With `isQuiet` nothing
// is started for that.
export const publish = (boxId: number, isQuiet = false): Promise<string> => alone(boxId, async () => {
  const { text, exists, reason } = readFile(boxId);
  const before = offeredBy(boxId).map(nameOf);
  if (!exists && !before.length) throw new NotPublished(`There is no ${HERE}, so there is nothing to publish.`);
  const file = understandFile(text);
  const wrong = reason ? [`${BOX_FILE}: ${reason}.`] : file.wrong.map((it) => `${it.entry}: ${it.reason}.`);
  if (wrong.length) throw new NotPublished(`NOTHING is published${before.length ? ', and what was published before goes on' : ''}:\n${wrong.join('\n')}`);

  const { slots, webhooks, pages, tasks } = file;
  const isNew = !isDeepStrictEqual([slots, webhooks, pages], [writtenIn(boxId, 'slots'), writtenIn(boxId, 'webhooks'), writtenIn(boxId, 'pages')]) || !await hasSamePrograms(boxId);
  let version: number | undefined;
  if (isNew) try { version = await makeVersion(boxId, file); } catch (e: any) { throw new NotPublished(`NOTHING is published: ${e.message}.`); }
  takeEffect(boxId, { ...(isNew && { slots, webhooks, pages }), tasks }, version);
  if (!isQuiet) await startAgain(boxId, isNew);
  chatsOf(boxId).sendList();

  const now = offeredBy(boxId);
  const off = before.filter((name) => !now.some((entry) => nameOf(entry) === name));
  const how = `${[describe(now), ...off.map((name) => `${name}: off now.`)].filter(Boolean).join('\n') || 'Nothing is offered.'}\n`;
  if (!isQuiet) record(boxId, '', 'publish', how);
  return how;
});

// Whether there is a version before the one that holds, and going back to it. It holds until the box publishes again.
export const versionBefore = (boxId: number): number | undefined => versionsOf(boxId).filter((n) => n < (getBox(boxId)?.published ?? 0)).at(-1);
export const goBack = (boxId: number): Promise<boolean> => alone(boxId, async () => {
  const version = versionBefore(boxId);
  if (!version) return false;
  takeEffect(boxId, offersOf(boxId, version), version);
  await startAgain(boxId);
  record(boxId, 'The admin', 'go back', `${describe(offeredBy(boxId)) || 'Nothing is offered.'}\n`);
  return true;
});

// ---------- in words, for the box ----------

type Any = Entry<Section>;
const offeredBy = (boxId: number): Any[] => SECTIONS.flatMap((section) => entriesOf(boxId, section) as Any[]).filter(({ says }) => says);
const nameOf = ({ section, name }: Any) => `${section}.${name}`;
const listed = (names: string[]) => (names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names.at(-1)}` : names[0]);

// What whoever is connected can use, with what restricts it.
function shown({ server, asks }: Slot): string {
  const about = ({ approval, limit, input }: Restriction) => {
    const marks = [approval && 'with approval', limit && limitText(limit), input && 'restricted'].filter(Boolean);
    return marks.length ? ` (${marks.join(', ')})` : '';
  };
  if (asks?.isAdvice) return 'gives advice about calls that wait for approval, always in a copy of the box';
  if (asks) return `${asks.name}${about({ approval: asks.approval, limit: asks.limit })}`;
  return Object.entries(server!.tools).map(([name, rule]) => name + about(rule)).join(', ');
}

// How the connections to a slot stand: who has them, and what is wrong with one.
function standingOf(slot: Entry<'slots'>): string[] {
  if (slot.says!.asks?.isAdvice) {
    const about = advisedBy(slot.id).map(({ slot: its, connection }) => `${its ? `${getBox(its.box_id)!.name}: ${its.name}` : HUB_SLOT}${connection ? `, when ${getBox(connection.box_id)!.name} calls it` : ''}`);
    return [about.length ? `is asked about ${listed(about)}.` : 'nobody asks it yet. The admin chooses it under Connections of the box that offers the slot with the calls, with Advice at that slot, or for one box only at its connection to it.'];
  }
  const connections = connectedTo(slot.id);
  if (!connections.length) return ['nobody is connected. The admin connects a box on its page.'];
  const nameOf = ({ box_id }: { box_id: number }) => getBox(box_id)!.name;
  const lines = connections.filter((c) => c.error).map((c) => `for ${nameOf(c)} its server does NOT work: ${c.error}`);
  const works = connections.filter((c) => !c.error);
  if (works.length) lines.unshift(`used by ${listed([...new Set(works.map(nameOf))])}.`);
  // Every server of the slot has the same tools, so one of them tells which are not there.
  const seen = works.map(({ tools }) => tools).find((tools) => tools.length);
  for (const [name, rule] of Object.entries(slot.says!.server?.tools ?? {})) {
    const problem = seen && problemOf(rule, seen.find((tool) => tool.name === name));
    if (problem) lines.push(`${name} is NOT shown: ${problem}. The server has ${listed(seen.map((tool) => tool.name).slice(0, 100)) ?? 'none'}.`);
  }
  return lines;
}

function inLines(entry: Any): string {
  const { section, says } = entry;
  const [about, more] = section === 'slots' ? [shown(says as Slot), standingOf(entry as Entry<'slots'>)]
    : section === 'webhooks' ? webhookInWords(entry as Entry<'webhooks'>) : section === 'pages' ? pageInWords(entry as Entry<'pages'>) : taskInWords(entry as Entry<'tasks'>);
  return [`${nameOf(entry)}, “${says!.title}”: ${about}`, ...more.map((line) => `  ${line}`)].join('\n');
}
const describe = (entries: Any[]) => entries.map(inLines).join('\n');

// What the admin has allowed beyond that, and is asked about.
const allowed = (connection: Connection): string[] => [
  ...allowedOf(connection).map((it) => `The admin has allowed ${it.tool}${'limit' in it ? `: ${it.limit}`
    : ` without approval, when it is called with ${JSON.stringify(it.form)}${Object.entries(it.values).map(([name, [what, ...list]]) => `; ${name}: ${[what, list.join(', ')].filter(Boolean).join(' ')}`).join('')}`}`),
  ...askedAbout(connection.id).map((what) => `The admin is asked about ${what}`),
];

// What `hub` says: what the box offers, and what it is connected to.
export function standing(boxId: number): string {
  const offered = offeredBy(boxId);
  const { text, exists } = readFile(boxId);
  const uses = connectedOf(boxId);
  const about = ({ connection, title }: (typeof uses)[number]) =>
    `${title}. ${connection.slot_id === null ? shownBy(connection).map(({ name }) => name).join(', ') : shown(getEntry('slots', connection.slot_id)!.says!)}${connection.error ? `\n  It does NOT work: ${connection.error}` : ''}${allowed(connection).map((line) => `\n  ${line}`).join('')}`;
  return [
    offered.length ? `You offer:\n${describe(offered)}` : 'You offer nothing.',
    ...((exists || offered.length) && !isInForce(boxId, understandFile(text)) ? [`${BOX_FILE} says something else. hub publish makes that take effect.`] : []),
    uses.length ? `You are connected to:\n${uses.map((it) => `${it.connection.name}: ${about(it)}`).join('\n')}\nA tool that says no limit can be called ${limitText(commonLimit())}. More calls wait until the admin lets them through.` : 'You are connected to nothing.',
  ].join('\n\n') + '\n';
}
