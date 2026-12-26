// What a box may call without a question. Every tool has a limit for each connection: calls that go beyond it wait until the
// admin lets them through (AP-9). And of a tool that needs approval the admin can allow calls of one form for good (AP-10).
// What restricts a tool the slot says; here is what the admin has allowed a box when it asked.
import { ask, awhile, cancel, inOneLine, keepHow, notYet, type Chat, type Ending } from './approvals.ts';
import { LIMIT_MAX, limitText, readLimit, type Limit } from './box-file.ts';
import { all, get, getBox, getConnection, getSettings, run, type Connection } from './db.ts';
import { journalEnd, journalStart, wentThrough } from './journal.ts';
import { hasForm, inWords, readMask } from './masks.ts';
import { calledOf, connectedOf, connectedTo, shownBy, slotOf, type Shown } from './slots.ts';

// ---------- what was allowed for good ----------

// As it was asked for: another limit, or a mask with what such calls are for.
type Form = { arguments: unknown; values?: unknown };
type Says = { limit: string } | Form & { why: string };
type Allowance = { id: number; tool: string; says: Says };

const allowancesOf = (connectionId: number): Allowance[] =>
  all('SELECT id, tool, says FROM allowances WHERE connection_id = ? ORDER BY tool, id', connectionId).map((row) => ({ ...row, says: JSON.parse(row.says) }));

// A form as people see it, with what can stand in each of its places in words. One of a list is a line of its own.
function shown({ arguments: form, values }: Form): { form: object; values: Record<string, string[]> } {
  const mask = readMask(form, values);
  return { form: mask.arguments, values: Object.fromEntries(Object.entries(mask.values).map(([name, schema]) => [name, schema.enum ? ['one of', ...schema.enum.map((one: unknown) => JSON.stringify(one))] : [inWords(schema)]])) };
}
export const allowedOf = (connection: Connection) => allowancesOf(connection.id)
  .filter(({ tool, says }) => !('limit' in says) || isMore(readLimit(says.limit), saidOf(connection, tool)))
  .map(({ id, tool, says }) => ({ id, tool, ...('limit' in says ? says : { ...shown(says), why: says.why }) }));

function keep(connectionId: number, tool: string, says: Says): void {
  // The connection may have been removed meanwhile.
  if (!getConnection(connectionId)) return;
  if ('limit' in says) run(`DELETE FROM allowances WHERE connection_id = ? AND tool = ? AND json_extract(says, '$.limit') IS NOT NULL`, connectionId, tool);
  run('INSERT INTO allowances (connection_id, tool, says) VALUES (?, ?, ?)', connectionId, tool, JSON.stringify(says));
}
export function removeAllowance(id: number): boolean {
  const { changes } = run('DELETE FROM allowances WHERE id = ?', id);
  lookAgain();
  return changes > 0;
}

// Whether calls like this one were allowed.
export const isAllowed = (connectionId: number, tool: string, call: object): boolean =>
  allowancesOf(connectionId).some((it) => it.tool === tool && !('limit' in it.says) && hasForm(readMask(it.says.arguments, it.says.values), call));

// ---------- the limit ----------

// The one of the hub, for whatever says none.
export const commonLimit = (): Limit => ({ count: getSettings().calls_per_hour, seconds: 3600 });
// What the slot of a connection says for a tool, or the hub.
function saidOf(connection: Connection, tool: string): Limit {
  const says = slotOf(connection)?.says;
  return (says?.asks ?? says?.server?.tools[tool])?.limit ?? commonLimit();
}
// What was allowed never holds a tool back: once the slot or the hub says as much or more, that holds.
const isMore = (allowed: Limit, said: Limit) => allowed.seconds === said.seconds && allowed.count > said.count;
// The limit of a tool for a connection.
export function limitOf(connection: Connection, tool: string): Limit {
  const said = saidOf(connection, tool);
  const own = get<{ limit: string }>(`SELECT json_extract(says, '$.limit') AS "limit" FROM allowances WHERE connection_id = ? AND tool = ? AND json_extract(says, '$.limit') IS NOT NULL`, connection.id, tool);
  const allowed = own && readLimit(own.limit);
  return allowed && isMore(allowed, said) ? allowed : said;
}

