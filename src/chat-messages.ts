// Makes the items of a chat from the messages of Claude Code, in the same way for a chat that is going on
// and for one that is read from its file. Everything here comes from a box, so nothing of it is trusted:
// this runs in a process of its own, see chat-reader.ts.
import { apply, type Change, type Item, type Items } from './chat-item.ts';

// ---------- texts ----------

const LONGEST = 30_000;
const short = (text: string) => (text.length > LONGEST ? `${text.slice(0, LONGEST)}\n… and ${text.length - LONGEST} more characters` : text);
const plain = (text: string) => text.replace(/\x1b\[[\d;]*m/g, '');
function inside(text: string, tag: string): string | undefined {
  const from = text.indexOf(`<${tag}>`);
  const to = from < 0 ? -1 : text.indexOf(`</${tag}>`, from);
  return to < 0 ? undefined : text.slice(from + tag.length + 2, to).trim();
}

// Attached files are named at the end of what a person says, one in each line. By the mark before
// the name Claude Code reads them at once and gives them to Claude together with the message.
const ATTACHED = '\n\nAttached files:\n';
const LISTED = /\n\nAttached files:\n((?:- @"[^"\n]+"(?:\n|$))+)/g;
export const withFiles = (text: string, files: string[]) => (files.length ? text + ATTACHED + files.map((file) => `- @"${file}"`).join('\n') : text);
export const withoutFiles = (text: string) => text.split(`${ATTACHED}- @"`, 1)[0];

// The names that Claude writes as code or as a link, near the beginning of a long text. Those of files that are
// there the page opens; which these are is not known here.
const NAMED_MAX = 200;
const LOOKED_AT = 200_000;
function namesIn(text: string): string[] {
  const names = [...text.slice(0, LOOKED_AT).matchAll(/`([^`\n]{1,300})`|\]\(<?([^)>\n]{1,300})>?\)/g)].map(([, code, link]) => code ?? link);
  return [...new Set(names)].filter((name) => /[./]/.test(name) && !/^\w+:\/\//.test(name)).slice(0, NAMED_MAX);
}

// Long texts among what a tool is given, such as a file to write, are cut as well.
export const shortInput = (input: Record<string, any> = {}) =>
  Object.fromEntries(Object.entries(input).map(([key, value]) => [key, typeof value === 'string' ? short(value) : value]));

// What can be read already of the JSON in which Claude writes what a tool is to be given. Of a long
// text in it the beginning and the end are enough to see what goes on, and how many lines are between.
export function readable(json: string): Record<string, any> | undefined {
  let isText = false;
  const open: string[] = [];
  for (let i = 0; i < json.length; i++) {
    const c = json[i];
    if (isText && c === '\\') i++;
    else if (c === '"') isText = !isText;
    else if (isText) continue;
    else if (c === '{' || c === '[') open.push(c === '{' ? '}' : ']');
    else if (c === '}' || c === ']') open.pop();
  }
  const middle = (text: string) => (text.length > 2000 ? `${text.slice(0, 200)}\n… ${text.slice(200, -1500).split('\n').length - 2} lines …\n${text.slice(-1500)}` : text);
  try { return JSON.parse(json + (isText ? '"' : '') + open.reverse().join(''), (_, value) => (typeof value === 'string' ? middle(value) : value)); } catch { return undefined; }
}

// ---------- what auto mode has stopped (CH-9) ----------

// What was not done, and why, in a line for people: by a rule, or in the first sentence of what Claude Code tells Claude.
function stopIn(text: string): string | undefined {
  const [sentence] = /^(?:Permission for this (?:action|tool use) was denied|Auto mode is unavailable)[^.]{0,200}\./.exec(text) ?? [];
  const [, rule] = /: \[([^\]\n]{1,200})\]/.exec(text) ?? [];
  return sentence && rule ? `Stopped by auto mode: ${rule}` : sentence;
}

// What is said to Claude when a person allows it all the same. People see the first line. The rest was written by Claude, who
// may have been deceived, and must not pass for words of the person: so nothing in it ends the part of the hub.
export const asAllowed = ({ id, name, input = {} }: Item): string => `<grimbox allows="${id}">
Allowed: ${String(input.description ?? name).split(/[\n<]/)[0]}
The user has seen what auto mode stopped, and allows it. Do it as it was, if it is still needed: ${name} ${JSON.stringify(input).replaceAll('<', '\\u003c')}
</grimbox>`;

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

// What a person said, or what Claude Code or the hub says in the place of a person.
function said(at: string, text: string, pictures: string[]): Patch[] {
  const note = (text: string): Patch => ({ id: at, at, kind: 'note', text });
  const command = inside(text, 'command-name');
  if (command) return [{ id: at, at, kind: 'user', text: `${command} ${inside(text, 'command-args') ?? ''}`.trim() }];
  const printed = inside(text, 'local-command-stdout') ?? inside(text, 'local-command-stderr');
  // That the conversation was summarized or the model changed is seen without these words.
  if (printed !== undefined) return printed && !/^(Compacted|Set model to)/.test(plain(printed)) ? [note(short(plain(printed)))] : [];
  if (text.startsWith('<task-notification>')) return [endOf(at, inside(text, 'tool-use-id'), inside(text, 'summary'), inside(text, 'result'))];
  if (/^<(local-command-caveat|system-reminder)>/.test(text)) return [];
  // The hub can say something by itself, or before what a person says; of that people see the first line.
  const [, allows, byHub, after = ''] = /^<grimbox(?: allows="([\w-]+)")?>([^]*?)<\/grimbox>([^]*)$/.exec(text) ?? [];
  if (allows) return [{ id: allows, stopped: '' }, note(byHub.trim().split('\n')[0])];
  if (byHub !== undefined) return after.trim() ? [{ ...note(byHub.trim().split('\n')[0]), id: `${at}:hub` }, ...said(at, after.trim(), pictures)] : [note(byHub.trim())];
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
      const text = plain(textIn(parts));
      const stopped = b.is_error ? stopIn(text) : undefined;
      // That a helper works in the background, or that something was stopped, is told to Claude with words that are not for people.
      return { id: b.tool_use_id, result: stopped || status === 'async_launched' ? '' : short(text), pictures: picturesIn(parts), bad: !!b.is_error, done: true, asks: false, answers, stopped };
    });
    // What a subagent is told is seen in the tool that started it.
    return parent || isSynthetic ? results : [...results, ...said(uuid, textIn(blocks), picturesIn(blocks))];
  }
  if (error) return [{ id, at, kind: 'note', text: textIn(blocks), bad: true }];
  return blocks.flatMap((b, i): Patch[] => {
    const own = i ? `${id}:${i}` : id;
    if (b.type === 'text' && b.text.trim() && b.text !== 'No response requested.') return [{ id: own, at, kind: 'text', text: b.text, files: namesIn(b.text), parent }];
    if (b.type === 'thinking' && b.thinking.trim()) return [{ id: own, at, kind: 'thinking', text: b.thinking, done: true, parent }];
    if (b.type === 'tool_use') return [{ id: b.id, at, kind: 'tool', name: b.name, input: shortInput(b.input), parent }];
    return [];
  });
}

// What a talk is called that was begun inside a box, and when that was, from how its file begins: by the name that it was given,
// or by what was said first. There is none for what a program has asked: Claude Code notes who has started it, and what Claude
// starts itself it notes like the chat in which that was done.
export function beginningIn(start: string): { name: string; at: number } | undefined {
  let name: string | undefined;
  for (const line of start.split('\n')) {
    try {
      const entry = JSON.parse(line);
      if (entry.type === 'custom-title') name = String(entry.customTitle);
      if (entry.type !== 'user' || entry.isMeta) continue;
      // After /clear Claude Code goes on in another file, which begins with that.
      const first = itemsIn(entry).find(({ kind, text }) => kind === 'user' && text !== '/clear');
      if (first) return entry.entrypoint === 'sdk-cli' ? undefined : { name: name ?? first.text!, at: Date.parse(entry.timestamp) || Date.now() };
    } catch { /* It is no message, or not all of one. */ }
  }
  return undefined;
}

// The name that a talk was given last, with the command /rename for example, in what Claude Code has saved of it.
export function nameIn(text: string): string | undefined {
  let name: string | undefined;
  for (const line of text.split('\n')) {
    if (!line.includes('"custom-title"')) continue;
    try {
      const { type, customTitle } = JSON.parse(line);
      if (type === 'custom-title' && typeof customTitle === 'string' && customTitle.trim()) name = customTitle;
    } catch { /* It is not all of a line. */ }
  }
  return name;
}

export const SUMMARIZED = 'The conversation so far was summarized for Claude';

// A chat as Claude Code has saved it, line by line, or only what was said up to a message of it.
export function saved(text: string, upTo?: string): Items {
  const items: Items = new Map();
  for (const line of text.split('\n')) {
    let entry;
    try { entry = JSON.parse(line); } catch { continue; }
    if (!entry || typeof entry !== 'object' || entry.isMeta || entry.isSidechain || entry.isCompactSummary) continue;
    // What a command of Claude Code printed.
    if (entry.subtype === 'local_command') for (const item of itemsIn({ type: 'user', uuid: entry.uuid, message: { content: entry.content } })) apply(items, { item });
    if (entry.subtype === 'compact_boundary') apply(items, { item: { id: entry.uuid, kind: 'note', text: SUMMARIZED } });
    // What was said while Claude was at work is saved in its own way.
    const { type, source_uuid, prompt } = entry.attachment ?? {};
    const message = type === 'queued_command' ? { type: 'user', uuid: source_uuid ?? entry.uuid, message: { content: prompt } } : entry;
    if (message.type === 'user' || message.type === 'assistant') for (const item of itemsIn(message)) apply(items, { item: { ...item, ...(message !== entry && { at: entry.uuid }) } });
    if (upTo && entry.uuid === upTo) break;
  }
  // What had not ended then will not end any more.
  for (const item of items.values()) if (item.kind === 'tool') items.set(item.id, { ...item, done: true });
  return items;
}
