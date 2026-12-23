// Makes the items of a chat from the messages of Claude Code, in the same way for a chat that is
// going on and for one that is read from the disk.
import fs from 'node:fs';
import path from 'node:path';
import { apply, type Change, type Items } from './item';

const HOME = process.env.HOME!;
// The folder of the agent, in which Claude Code works and the interface lies.
export const FOLDER = path.dirname(import.meta.dir);
// What people attach to their messages.
export const UPLOADS = `${HOME}/uploads`;
// By this tag the chats of the interface are told from those of other programs that use Claude Code.
export const MARK = 'chat';

// ---------- texts ----------

const LONGEST = 30_000;
const short = (text: string) => (text.length > LONGEST ? `${text.slice(0, LONGEST)}\n… and ${text.length - LONGEST} more characters` : text);
const plain = (text: string) => text.replace(/\x1b\[[\d;]*m/g, '');
const inside = (text: string, tag: string) => text.match(new RegExp(`<${tag}>([^]*?)</${tag}>`))?.[1].trim();

// Attached files are named at the end of what a person says, one in each line. By the mark before
// the name Claude Code reads them at once and gives them to Claude together with the message.
const ATTACHED = '\n\nAttached files:\n';
const LISTED = /\n\nAttached files:\n((?:- @"[^"\n]+"(?:\n|$))+)/g;
export const withFiles = (text: string, files: string[]) => (files.length ? text + ATTACHED + files.map((file) => `- @"${file}"`).join('\n') : text);

export const withoutFiles = (text: string) => text.split(/\s+Attached files:\s+- @"/)[0];

// The files that Claude names, as code or as a link, and that are there. The page opens them.
function filesIn(text: string): string[] {
  const names = [...text.matchAll(/`([^`\n]+)`|\]\(<?([^)>\n]+)>?\)/g)].map(([, code, link]) => code ?? link);
  return [...new Set(names)].filter((name) => {
    try { return fs.statSync(whole(name)).isFile(); } catch { return false; }
  });
}
// The whole path of a file as Claude or the page names it.
export function whole(name: string): string {
  try { name = decodeURI(name); } catch { /* It is not written like a link. */ }
  return path.resolve(FOLDER, name.replace(/^~(?=\/)/, HOME));
}

// Long texts among what a tool is given, such as a file to write, are cut as well.
export const shortInput = (input: Record<string, any> = {}) =>
  Object.fromEntries(Object.entries(input).map(([key, value]) => [key, typeof value === 'string' ? short(value) : value]));

// What can be read already of the JSON in which Claude writes what a tool is to be given. Of a long
// text in it the beginning and the end are enough to see what goes on, and how many lines are between.
export function readable(json: string): Record<string, any> | undefined {
  let [isText, rest] = [false, ''];
  for (let i = 0; i < json.length; i++) {
    const c = json[i];
    if (isText && c === '\\') i++;
    else if (c === '"') isText = !isText;
    else if (isText) continue;
    else if (c === '{' || c === '[') rest = (c === '{' ? '}' : ']') + rest;
    else if (c === '}' || c === ']') rest = rest.slice(1);
  }
  const middle = (text: string) => (text.length > 2000 ? `${text.slice(0, 200)}\n… ${text.slice(200, -1500).split('\n').length - 2} lines …\n${text.slice(-1500)}` : text);
  try { return JSON.parse(json + (isText ? '"' : '') + rest, (_, value) => (typeof value === 'string' ? middle(value) : value)); } catch { return undefined; }
}

// ---------- messages ----------

type Block = { type: string; [key: string]: any };
// A message of Claude Code, just said or saved.
export type Message = {
  type: string; uuid?: string; message?: { content?: string | Block[] }; parent_tool_use_id?: string | null; error?: string; isSynthetic?: boolean;
  // What a tool returned, in parts: just said, and saved.
  tool_use_result?: any; toolUseResult?: any;
};

const picturesIn = (blocks: Block[]) => blocks.filter((b) => b.type === 'image' && b.source?.type === 'base64').map((b) => `data:${b.source.media_type};base64,${b.source.data}`);
const textIn = (blocks: Block[]) => blocks.filter((b) => b.type === 'text').map((b) => b.text).join('\n');

type Patch = NonNullable<Change['item']>;

// What a person said, or what Claude Code says in the place of a person.
function said(at: string, text: string, pictures: string[]): Patch[] {
  const note = (text: string): Patch => ({ id: at, at, kind: 'note', text });
  const command = inside(text, 'command-name');
  if (command) return [{ id: at, at, kind: 'user', text: `${command} ${inside(text, 'command-args') ?? ''}`.trim() }];
  const printed = inside(text, 'local-command-stdout') ?? inside(text, 'local-command-stderr');
  // That the conversation was summarized or the model changed is seen without these words.
  if (printed !== undefined) return printed && !/^(Compacted|Set model to)/.test(plain(printed)) ? [note(short(plain(printed)))] : [];
  if (text.startsWith('<task-notification>')) return [endOf(at, inside(text, 'tool-use-id'), inside(text, 'summary'), inside(text, 'result'))];
  if (/^<(local-command-caveat|system-reminder)>/.test(text)) return [];
  if (text.startsWith('[Request interrupted')) return [note('Stopped')];
  const files = [...text.matchAll(LISTED)].flatMap(([, list]) => list.trim().split('\n').map((line) => line.slice(4, -1)));
  const words = text.replace(LISTED, '\n').trim();
  return words || files.length || pictures.length ? [{ id: at, at, kind: 'user', text: words, files, pictures }] : [];
}

// Something that went on in the background has ended. A helper reports, which belongs to the step
// that started it; of anything else people are told only that it has ended.
export const endOf = (at: string, tool: string | undefined, summary = 'Something in the background has ended', report?: string): Patch =>
  (tool && report ? { id: tool, result: short(report) } : { id: at, kind: 'note', text: summary });

// The items in a message. `id` is the one under which Claude's words were shown while they came.
export function itemsIn({ type, uuid = crypto.randomUUID(), message, parent_tool_use_id, error, isSynthetic, ...rest }: Message, id = uuid): Patch[] {
  const content = message?.content ?? [];
  const blocks: Block[] = typeof content === 'string' ? [{ type: 'text', text: content }] : content;
  const [at, parent] = [uuid, parent_tool_use_id ?? undefined];
  if (type === 'user') {
    const results = blocks.filter((b) => b.type === 'tool_result').map((b): Patch => {
      const parts: Block[] = typeof b.content === 'string' ? [{ type: 'text', text: b.content }] : b.content ?? [];
      const { answers, status } = rest.tool_use_result ?? rest.toolUseResult ?? {};
      // That a helper works in the background is told to Claude with words that are not for people.
      return { id: b.tool_use_id, result: status === 'async_launched' ? '' : short(plain(textIn(parts))), pictures: picturesIn(parts), bad: !!b.is_error, done: true, asks: false, answers };
    });
    // What a subagent is told is seen in the tool that started it.
    return parent || isSynthetic ? results : [...results, ...said(uuid, textIn(blocks), picturesIn(blocks))];
  }
  // A token is given to the agent from outside: signing in would not help where it is refused.
  if (error === 'authentication_failed' && !['CLAUDE_CODE_OAUTH_TOKEN', 'ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN'].some((name) => process.env[name])) return [{ id, at, kind: 'note', signIn: true }];
  if (error) return [{ id, at, kind: 'note', text: textIn(blocks), bad: true }];
  return blocks.flatMap((b, i): Patch[] => {
    const own = i ? `${id}:${i}` : id;
    if (b.type === 'text' && b.text.trim() && b.text !== 'No response requested.') return [{ id: own, at, kind: 'text', text: b.text, files: filesIn(b.text), parent }];
    if (b.type === 'thinking' && b.thinking.trim()) return [{ id: own, at, kind: 'thinking', text: b.thinking, done: true, parent }];
    if (b.type === 'tool_use') return [{ id: b.id, at, kind: 'tool', name: b.name, input: shortInput(b.input), parent }];
    return [];
  });
}

// ---------- saved chats ----------

export const fileOf = (id: string): string | undefined => fs.globSync(`${HOME}/.claude/projects/*/${id}.jsonl`)[0];

// A chat as Claude Code has saved it. The SDK has a function for this, which leaves out what was
// said before the conversation was summarized for Claude, so the file is read here.
export async function saved(id: string): Promise<Items> {
  const items: Items = new Map();
  const file = fileOf(id);
  for (const line of file ? (await Bun.file(file).text()).split('\n') : []) {
    let entry;
    try { entry = JSON.parse(line); } catch { continue; }
    if (entry.isMeta || entry.isSidechain || entry.isCompactSummary) continue;
    // What a command of Claude Code printed.
    if (entry.subtype === 'local_command') for (const item of itemsIn({ type: 'user', uuid: entry.uuid, message: { content: entry.content } })) apply(items, { item });
    if (entry.subtype === 'compact_boundary') apply(items, { item: { id: entry.uuid, kind: 'note', text: SUMMARIZED } });
    // What was said while Claude was at work is saved in its own way.
    const { type, source_uuid, prompt } = entry.attachment ?? {};
    const message = type === 'queued_command' ? { type: 'user', uuid: source_uuid ?? entry.uuid, message: { content: prompt } } : entry;
    if (message.type === 'user' || message.type === 'assistant') for (const item of itemsIn(message)) apply(items, { item: { ...item, ...(message !== entry && { at: entry.uuid }) } });
  }
  // What had not ended then will not end any more.
  for (const item of items.values()) if (item.kind === 'tool') items.set(item.id, { ...item, done: true });
  return items;
}
export const SUMMARIZED = 'The conversation so far was summarized for Claude';