// The calls of a tool that went through. A call counts from then on, however long it has waited before. Of a session it is
// the beginning that counts, and not the steps.
const WENT = 'FROM journal WHERE connection_id = ? AND tool = ? AND went > ?';
const beginOf = ({ seconds }: Limit) => Date.now() - seconds * 1000;
const howMany = (connectionId: number, tool: string, begin: number): number => get<{ n: number }>(`SELECT COUNT(*) AS n ${WENT}`, connectionId, tool, begin)!.n;

// The limit beyond which one more call would go now, in words; nothing when it would not.
export function limitBefore(connection: Connection, tool: string): string | undefined {
  const limit = limitOf(connection, tool);
  return howMany(connection.id, tool, beginOf(limit)) >= limit.count ? limitText(limit) : undefined;
}

// A request that waits: the number of its entry in the journal, what it is about, and the chats that hear how it ended.
type Waiting = { id: number; boxId: number; connectionId: number; about: string; ended: Promise<Ending>; chats: Set<string> };
// The request for more calls of a tool, for which all of them wait that go beyond the limit: which limit that is, and what
// the box itself has said that it wants.
type More = Waiting & { tool: string; limit: string; wish?: string };
// Why a call does not go: how the request ended for which it waited, or that nobody was asked again; what the limit is, and in
// how many seconds it lets the next one through.
type Held = { how: 'cancelled' } | { how: 'rejected' | 'timed out' | 'refused'; limit: Limit; seconds: number };
// A call beyond the limit: who makes it, its entry in the journal, and what ends its waiting. Without a reason it goes.
type InLine = { who: string; journalId: number; end: (held?: Held) => void };
// What holds for a tool of a connection for a while: the calls that wait, the first one first, and when to look at them
// again; how many more go through, or until when nobody is asked because the admin did not allow more.
type Meanwhile = { line: Set<InLine>; timer?: NodeJS.Timeout; more?: { left: number; until: number }; closed?: number; asked?: More };
const meanwhile = new Map<string, Meanwhile>();
function meanwhileOf(connectionId: number, tool: string): Meanwhile {
  const key = `${connectionId} ${tool}`;
  if (!meanwhile.has(key)) meanwhile.set(key, { line: new Set() });
  return meanwhile.get(key)!;
}
const moreAsked = (connectionId: number, tool: string): More | undefined => meanwhile.get(`${connectionId} ${tool}`)?.asked;

// Lets those in line go that may, the first one first. The others wait for the admin, who is asked once for all of them, or
// until the limit lets the next one through, which one per minute soon does. All of them hear how that has `ended`, and
// `late` that it has waited long enough.
function moveOn(connection: Connection, tool: string, ended?: 'rejected' | 'timed out', late?: InLine): void {
  const now = meanwhileOf(connection.id, tool);
  const { line } = now;
  const limit = limitOf(connection, tool);
  const begin = beginOf(limit);
  let made = howMany(connection.id, tool, begin);
  for (const { journalId, end } of line) {
    const { more } = now;
    if (more && more.left > 0 && more.until > Date.now()) more.left--;
    else if (made >= limit.count) break;
    made++;
    wentThrough(journalId);
    end();
  }
  clearTimeout(now.timer);
  if (!line.size) return;
  const { went } = get<{ went: number }>(`SELECT went ${WENT} ORDER BY went LIMIT 1 OFFSET ?`, connection.id, tool, begin, made - limit.count)!;
  const ms = went - begin;
  const how = ended ?? (!now.asked && (now.closed ?? 0) > Date.now() ? 'refused' : undefined);
  for (const one of [...line]) {
    const its = how ?? (one === late ? 'timed out' : undefined);
    if (its) one.end({ how: its, limit, seconds: Math.ceil(ms / 1000) });
  }
  const [first] = line;
  if (!first) return;
  if (!now.asked) askForMore(connection, tool, first.journalId, first.who);
  now.timer = setTimeout(() => again(connection.id, tool), ms).unref();
}
function again(connectionId: number, tool: string, ended?: 'rejected' | 'timed out', late?: InLine): void {
  const connection = getConnection(connectionId);
  if (connection) moveOn(connection, tool, ended, late);
}

