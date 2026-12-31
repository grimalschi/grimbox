// Reads what Claude Code says in the chats of boxes, and says to it what people do. All of that comes from
// containers, so it is read by this process of its own, which can open no file, start no program and has no
// keys (CH-2). The hub starts it and talks to it in lines of JSON over its input and output.
import { apply, type Change, type Item, type Items, type State } from './chat-item.ts';
import { asAllowed, endOf, itemsIn, readable, saved, shortInput, SUMMARIZED, type Message } from './chat-messages.ts';
import { Lines } from './lines.ts';

// What people do in a chat.
export type Order = {
  say?: { id: string; text: string };
  stop?: true;
  // The answer to what Claude asks or auto mode has stopped: the choices, or a word against it, or neither, which is a yes.
  answer?: { id: string; answers?: Record<string, string>; no?: string };
  model?: string;
  effort?: string;
};
// What the hub says here about the chat `id`: that it begins, with what was saved of it, what was printed in
// it, that it is over, and what people do. With `ask` it wants the items of a saved chat.
export type ToReader = { id?: string; begin?: { saved: string; upTo?: string }; out?: string; err?: string; over?: string; order?: Order; ask?: number; saved?: string; upTo?: string };
// What it hears: a change of a chat, or all of it, a line for Claude Code, and what can be chosen in it.
export type FromReader = {
  id?: string; tell?: Change & { items?: Item[] }; line?: object; choices?: { models: object[]; commands: object[] }; answer?: number; items?: Item[];
};

const send = (message: FromReader) => process.stdout.write(`${JSON.stringify(message)}\n`);

// What Claude is told about how its words are shown.
const SHOWN = `# How people see you

People read your answers in a web page that shows Markdown. They do not see what your tools print
unless they look for it. A file in \`/workspace\` or in your home that you name as code or as a link
they open or download with a click, so name the files you made for them. A web page is shown to them
like that only if it is a single file with everything in it. The files they attach are deleted
together with the chat: copy what has to stay into \`sources/\`.`;

// A line may hold pictures, but one that never ends is given up.
const LINE_MAX = 64 * 1024 * 1024;

class Chat {
  private readonly id: string;
  private readonly items: Items;
  private readonly now = { state: 'idle' as State, since: Date.now(), doing: '', tasks: [] as string[] };
  // What waits for the answer of a person: the request of Claude Code, by the identifier of the tool.
  private readonly asked = new Map<string, { request: string; input: object }>();
  private requests = 0;
  private initialize = '';
  private readonly lines = new Lines();
  private complaint = '';
  // Whether Claude is answering, and whether it is to be stopped as soon as it does.
  private isTurn = false;
  private isStopped = false;
  // The words or thoughts that are coming in, and the message they are a part of.
  private coming: string | undefined;
  private since = 0;
  private message = '';
  // The tool that Claude is writing the input of, what it has written, and when that was told last.
  private writing: { id: string; json: string; at: number } | undefined;

  constructor(id: string, { saved: text, upTo }: NonNullable<ToReader['begin']>) {
    this.id = id;
    this.items = saved(text, upTo);
    this.tell({ items: [...this.items.values()], ...this.now });
    this.initialize = this.request({ subtype: 'initialize', appendSystemPrompt: SHOWN });
  }

  private tell(change: FromReader['tell']): void {
    send({ id: this.id, tell: change });
  }
  private change(it: Change): void {
    apply(this.items, it);
    this.tell(it);
  }
  private put(item: Change['item']): void {
    this.change({ item });
  }
  private note(text: string, bad = false): void {
    this.put({ id: crypto.randomUUID(), kind: 'note', text, bad });
  }

  private become(state: State, doing = ''): void {
    if (state === this.now.state && doing === this.now.doing) return;
    if (this.now.state === 'idle') this.now.since = Date.now();
    Object.assign(this.now, { state, doing });
    this.tell({ ...this.now });
  }

  // ---------- to Claude Code ----------

  private request(request: object): string {
    const request_id = `hub-${++this.requests}`;
    send({ id: this.id, line: { type: 'control_request', request_id, request } });
    return request_id;
  }

