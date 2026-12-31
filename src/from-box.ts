// What boxes ask the hub (section 14): what is said to Claude, calls of the tools to which a box is connected, and
// the command `hub`. It comes to an address that only containers reach.
import type http from 'node:http';
import { askForCalls } from './allowances.ts';
import { inOneLine, type Chat } from './approvals.ts';
import { canTell, chatsOf } from './chats.ts';
import { passToClaude } from './claude.ts';
import { getBox } from './db.ts';
import { callFromBox, handleConnection } from './mcp.ts';
import { HttpError, LARGE_BODY, SMALL_BODY, readText } from './http.ts';
import { NotPublished, publish, standing } from './publish.ts';
import { askFor, standingOf, timeOf } from './sites.ts';
import { connectedOf } from './slots.ts';
import { whoAsks } from './system.ts';

// Why a command did not do what it was asked.
class No extends Error {}

export async function handleFromBox(req: http.IncomingMessage, res: http.ServerResponse, guest?: number): Promise<void> {
  const { pathname, searchParams } = new URL(req.url ?? '/', 'http://hub');
  const who = whoAsks(req, guest);
  if (pathname.startsWith('/claude/')) return passToClaude(req, res, req.url!.slice('/claude'.length), getBox(who?.boxId ?? guest ?? 0), !!who);
  const connection = /^\/connections\/(\d+)$/.exec(pathname)?.[1];
  if (connection) return handleConnection(req, res, who?.hasTools ? connectedOf(who.boxId).find((it) => it.connection.id === Number(connection)) : undefined, who?.caller);

  // The command `hub`. Its answer begins with a line that says whether it was done, for the script to know.
  const [, command, what = ''] = /^\/hub\/(state|publish|call|ask)(?:\/([\w./-]+))?$/.exec(pathname) ?? [];
  if (!command) throw new HttpError(404, 'There is nothing at this address.');
  if (!who) throw new HttpError(403, 'The hub does not know this box.');
  const say = (word: 'yes' | 'no', text: string) => { res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' }).end(`${word}\n${text.trimEnd()}\n`); };
  try {
    if (!who.hasTools) throw new No('This is the server of a connection. What the hub does for the box it does not do here.');
    const text = req.method === 'POST' ? await readText(req, command === 'call' ? LARGE_BODY : SMALL_BODY) : '';
    if (command === 'call') {
      const { ok, answer } = await callFromBox(res, connectedOf(who.boxId), who.caller, what, text);
      return say(ok ? 'yes' : 'no', answer);
    }
    // What runs beside the box is thrown away, so it has nothing to publish.
    if (command === 'publish' && who.isApart) throw new No('Only the box itself publishes, and this is a copy of it.');
    if (command === 'ask' && who.caller.isAdvising) throw new No('The admin waits for your advice, and is asked for nothing else meanwhile. Do without it, and say so.');
    say('yes', command === 'state' ? state(who.boxId) : command === 'publish' ? await publish(who.boxId) : await ask(who.boxId, what, text, searchParams.get('chat') ?? ''));
  } catch (e) {
    if (!(e instanceof No || e instanceof NotPublished)) throw e;
    say('no', e.message);
  }
}

const state = (boxId: number) => standing(boxId) + (getBox(boxId)!.sites ? `\nSites:\n${standingOf(boxId)}\n` : '');

// A box asks the admin for something, and hears later how that was decided if one of its chats can be told.
async function ask(boxId: number, what: string, text: string, id: string): Promise<string> {
  const tell = (how: string) => void chatsOf(boxId).tell(id, `<grimbox>\n${how}\n</grimbox>`).catch((e) => console.error(`Box ${boxId} could not be told what was decided: ${e.message}`));
  const chat = canTell(boxId, id) ? { id, tell } : undefined;
  if (what === 'sites') return askForSites(boxId, text, chat);
  if (what !== 'calls') throw new No('You can ask for sites or calls: hub help says how.');
  try { return await askForCalls(boxId, text, chat); } catch (e: any) { throw new No(`Nobody was asked: ${e.message}.`); }
}

// One that is kept to a list of sites asks for others by their names (ST-4). Each line begins with what it is.
async function askForSites(boxId: number, text: string, chat: Chat | undefined): Promise<string> {
  if (!getBox(boxId)!.sites) return 'You are not kept to a list of sites: you reach every site already.';
  const lines = text.split('\n').map((line) => /^(\w+) (.*)$/.exec(line)).filter((line) => line !== null);
  const said = (what: string) => lines.filter(([, word]) => word === what).map(([, , it]) => it);
  const [names, why, wanted] = [said('site').slice(0, 100), inOneLine(said('why')[0] ?? ''), said('for')[0]];
  if (!names.length || !why) throw new No('Name the sites, and say in a few words what you need them for: hub ask sites <site> <site> --for 2h --why "<what for>"');
  const time = wanted === undefined ? undefined : timeOf(wanted);
  if (wanted !== undefined && !time) throw new No('The time is written like 30m, 2h or 3d, and is a week at most.');
  return askFor(boxId, names, why, chat, time);
}
