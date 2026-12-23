// A chat that is going on: `bun chat.ts <what it has to know, as JSON>`. It runs on its own, apart
// from the server, so that it goes on while the interface is restarted. The two talk over a socket
// in lines of JSON: the server is told everything that is known of the chat first and then each
// change, and passes on what people do.
import fs from 'node:fs';
import net from 'node:net';
import { query, renameSession, tagSession, type EffortLevel, type PermissionResult, type SDKUserMessage } from '@anthropic-ai/claude-agent-sdk';
import { apply, type Change, type Items, type State } from './item';
import { endOf, FOLDER, itemsIn, MARK, type Message, readable, saved, shortInput, SUMMARIZED } from './messages';

export type Start = { id: string; socket: string; fresh: boolean; title?: string; model?: string; effort?: EffortLevel };
export type Order = {
  say?: { id: string; text: string };
  stop?: true;
  // The answer to what Claude asks: the choices, or a word against it, or neither, which is a yes.
  answer?: { id: string; answers?: Record<string, string>; no?: string };
  model?: string;
  effort?: EffortLevel | '';
  end?: true;
};
// What Claude is told about how its words are shown.
const SHOWN = `# How people see you

People read your answers in a web page that shows Markdown. They do not see what your tools print
unless they look for it. A file that you name as code or as a link they open or download with a
click, so name the files you made for them. A web page is shown to them only if it is a single file
with everything in it. The files they attach are deleted together with the chat: copy what has to
stay into \`sources/\`.`;

const { id, socket, fresh, title, model, effort }: Start = JSON.parse(process.argv[2]);
const items: Items = fresh ? new Map() : await saved(id);
const now = { state: 'idle' as State, since: Date.now(), doing: '', tasks: [] as string[] };

// ---------- the server ----------

const servers = new Set<net.Socket>();
const tell = (message: object) => { for (const server of servers) server.write(`${JSON.stringify(message)}\n`); };
function change(it: Change): void {
  apply(items, it);
  tell(it);
}
const put = (item: Change['item']) => change({ item });
const note = (text: string, bad = false) => put({ id: crypto.randomUUID(), kind: 'note', text, bad });

function become(state: State, doing = ''): void {
  if (state === now.state && doing === now.doing) return;
  if (now.state === 'idle') now.since = Date.now();
  Object.assign(now, { state, doing });
  tell(now);
}

fs.rmSync(socket, { force: true });
net.createServer((server) => {
  servers.add(server);
  server.on('close', () => servers.delete(server)).on('error', () => {});
  server.write(`${JSON.stringify({ items: [...items.values()], ...now, ...offers })}\n`);
  let rest = '';
  server.setEncoding('utf8').on('data', (text) => {
    const lines = (rest + text).split('\n');
    rest = lines.pop()!;
    for (const line of lines) obey(JSON.parse(line)).catch((e) => note(String(e?.message ?? e), true));
  });
}).listen(socket);

// ---------- Claude Code ----------

const unsaid: SDKUserMessage[] = [];
let wake = () => {};
let ended = false;
async function* said(): AsyncGenerator<SDKUserMessage> {
  while (!ended) {
    while (unsaid.length) yield unsaid.shift()!;
    if (!ended) await new Promise<void>((resolve) => { wake = resolve; });
  }
}

// What waits for the answer of a person, by the identifier of the tool.
const asked = new Map<string, (answer: PermissionResult) => void>();
// The models and the commands that Claude Code has.
let offers: { models?: object[]; commands?: object[] } = {};
let complaint = '';

const claude = query({
  prompt: said(),
  options: {
    cwd: FOLDER,
    ...(fresh ? { sessionId: id } : { resume: id }),
    model, effort,
    pathToClaudeCodeExecutable: Bun.which('claude')!,
    systemPrompt: { type: 'preset', preset: 'claude_code', append: SHOWN },
    permissionMode: 'bypassPermissions',
    allowDangerouslySkipPermissions: true,
    includePartialMessages: true,
    // What a person said is repeated when Claude reads it.
    extraArgs: { 'replay-user-messages': null },
    thinking: { type: 'adaptive', display: 'summarized' },
    stderr: (text) => { complaint = (complaint + text).slice(-2000); },
    // Nothing needs a permission, so this is called only for what is a question itself.
    canUseTool: (name, input, { toolUseID, signal }) => new Promise((resolve) => {
      const settle = (answer: PermissionResult) => {
        if (!asked.delete(toolUseID)) return;
        put({ id: toolUseID, asks: false });
        if (!asked.size) become('working');
        resolve(answer.behavior === 'allow' ? { ...answer, updatedInput: { ...input, ...answer.updatedInput } } : answer);
      };
      asked.set(toolUseID, settle);
      signal.addEventListener('abort', () => settle({ behavior: 'deny', message: 'Interrupted' }));
      put({ id: toolUseID, kind: 'tool', name, input: shortInput(input), asks: true });
      become('asking');
    }),
  },
});

claude.initializationResult().then(({ models, commands }) => {
  offers = { models, commands };
  tell(offers);
}).catch(() => {});