  private settle(toolId: string, answer: { behavior: 'allow'; updatedInput?: object } | { behavior: 'deny'; message: string } | undefined): void {
    const asked = this.asked.get(toolId);
    if (!asked) return;
    this.asked.delete(toolId);
    this.put({ id: toolId, asks: false });
    if (!this.asked.size) this.become('working');
    if (!answer) return;
    const response = answer.behavior === 'allow' ? { ...answer, updatedInput: { ...asked.input, ...answer.updatedInput }, toolUseID: toolId } : { ...answer, toolUseID: toolId };
    send({ id: this.id, line: { type: 'control_response', response: { subtype: 'success', request_id: asked.request, response } } });
  }

  obey({ say, stop, answer, model, effort }: Order): void {
    if (say) {
      // Whoever writes in place of choosing has answered as well.
      for (const id of [...this.asked.keys()]) this.settle(id, { behavior: 'deny', message: 'The user did not choose. What they say instead follows.' });
      for (const item of itemsIn({ type: 'user', uuid: say.id, message: { content: say.text } })) this.put({ ...item, ...(item.kind && { waits: this.now.state !== 'idle' }) });
      this.become('working', this.now.doing);
      send({ id: this.id, line: { type: 'user', message: { role: 'user', content: say.text }, parent_tool_use_id: null, uuid: say.id } });
    }
    if (stop && this.isTurn) this.request({ subtype: 'interrupt' });
    // The first message may not have reached Claude yet.
    else if (stop) this.isStopped = this.now.state === 'working';
    if (answer) {
      const { id, no, answers } = answer;
      const item = this.items.get(id);
      if (this.asked.has(id)) this.settle(id, no !== undefined ? { behavior: 'deny', message: no || 'The user declined.' } : { behavior: 'allow', updatedInput: answers && { answers } });
      // Claude has gone on without it, so a yes is said. A word against it changes nothing.
      else if (item?.stopped) { if (no === undefined) this.obey({ say: { id: crypto.randomUUID(), text: asAllowed(item) } }); }
      else if (answers && !item?.answers) {
        // The box has slept since it asked, so nothing waits for the answer any more. It is said instead.
        this.put({ id, answers });
        this.obey({ say: { id: crypto.randomUUID(), text: Object.entries(answers).map(([question, given]) => `${question} ${given}`).join('\n') } });
      }
    }
    if (model !== undefined) this.request({ subtype: 'set_model', ...(model && { model }) });
    if (effort !== undefined) this.request({ subtype: 'apply_flag_settings', settings: { effortLevel: effort || null } });
  }

  // ---------- from Claude Code ----------

  out(text: string): void {
    const lines = this.lines.add(text);
    if (this.lines.length > LINE_MAX) this.lines.end();
    for (const line of lines) {
      let message: any;
      if (line.startsWith('{')) try { message = JSON.parse(line); } catch { /* It printed something else. */ }
      if (message) this.hear(message);
      else if (line.trim()) this.err(`${line}\n`);
    }
  }

  err(text: string): void {
    this.complaint = (this.complaint + text).slice(-2000);
  }

  // It has ended. `why` is said when nobody has asked for it.
  over(why: string): void {
    if (why) this.note(`${why}\n${this.complaint}`.trim(), true);
    for (const id of [...this.asked.keys()]) this.settle(id, undefined);
    this.become('idle');
  }

  private hearPart({ event, parent_tool_use_id }: any): void {
    if (parent_tool_use_id) return;
    if (event.type === 'message_start') this.message = event.message.id;
    if (event.type === 'content_block_start') {
      const { type, name, id } = event.content_block;
      this.coming = type === 'text' || type === 'thinking' ? `${this.message}:${event.index}` : undefined;
      this.since = Date.now();
      if (this.coming) this.put({ id: this.coming, kind: type, text: '' });
      if (type === 'tool_use') this.put({ id, kind: 'tool', name, input: {} });
      this.writing = type === 'tool_use' ? { id, json: '', at: 0 } : undefined;
    }
    const text = event.delta?.text ?? event.delta?.thinking;
    if (event.type === 'content_block_delta' && this.coming && text) this.change({ more: { id: this.coming, text } });
    const { writing } = this;
    if (writing && event.delta?.partial_json) {
      writing.json += event.delta.partial_json;
      const input = Date.now() - writing.at > 250 && readable(writing.json);
      if (input) {
        this.put({ id: writing.id, input });
        writing.at = Date.now();
      }
    }
    if (event.type === 'content_block_stop') {
      this.writing = undefined;
      const part = this.coming ? this.items.get(this.coming) : undefined;
      if (part && !part.text) this.change({ drop: part.id });
      else if (part?.kind === 'thinking') this.put({ id: part.id, seconds: Math.max(1, Math.round((Date.now() - this.since) / 1000)) });
      this.coming = undefined;
    }
  }

