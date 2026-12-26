// The part of a box that belongs to the hub (BX-6): a folder that is written anew for every start. In it Claude
// Code finds what it is told, the way to Claude, what the box is connected to and the command `hub`; and it
// proves to the hub with it which box it is.
import crypto from 'node:crypto';
import fs from 'node:fs';
import type http from 'node:http';
import path from 'node:path';
import { MAIL, boxData, mailData, ofBox } from './places.ts';
import { claudeVariables } from './claude.ts';
import { config } from './config.ts';
import { builtImageName, dataFolder, type ContainerSpec } from './containers.ts';
import { configOf } from './docker.ts';
import { getBox, getSettings, type Box } from './db.ts';
import type { Caller } from './checks.ts';
import { imageOf } from './images.ts';
import { isSame, tokenOf } from './keys.ts';
import { addressOf, mailboxesOf, makeFolder } from './mail.ts';
import { HUB_NAME } from './sites.ts';
import { connectedOf } from './slots.ts';

// Its emails, by where it finds them. A mailbox that is added comes into this folder while the box runs.
export const mailFolder = (boxId: number): Record<string, string> => ({ [MAIL]: makeFolder(mailData(boxId)) });

// ---------- where the hub is ----------

// Where a container reaches the hub; unknown until the hub listens there.
let forBoxes: string | undefined;
export function boxesReachTheHubAt(address: string): void {
  forBoxes = address;
}
// One that is kept to a list of sites reaches it as a site.
function hubFor(box: Box): string {
  const hub = box.sites ? `http://${HUB_NAME}` : forBoxes;
  if (!hub) throw new Error('The hub is not reachable for boxes, so this one would have neither Claude nor what it is connected to. The log of the hub says why.');
  return hub;
}

// ---------- a list of sites (ST-6) ----------

const QUIET = [
  // By themselves Claude Code and the command that drives the browser look for updates and plugins and report
  // on themselves. They are told not to, so that nobody is asked for sites that the box does not need.
  'CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1',
  'CLAUDE_CODE_DISABLE_OFFICIAL_MARKETPLACE_AUTOINSTALL=1',
  'AGENT_BROWSER_NO_VERSION_CHECK=1',
  // Claude Code gives a page up after half a minute in which nothing comes. Without this limit it tries
  // twice, for a minute each, while the admin decides: https://code.claude.com/docs/en/env-vars
  'CLAUDE_CODE_WEBFETCH_SILENCE_MS=0',
];

// What a container of the box is given for its list. What the admin has set is left as it is.
export const keptToList = (box: Box): Pick<ContainerSpec, 'guest'> & { env: string[] } => ({
  env: box.sites ? QUIET.filter((v) => !box.env.some(({ name }) => v.startsWith(`${name}=`))) : [],
  guest: box.sites ? { boxId: box.id } : undefined,
});

// ---------- what Claude is told ----------

const note = (name: string, values: Record<string, string>) => fs.readFileSync(path.join(ofBox, name), 'utf8').replace(/\{(\w+)\}/g, (whole, key) => values[key] ?? whole);

// How to ask for other sites a box is told only if that is of use.
function aboutSites({ sites, sites_approval }: Box): string {
  const isEvery = sites!.includes('*');
  const reached = isEvery ? 'every site over HTTP and HTTPS'
    : sites!.length ? `only these sites, over HTTP and HTTPS: ${sites!.map((site) => `\`${site}\``).join(', ')}` : 'no site';
  return note('sites.md', { sites: reached }) + (sites_approval && !isEvery ? note('sites-asking.md', {}) : '');
}

// The command with which the image of the admin's own starts, as one would type it. An MCP server may be
// just that (MS-1).
async function aboutImage(box: Box): Promise<string> {
  if (imageOf(box).bases?.length) return '';
  const { Entrypoint, Cmd, WorkingDir } = await configOf(builtImageName(imageOf(box)));
  const words = [...Entrypoint ?? [], ...Cmd ?? []].map((word) => (/^[\w@%+=:,./-]+$/.test(word) ? word : `'${word.replaceAll("'", `'\\''`)}'`));
  return words.length ? note('image.md', { command: `${WorkingDir && WorkingDir !== '/' ? `cd ${WorkingDir} && ` : ''}${words.join(' ')}` }) : '';
}