// Lets a call through that stays within the limit, and has every other wait. Returns why it does not go, if so.
export function pass({ connection, tool, who, journalId, signal }: { connection: Connection; tool: string; who: string; journalId: number; signal: AbortSignal }): Promise<Held | undefined> {
  const { line } = meanwhileOf(connection.id, tool);
  return new Promise((resolve) => {
    let isWaiting = false;
    let timer: NodeJS.Timeout | undefined;
    const leave = () => one.end({ how: 'cancelled' });
    const one: InLine = {
      who, journalId,
      end: (held) => {
        line.delete(one);
        clearTimeout(timer);
        signal.removeEventListener('abort', leave);
        if (isWaiting) keepHow(journalId, !held ? 'approved' : held.how === 'refused' ? 'rejected' : held.how);
        resolve(held);
      },
    };
    line.add(one);
    moveOn(connection, tool);
    if (!line.has(one)) return;
    isWaiting = true;
    keepHow(journalId, 'waiting');
    // What the box itself has asked for can wait longer than a call (AP-3).
    timer = setTimeout(() => again(connection.id, tool, undefined, one), getSettings().approval_wait_s * 1000);
    if (signal.aborted) leave(); else signal.addEventListener('abort', leave);
  });
}

// What whoever decides is shown of the last of so many calls.
const CALLS_SHOWN = 3;
const CALL_SHOWN_MAX = 300;
const lastOf = (made: number, connectionId: number, tool: string): string[] =>
  all<{ arguments: string }>(`SELECT arguments ${WENT} ORDER BY went DESC, id DESC LIMIT ?`, connectionId, tool, 0, Math.min(made, CALLS_SHOWN))
    .map(({ arguments: args }) => (args.length > CALL_SHOWN_MAX ? `${args.slice(0, CALL_SHOWN_MAX)}…` : args)).reverse();

// Asks for more calls of a tool: for as many as the box has said that it needs, or for twice the limit when it has reached
// that. Approved for good, that is the limit from then on. Approved once, as many as were asked for go through from then on
// until the time of the limit is over, or as many again as the limit is. The request does not end with the call for which it
// was made, and takes the place of one that waits.
function askForMore(connection: Connection, tool: string, journalId: number, who: string, wanted?: { count: number; why: string }): More {
  const { id: connectionId, box_id: boxId } = connection;
  const limit = limitOf(connection, tool);
  const made = howMany(connectionId, tool, beginOf(limit));
  let count = wanted?.count ?? 2 * limit.count;
  while (!wanted && count <= made) count *= 2;
  const always = limitText({ ...limit, count: Math.min(count, LIMIT_MAX) });
  let isForGood = false;
  const now = meanwhileOf(connectionId, tool);
  const before = now.asked;
  const ended = ask(journalId, {
    who, slot: calledOf(connection).label, tool, limit: limitText(limit), always, ...(wanted ? { why: wanted.why } : { made, calls: lastOf(made, connectionId, tool) }),
  }, { boxId, always: () => { isForGood = true; }, isPatient: !!wanted }).then((how) => {
    // Another has taken its place.
    if (now.asked?.id !== journalId) return how;
    now.asked = undefined;
    const until = Date.now() + limit.seconds * 1000;
    now.closed = how === 'rejected' ? until : undefined;
    if (how === 'approved' && isForGood) keep(connectionId, tool, { limit: always });
    if (how === 'approved' && !isForGood) now.more = { left: wanted?.count ?? limit.count, until };
    again(connectionId, tool, how === 'rejected' || how === 'timed out' ? how : undefined);
    return how;
  });
  now.asked = {
    id: journalId, boxId, connectionId, about: `more calls of ${tool}`, ended, chats: before?.chats ?? new Set(),
    tool, limit: limitText(limit), ...(wanted && { wish: JSON.stringify(wanted) }),
  };
  if (before) cancel(before.id);
  return now.asked;
}

// Limits have changed: who waits for more than one that does not hold any more is looked at anew.
export function lookAgain(): void {
  for (const { asked } of [...meanwhile.values()]) {
    const connection = asked && getConnection(asked.connectionId);
    if (connection && asked.limit !== limitText(limitOf(connection, asked.tool))) cancel(asked.id);
  }
}

// ---------- when a box asks (HB-4) ----------