  private hear(m: any): void {
    if (m.type === 'stream_event') return this.hearPart(m);
    if (m.type === 'control_response') {
      const { request_id, response } = m.response ?? {};
      if (request_id === this.initialize && response) send({ id: this.id, choices: { models: response.models ?? [], commands: response.commands ?? [] } });
      return;
    }
    // This is asked for what is a question itself, and when auto mode has stopped something again and again.
    if (m.type === 'control_request' && m.request?.subtype === 'can_use_tool') {
      const { tool_name: name, input = {}, tool_use_id: id } = m.request;
      this.asked.set(id, { request: m.request_id, input });
      this.put({ id, kind: 'tool', name, input: shortInput(input), asks: true });
      return this.become('asking');
    }
    if (m.type === 'control_cancel_request') {
      const [id] = [...this.asked].find(([, { request }]) => request === m.request_id) ?? [];
      return id === undefined ? undefined : this.settle(id, undefined);
    }
    // What was said while Claude was at work stands where Claude has read it.
    const read = this.items.get(m.isReplay ? m.uuid : m.type === 'command_lifecycle' && m.state === 'started' ? m.command_uuid : '');
    if (read?.waits) {
      this.change({ drop: read.id });
      this.put({ ...read, waits: false, at: undefined });
    }
    if (m.isReplay && read) return;
    if (m.type === 'assistant' || m.type === 'user') for (const item of itemsIn(m as Message, m.parent_tool_use_id ? undefined : this.coming)) this.put(item);
    if (m.type === 'result') {
      this.isTurn = this.isStopped = false;
      if (m.subtype !== 'success' && m.terminal_reason !== 'aborted_streaming' && m.terminal_reason !== 'aborted_tools') this.note(m.errors?.join('\n') || 'It ended with an error', true);
      for (const item of this.items.values()) if (item.kind === 'tool' && !item.done) this.put({ id: item.id, done: true });
      if (![...this.items.values()].some((item) => item.waits)) this.become('idle');
    }
    if (m.type !== 'system') return;
    if (m.subtype === 'init') {
      this.isTurn = true;
      if (this.isStopped) this.request({ subtype: 'interrupt' });
      else if (!this.asked.size) this.become('working');
    }
    if (m.subtype === 'background_tasks_changed') {
      this.now.tasks = (m.tasks ?? []).filter((task: { ambient?: boolean }) => !task.ambient).map((task: { description: string }) => String(task.description));
      this.tell({ ...this.now });
    }
    if (m.subtype === 'status' && this.now.state === 'working') this.become('working', m.status === 'compacting' ? 'Summarizing the conversation' : '');
    if (m.subtype === 'api_retry') this.become('working', 'Claude is busy, trying again');
    if (m.subtype === 'compact_boundary') this.note(SUMMARIZED);
    if (m.subtype === 'local_command_output') this.note(m.content);
    // What was waited for has no file of its own.
    if (m.subtype === 'task_notification' && m.output_file && !m.skip_transcript) this.put(endOf(m.uuid, m.tool_use_id, m.summary, m.summary_is_report && m.summary));
  }
}

const chats = new Map<string, Chat>();

function hear({ id = '', begin, out, err, over, order, ask, saved: text, upTo }: ToReader): void {
  if (ask !== undefined) return void send({ answer: ask, items: [...saved(text ?? '', upTo).values()] });
  if (begin) chats.set(id, new Chat(id, begin));
  const chat = chats.get(id);
  if (!chat) return;
  // What goes wrong with one chat does not end the others.
  try {
    if (order) chat.obey(order);
    if (out) chat.out(out);
    if (err) chat.err(err);
  } catch (e: any) {
    send({ id, tell: { item: { id: crypto.randomUUID(), kind: 'note', bad: true, text: `What Claude Code said was not understood: ${e?.message}` } } });
  }
  if (over !== undefined) {
    chat.over(over);
    chats.delete(id);
  }
}

const input = new Lines();
for await (const text of process.stdin.setEncoding('utf8')) for (const line of input.add(text)) hear(JSON.parse(line));