// Writes it for a container, and returns its folder. What runs beside the box has a folder and a `token` of its own.
export async function fillSystem(box: Box, sub = `${boxData(box.id)}/system`, token = tokenOf(box.id)): Promise<string> {
  const folder = dataFolder(sub);
  const hub = hubFor(box);
  fs.rmSync(folder, { recursive: true, force: true });
  fs.cpSync(path.join(ofBox, 'system'), folder, { recursive: true });
  const mailboxes = mailboxesOf(box.id);
  fs.writeFileSync(path.join(folder, 'CLAUDE.md'), [
    note('system/CLAUDE.md', { name: box.name }),
    ...(box.container === 'standard' ? [] : [note('browser.md', { browser: `${config.publicUrl}/boxes/${box.id}/browser` })]),
    ...(box.container === 'own' ? [await aboutImage(box)] : []),
    ...(box.sites ? [aboutSites(box)] : []),
    ...(mailboxes.length ? [note('mail.md', { mailboxes: mailboxes.map((m) => `- \`${MAIL}/${m.name}/\`: ${addressOf(m)}`).join('\n'), days: String(getSettings().journal_days) })] : []),
  ].join(''));
  fs.writeFileSync(path.join(folder, 'hub'), note('system/hub', { token, address: hub }));
  const settings = path.join(folder, 'managed-settings.json');
  fs.writeFileSync(settings, JSON.stringify({
    ...JSON.parse(fs.readFileSync(settings, 'utf8')), env: { DISABLE_AUTOUPDATER: '1', ...claudeVariables(box, hub, token) },
    // Before it opens a site Claude Code asks Anthropic about it, whose site may not be on the list.
    ...(box.sites && { skipWebFetchPreflight: true }),
  }, null, 2));
  writeServers(folder, box, token);
  // Whatever user the container has must be able to read it.
  fs.chmodSync(folder, 0o755);
  for (const entry of fs.readdirSync(folder, { recursive: true, withFileTypes: true })) fs.chmodSync(path.join(entry.parentPath, entry.name), entry.isDirectory() || entry.name === 'hub' ? 0o755 : 0o644);
  return sub;
}

// Writes which MCP servers Claude Code has: the slots to which the box is connected (CN-2). With this file it
// uses the servers in it and no others.
function writeServers(folder: string, box: Box, token: string): void {
  const servers = connectedOf(box.id).map(({ connection: { id, name } }) => [name, { type: 'http', url: `${hubFor(box)}/connections/${id}`, headers: { Authorization: `Bearer ${token}` } }]);
  fs.writeFileSync(path.join(folder, 'managed-mcp.json'), JSON.stringify({ mcpServers: Object.fromEntries(servers) }, null, 2), { mode: 0o644 });
}

// Tells a box that is awake what it is connected to now. Claude Code reads it when somebody says something.
export function tellConnections(boxId: number): void {
  const box = getBox(boxId);
  const folder = dataFolder(`${boxData(boxId)}/system`);
  if (box && fs.existsSync(folder)) writeServers(folder, box, tokenOf(boxId));
}

// ---------- who asks ----------

// What runs for a box in a container of its own, by what it proves itself with. It is not taken for the box:
// what is open for the one is not open for the other. The server of a connection with values has `hasTools`
// false: nothing of the hub is for it (HB-5).
type Apart = { boxId: number; credential: string; label: string; hasTools: boolean; depth: number };
const apart = new Map<string, Apart>();
export function admit(run: Apart): { token: string; dismiss: () => void } {
  const token = crypto.randomBytes(32).toString('base64url');
  apart.set(token, run);
  return { token, dismiss: () => { apart.delete(token); } };
}

export type Asking = { boxId: number; hasTools: boolean; isApart: boolean; caller: Caller };

// Which box, or what runs for one, sent a request to the address that only containers reach. It proves itself
// with what the hub wrote into its part. `guest` is the one whose door it came through.
export function whoAsks(req: http.IncomingMessage, guest?: number): Asking | undefined {
  const given = /^Bearer\s+(\S+)$/i.exec(req.headers.authorization ?? '')?.[1] ?? '';
  const run = apart.get(given);
  if (run) return [undefined, run.boxId].includes(guest) ? { boxId: run.boxId, hasTools: run.hasTools, isApart: true, caller: run } : undefined;
  const boxId = Number(given.split('-', 1)[0]);
  const box = getBox(boxId);
  if (!box || (guest ?? boxId) !== boxId || !isSame(given, tokenOf(boxId))) return undefined;
  return { boxId, hasTools: true, isApart: false, caller: { label: box.name, credential: `box:${boxId}`, boxId, depth: 0 } };
}