const wrong = (reason: string): never => { throw new Error(reason); };
const KNOWN = ['tool', 'arguments', 'values', 'limit', 'why'];

// The requests for calls of one form, by what was asked, and how many can wait for one box and be kept for a connection.
const alike = new Map<string, Waiting>();
const ASKED_MAX = 20;
const KEPT_MAX = 100;

// What a box waits for, and how that is put for it once it is known.
type Asked = Pick<Waiting, 'ended' | 'chats'> & { say: (how: Ending) => string };
type Wanted = { boxId: number; connection: Connection; tool: Shown; label: string; why: string };

// Asks for what a box has written as JSON: a larger limit for a tool, or calls of one form without approval. Returns how that
// stands. Fails with what is wrong with it, in words for Claude.
export async function askForCalls(boxId: number, text: string, chat?: Chat): Promise<string> {
  let sent: any;
  try { sent = JSON.parse(text); } catch { /* told below */ }
  if (!sent || typeof sent !== 'object' || Array.isArray(sent)) return wrong('what you ask for has to be a JSON object');
  const strange = Object.keys(sent).find((name) => !KNOWN.includes(name));
  if (strange) wrong(`${strange} is not known here; known are ${KNOWN.join(', ')}`);
  const { tool: label, arguments: form, values, limit } = sent;
  const has = connectedOf(boxId);
  const [, of, name] = /^([\w-]+)\.(.+)$/.exec(String(label)) ?? [];
  const connection = has.find((it) => it.connection.name === of)?.connection;
  const tool = connection && shownBy(connection).find((it) => it.name === name);
  if (!connection || !tool) return wrong(`tool has to be one of yours, such as ${has.flatMap((it) => shownBy(it.connection).map((one) => `${it.connection.name}.${one.name}`)).slice(0, 20).join(', ') || 'payments.query, but you have none'}`);
  const why = inOneLine(typeof sent.why === 'string' ? sent.why : '');
  if (!why) wrong('why is missing: say in one line what the calls are for; the admin decides by it');
  if ((form === undefined) === (limit === undefined)) wrong('ask for one of two: with arguments that calls of this form need no approval any more, or with limit for more calls');
  const it: Wanted = { boxId, connection, tool, label, why };
  const asked = form === undefined ? askForLimit(it, limit) : askForForm(it, { arguments: form, ...(values !== undefined && { values }) });
  if (typeof asked === 'string') return asked;

  const { ended, chats, say } = asked;
  const how = await Promise.race([ended, awhile(ended, chat).then(() => undefined)]);
  if (how) return say(how);
  // A chat that asks for the same again hears it once.
  if (chat && !chats.has(chat.id)) {
    chats.add(chat.id);
    void ended.then((late) => { if (getConnection(connection.id)) chat.tell(say(late)); });
  }
  return notYet(chat);
}

// What a box asks for stands in the journal like a call, under the number that `make` is given.
function record({ boxId, connection, label, why }: Wanted, about: object, make: (id: number) => Promise<Ending>): void {
  const started = Date.now();
  const id = journalStart({ label: getBox(boxId)!.name, boxId }, { ...calledOf(connection), connectionId: undefined }, 'ask_calls', { tool: label, ...about, why });
  void make(id).then((how) => journalEnd(id, started, how === 'approved' ? 'ok' : how));
}

// How the request for more calls of a tool ends. Another can take its place meanwhile.
async function endOfMore(connectionId: number, tool: string): Promise<Ending> {
  for (let asked = moreAsked(connectionId, tool)!; ;) {
    const how = await asked.ended;
    const next = moreAsked(connectionId, tool);
    if (how !== 'cancelled' || !next) return how;
    asked = next;
  }
}