async function obey({ say, stop, answer, model, effort, end }: Order): Promise<void> {
  if (say) {
    // Whoever writes in place of choosing has answered as well.
    for (const settle of [...asked.values()]) settle({ behavior: 'deny', message: 'The user did not choose. What they say instead follows.' });
    for (const item of itemsIn({ type: 'user', uuid: say.id, message: { content: say.text } })) put({ ...item, waits: now.state !== 'idle' });
    become('working', now.doing);
    unsaid.push({ type: 'user', message: { role: 'user', content: say.text }, parent_tool_use_id: null, uuid: say.id as SDKUserMessage['uuid'] });
    wake();
  }
  if (stop && isTurn) await claude.interrupt();
  // The first message may not have reached Claude yet.
  else if (stop) isStopped = now.state === 'working';
  if (answer) {
    const { id, no, answers } = answer;
    const settle = asked.get(id);
    if (settle) settle(no !== undefined ? { behavior: 'deny', message: no || 'The user declined.' } : { behavior: 'allow', updatedInput: answers && { answers } });
    else if (answers && !items.get(id)?.answers) {
      // The agent has slept since it asked, so nothing waits for the answer any more. It is said instead.
      put({ id, answers });
      await obey({ say: { id: crypto.randomUUID(), text: Object.entries(answers).map(([question, given]) => `${question} ${given}`).join('\n') } });
    }
  }
  if (model !== undefined) await claude.setModel(model || undefined);
  if (effort !== undefined) await claude.applyFlagSettings({ effortLevel: effort || null });
  if (end) finish();
}

function finish(): void {
  ended = true;
  wake();
  // It ends by itself when nothing more can be said to it, unless something still goes on in it.
  setTimeout(() => { claude.close(); leave(); }, 3000);
}
function leave(): never {
  fs.rmSync(socket, { force: true });
  process.exit();
}
process.on('SIGTERM', finish);

// Whether Claude is answering, and whether it is to be stopped as soon as it does.
let isTurn = false;
let isStopped = false;
// The words or thoughts that are coming in, and the message they are a part of.
let coming: string | undefined;
let since = 0;
let message = '';
// The tool that Claude is writing the input of, what it has written, and when that was told last.
let writing: { id: string; json: string; at: number } | undefined;
let marked = !fresh;

function hearPart({ event, parent_tool_use_id }: any): void {
  if (parent_tool_use_id) return;
  if (event.type === 'message_start') message = event.message.id;
  if (event.type === 'content_block_start') {
    const { type, name, id } = event.content_block;
    coming = type === 'text' || type === 'thinking' ? `${message}:${event.index}` : undefined;
    since = Date.now();
    if (coming) put({ id: coming, kind: type, text: '' });
    if (type === 'tool_use') put({ id, kind: 'tool', name, input: {} });
    writing = type === 'tool_use' ? { id, json: '', at: 0 } : undefined;
  }
  const text = event.delta?.text ?? event.delta?.thinking;
  if (event.type === 'content_block_delta' && coming && text) change({ more: { id: coming, text } });
  if (writing && event.delta?.partial_json) {
    writing.json += event.delta.partial_json;
    const input = Date.now() - writing.at > 250 && readable(writing.json);
    if (input) {
      put({ id: writing.id, input });
      writing.at = Date.now();
    }
  }
  if (event.type === 'content_block_stop') {
    writing = undefined;
    const part = coming ? items.get(coming) : undefined;
    if (part && !part.text) change({ drop: part.id });
    else if (part?.kind === 'thinking') put({ id: part.id, seconds: Math.max(1, Math.round((Date.now() - since) / 1000)) });
    coming = undefined;
  }
}

function hear(m: any): void {
  if (m.type === 'stream_event') return hearPart(m);
  // What was said while Claude was at work stands where Claude has read it.
  const read = items.get(m.isReplay ? m.uuid : m.type === 'command_lifecycle' && m.state === 'started' ? m.command_uuid : '');
  if (read?.waits) {
    change({ drop: read.id });
    put({ ...read, waits: false, at: undefined });
  }
  if (m.isReplay && read) return;
  if (m.type === 'assistant' || m.type === 'user') {
    for (const item of itemsIn(m as Message, m.parent_tool_use_id ? undefined : coming)) put(item);
    // The chat is saved by now.
    if (!marked) void tagSession(id, MARK, { dir: FOLDER }).then(async () => { if (title) await renameSession(id, title, { dir: FOLDER }); }).catch(() => { marked = false; });
    marked = true;
  }
  if (m.type === 'result') {
    isTurn = isStopped = false;
    if (m.subtype !== 'success' && m.terminal_reason !== 'aborted_streaming' && m.terminal_reason !== 'aborted_tools') note(m.errors?.join('\n') || 'It ended with an error', true);
    for (const item of items.values()) if (item.kind === 'tool' && !item.done) put({ id: item.id, done: true });
    if (![...items.values()].some((item) => item.waits)) become('idle');
  }
  if (m.type !== 'system') return;
  if (m.subtype === 'init') {
    isTurn = true;
    if (isStopped) void claude.interrupt().catch(() => {});
    else if (!asked.size) become('working');
  }
  if (m.subtype === 'background_tasks_changed') {
    now.tasks = m.tasks.filter((task: { ambient?: boolean }) => !task.ambient).map((task: { description: string }) => task.description);
    tell(now);
  }
  if (m.subtype === 'status' && now.state === 'working') become('working', m.status === 'compacting' ? 'Summarizing the conversation' : '');
  if (m.subtype === 'api_retry') become('working', 'Claude is busy, trying again');
  if (m.subtype === 'compact_boundary') note(SUMMARIZED);
  if (m.subtype === 'local_command_output') note(m.content);
  // What was waited for has no file of its own.
  if (m.subtype === 'task_notification' && m.output_file && !m.skip_transcript) put(endOf(m.uuid, m.tool_use_id, m.summary, m.summary_is_report && m.summary));
}

try {
  for await (const m of claude) hear(m);
} catch (e) {
  if (!ended) note(`Claude Code has ended: ${(e as Error).message}\n${complaint}`.trim(), true);
}
become('idle');
// What was told last has to reach the server.
setTimeout(leave, 200);