function askForLimit(it: Wanted, given: unknown): Asked | string {
  const { boxId, connection, tool: { name }, label, why } = it;
  const before = limitOf(connection, name);
  const period = limitText(before).split(' per ')[1];
  const { count, seconds } = readLimit(given);
  if (seconds !== before.seconds) wrong(`the limit of ${label} is ${limitText(before)}, so say how many calls you need per ${period}`);
  if (count <= before.count) return `${label} can be called ${limitText(before)} already.`;
  // The admin sees what the box wants, and not what one of its calls has begun or what it has wanted before.
  const wanted = { count, why };
  if (moreAsked(connection.id, name)?.wish !== JSON.stringify(wanted)) record(it, { limit: given }, (id) => askForMore(connection, name, id, getBox(boxId)!.name, wanted).ended);
  return {
    ended: endOfMore(connection.id, name),
    chats: moreAsked(connection.id, name)!.chats,
    say: (how) => {
      const now = limitOf(connection, name);
      if (how === 'approved') return `The admin has allowed more calls of ${label}: ${now.count > before.count ? `${now.count} per ${period} from now on` : `${meanwhileOf(connection.id, name).more?.left ?? 0} within one ${period} from now`}.`;
      return `${how === 'rejected' ? `The admin has not allowed more calls of ${label}. ` : ''}The limit of ${label} is ${limitText(now)}.`;
    },
  };
}

function askForForm(it: Wanted, form: Form): Asked | string {
  const { boxId, connection, tool, label, why } = it;
  if (connection.slot_id === null) wrong('calls of the hub itself are approved one by one');
  if (slotOf(connection)?.says?.asks?.session) wrong('a session is approved step by step, because what a step does depends on those before it');
  if (!tool.rule.approval) return `${label} needs no approval. The limit is ${limitText(limitOf(connection, tool.name))}; when you need more calls, ask for that with limit.`;
  const seen = shown(form);
  const asText = ({ arguments: call, values = {} }: Form) => JSON.stringify([call, values]);
  const kept = allowancesOf(connection.id).filter(({ says }) => !('limit' in says));
  if (kept.some((one) => one.tool === tool.name && asText(one.says as Form) === asText(form))) return `Such calls of ${label} are allowed already.`;
  if (kept.length >= KEPT_MAX) wrong(`${KEPT_MAX} forms of calls are allowed for ${connection.name} already, and that is the most; the admin can remove some`);
  const key = `${connection.id} ${tool.name} ${asText(form)}`;
  if (!alike.has(key)) {
    if ([...alike.values()].filter((one) => one.boxId === boxId).length >= ASKED_MAX) wrong(`${ASKED_MAX} other requests of yours wait for the admin already`);
    record(it, form, (id) => {
      const ended = ask(id, { who: getBox(boxId)!.name, slot: calledOf(connection).label, tool: tool.name, ...seen, why }, { boxId, always: () => {}, isPatient: true }).then((how) => {
        alike.delete(key);
        if (how === 'approved') keep(connection.id, tool.name, { ...form, why });
        return how;
      });
      alike.set(key, { id, boxId, connectionId: connection.id, about: `calls of ${tool.name} without approval`, ended, chats: new Set() });
      return ended;
    });
  }
  const { ended, chats } = alike.get(key)!;
  return {
    ended,
    chats,
    say: (how) => (how === 'approved' ? `The admin has allowed such calls of ${label}: from now on they go through at once.`
      : `${how === 'rejected' ? 'The admin has not allowed' : `Something else is behind ${connection.name} than when you asked about`} such calls of ${label}. Each of them waits for approval as before.`),
  };
}

// What waits for the admin about the tools of a connection.
const waitingFor = (connectionId: number): Waiting[] => [...alike.values(), ...[...meanwhile.values()].flatMap(({ asked }) => asked ?? [])].filter((it) => it.connectionId === connectionId);
export const askedAbout = (connectionId: number): string[] => waitingFor(connectionId).map(({ about }) => about);
const cancelAsked = (connectionId: number) => waitingFor(connectionId).forEach(({ id }) => cancel(id));

// A connection has been removed, and with it what waits for the admin or in line.
export function forgetCalls(connectionId: number): void {
  cancelAsked(connectionId);
  for (const [key, { line, timer }] of [...meanwhile]) {
    if (!key.startsWith(`${connectionId} `)) continue;
    clearTimeout(timer);
    meanwhile.delete(key);
    for (const { end } of [...line]) end({ how: 'cancelled' });
  }
}

// Something else is behind a slot than before, or nothing. What was allowed and asked for was about that.
export function forgetAllowed(slotId: number): void {
  for (const { id } of connectedTo(slotId)) {
    run('DELETE FROM allowances WHERE connection_id = ?', id);
    cancelAsked(id);
  }
}
