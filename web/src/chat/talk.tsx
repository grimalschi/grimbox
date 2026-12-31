// The conversation: what people and Claude said, and what Claude did in between.
import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ArrowDown, BookOpen, Bot, Brain, CircleAlert, File, FileText, Globe, ListChecks, Pencil, Search, Split, Terminal, Wrench, type LucideIcon } from 'lucide-react';
import type { Item, Items } from '../../../src/chat-item.ts';
import { CopyButton } from '@/components/fields.tsx';
import { Json } from '@/components/json.tsx';
import { Button } from '@/components/ui/button.tsx';
import type { Chat } from './live.ts';
import { Text, useHere } from './text.tsx';

const isPicture = (file: string) => /\.(png|jpe?g|gif|webp|avif|svg)$/i.test(file);
const nameOf = (file: string) => file.split('/').at(-1)!;

// ---------- what Claude did ----------

const near = (file = '') => String(file).replace(/^\/workspace(\/|$)/, '').replace(/^\/home\/agent\//, '~/');
const host = (address = '') => { try { return new URL(address).host; } catch { return address; } };
const quoted = (text = '') => `“${text}”`;
// What is in what a tool was given, without the names of its parts.
const values = (value: unknown): string[] => (value && typeof value === 'object' ? Object.values(value).flatMap(values) : value === undefined || value === '' ? [] : [String(value)]);
const plain = (name: string) => name.replaceAll('_', ' ');
// How many lines a text has; of one that is still being written a part was left out.
const linesOf = (text = '') => {
  const n = text.split('\n').length + Number(/\n… (-?\d+) lines …\n/.exec(text)?.[1] ?? 0) - (/\n… -?\d+ lines …\n/.test(text) ? 1 : 0);
  return n > 1 ? `, ${n} lines` : '';
};

// Each tool: its icon, one use of it in the list of the steps, what is seen of it while it goes on,
// and how its uses are counted then and afterwards.
type Tool = [icon: LucideIcon, one: (input: Record<string, any>) => string, now: (input: Record<string, any>) => string, doing: string, done: string];
const TOOLS: Record<string, Tool> = {
  Bash: [Terminal, (i) => i.description ?? i.command, (i) => `$ ${i.command ?? ''}`, 'running $ command', 'ran $ command'],
  Read: [FileText, (i) => `Read ${near(i.file_path)}`, (i) => near(i.file_path), 'reading $ file', 'read $ file'],
  Write: [Pencil, (i) => `Wrote ${near(i.file_path)}`, (i) => near(i.file_path) + linesOf(i.content), 'writing $ file', 'wrote $ file'],
  Edit: [Pencil, (i) => `Changed ${near(i.file_path)}`, (i) => near(i.file_path) + linesOf(i.new_string), 'changing $ file', 'changed $ file'],
  NotebookEdit: [Pencil, (i) => `Changed ${near(i.notebook_path)}`, (i) => near(i.notebook_path), 'changing $ file', 'changed $ file'],
  Glob: [Search, (i) => `Looked for files: ${i.pattern}`, (i) => quoted(i.pattern), 'searching $ time', 'searched $ time'],
  Grep: [Search, (i) => `Searched for ${i.pattern}`, (i) => quoted(i.pattern), 'searching $ time', 'searched $ time'],
  WebFetch: [Globe, (i) => `Opened ${host(i.url)}`, (i) => i.url ?? '', 'opening $ page', 'opened $ page'],
  WebSearch: [Globe, (i) => `Searched the web for ${i.query}`, (i) => quoted(i.query), 'searching the web $ time', 'searched the web $ time'],
  Agent: [Bot, (i) => i.description, (i) => i.description ?? '', 'using $ helper', 'used $ helper'],
  Task: [Bot, (i) => i.description, (i) => i.description ?? '', 'using $ helper', 'used $ helper'],
  Skill: [BookOpen, (i) => `Used the skill ${i.skill}`, (i) => i.skill ?? '', 'using $ skill', 'used $ skill'],
  ToolSearch: [Search, () => 'Looked for a tool', () => '', '', ''],
  TodoWrite: [ListChecks, () => 'Planned the steps', (i) => i.todos?.find((todo: any) => todo.status === 'in_progress')?.content ?? '', 'planning', 'planned'],
};
function toolOf(name = ''): Tool {
  const [, server, tool] = /^mcp__(.+?)__(.+)$/.exec(name) ?? [];
  if (!server) return TOOLS[name] ?? [Wrench, () => plain(name), (i) => values(i).join(' · '), 'using $ tool', 'used $ tool'];
  return [Wrench, () => `${plain(tool)} (${server})`, (i) => [plain(tool), ...values(i)].join(' · '), `calling ${server} $ time`, `called ${server} $ time`];
}
const labelOf = ({ kind, name, input = {}, seconds }: Item) => (kind === 'thinking' ? `Thought${lasted(seconds)}` : String(toolOf(name)[1](input) ?? name).split('\n')[0]);
const iconOf = ({ kind, name }: Item): LucideIcon => (kind === 'thinking' ? Brain : toolOf(name)[0]);

export const span = (seconds: number) => (seconds < 60 ? `${seconds} s` : `${Math.floor(seconds / 60)} min ${seconds % 60} s`);
const lasted = (seconds = 0) => (seconds ? ` for ${span(seconds)}` : '');

// What several steps are, or were, in a few words, in the order in which they began: “Thinking for
// 2 s, running 3 commands”. A single command says itself what it does.
function summary(steps: Item[], isNow: boolean): string {
  const counts = new Map<string, number>();
  const tools = steps.filter((step) => step.kind === 'tool' && step.name !== 'ToolSearch');
  if (tools.length === 1 && tools[0].name === 'Bash' && tools[0].input?.description) return labelOf(tools[0]);
  for (const step of steps) {
    if (step.name === 'ToolSearch') continue;
    const words = step.kind === 'thinking' ? '' : toolOf(step.name)[isNow ? 3 : 4];
    counts.set(words, (counts.get(words) ?? 0) + (step.kind === 'thinking' ? step.seconds ?? 0 : 1));
  }
  const text = [...counts].map(([words, n]) => (!words ? `${isNow ? 'thinking' : 'thought'}${lasted(n)}`
    : words.endsWith('$ time') ? words.replace('$ time', n === 1 ? '' : `${n} times`).trim() : words.replace('$', String(n)) + (n > 1 && words.includes('$') ? 's' : ''))).join(', ');
  return text ? text[0].toUpperCase() + text.slice(1) : isNow ? 'Looking for a tool' : 'Looked for a tool';
}

const lines = (sign: string, text = '') => text.split('\n').map((line, i) => <span key={sign + i} className={sign === '+' ? 'plus' : 'minus'}>{`${sign} ${line}\n`}</span>);

// What is seen of a step when it is opened.
function Details({ step, items }: { step: Item; items: Items }) {
  const { kind, name, input = {}, result, pictures, bad } = step;
  if (kind === 'thinking') return <Text text={step.text ?? ''} />;
  const isHelper = name === 'Agent' || name === 'Task';
  const inner = [...items.values()].filter((item) => item.parent === step.id);
  return (
    <>
      {name === 'Bash' ? <pre>{input.command}</pre>
        : name === 'Edit' ? <pre>{lines('−', input.old_string)}{lines('+', input.new_string)}</pre>
        : name === 'Write' ? <pre>{input.content}</pre>
        : name === 'TodoWrite' ? <pre>{input.todos?.map((todo: any) => `${{ completed: '✓', in_progress: '→' }[todo.status as string] ?? '·'} ${todo.content}`).join('\n')}</pre>
        : isHelper ? <Text text={input.prompt ?? ''} />
        : name !== 'Read' && Object.keys(input).length > 0 && <pre>{Object.entries(input).map(([key, value]) => `${key}: ${typeof value === 'string' ? value : JSON.stringify(value, null, 2)}`).join('\n')}</pre>}
      {inner.map((item) => (item.kind === 'text' ? <Text key={item.id} text={item.text!} files={item.files} /> : <Step key={item.id} step={item} items={items} />))}
      {pictures?.map((picture, i) => <img key={i} src={picture} alt="" />)}
      {result && (bad || !['Edit', 'Write', 'TodoWrite'].includes(name!)) && (isHelper && !bad ? <Text text={result} /> : <pre className={bad ? 'bad' : undefined}>{result}</pre>)}
    </>
  );
}

function Step({ step, items }: { step: Item; items: Items }) {
  const [isOpen, setOpen] = useState(false);
  const Icon = iconOf(step);
  return (
    <details className={`step${step.bad ? ' failed' : ''}`} onToggle={(e) => { if (e.target === e.currentTarget) setOpen(e.currentTarget.open); }}>
      <summary><Icon /><span className={step.kind === 'tool' && !step.done && !step.asks ? 'live' : undefined}>{labelOf(step)}</span></summary>
      {isOpen && <div className="inside"><Details step={step} items={items} /></div>}
    </details>
  );
}

// What is seen of the step that goes on: the end of a thought, or what a tool is doing.
function hint(step: Item, items: Items): string {
  if (step.kind === 'thinking') return step.text ?? '';
  // A helper is seen by what it does itself.
  const inner = [...items.values()].findLast((item) => item.parent === step.id && item.kind === 'tool');
  return inner ? `${labelOf(step)} · ${hint(inner, items)}` : toolOf(step.name)[2](step.input ?? {});
}

// Several steps in a row are one line, which tells what goes on or what was done. While they go on
// it counts them, and under it stands what is being done at the moment.
function Steps({ steps, items, isLast }: { steps: Item[]; items: Items; isLast: boolean }) {
  const now = steps.findLast((step) => step.kind === 'tool' && !step.done) ?? steps.at(-1)!;
  // The seconds are counted from when it was first seen.
  const since = useRef({ id: '', at: 0 });
  if (since.current.id !== now.id) since.current = { id: now.id, at: Date.now() };
  if (steps.length === 1 && !isLast) return <Step step={steps[0]} items={items} />;
  const seconds = Math.round((Date.now() - since.current.at) / 1000);
  const seen = isLast && hint(now, items).trim();
  const Icon = isLast ? iconOf(now) : steps.some((s) => s.bad) ? CircleAlert : iconOf(steps.find((s) => s.kind === 'tool' && s.name !== 'ToolSearch') ?? steps[0]);
  return (
    <div>
      <details className="steps">
        <summary>
          <Icon />
          <span className={isLast ? 'live' : undefined}>{summary(steps, isLast)}{isLast && seconds > 1 && ` · ${span(seconds)}`}</span>
        </summary>
        <div className="inside">{steps.map((step) => <Step key={step.id} step={step} items={items} />)}</div>
      </details>
      {seen && <div className={`now${now.kind === 'thinking' ? ' thought' : ''}`} aria-live="off"><p>{seen}</p></div>}
    </div>
  );
}

// ---------- what Claude asks ----------

function Question({ item }: { item: Item }) {
  const { id, name = '', input = {}, asks, stopped, answers, bad } = item;
  const { chats } = useHere();
  const questions: any[] = name === 'AskUserQuestion' && Array.isArray(input.questions) ? input.questions : [];
  const [chosen, setChosen] = useState<Record<string, string[]>>({});
  const [own, setOwn] = useState<Record<string, string>>({});
  // What was sent may be lost with the connection, so after a while it can be sent again.
  const [isSent, setSent] = useState(false);
  const send = (given: Parameters<typeof chats.answer>[1]) => { setSent(true); setTimeout(() => setSent(false), 8000); chats.answer(id, given); };
  const given = (q: any) => [...chosen[q.question] ?? [], own[q.question]?.trim()].filter(Boolean).join(', ');

  if (!asks && questions.length) return <dl className="card">{questions.map((q) => <div key={q.question}><dt>{q.question}</dt><dd>{answers?.[q.question] ?? 'Nothing chosen'}</dd></div>)}</dl>;
  if (!asks && !stopped) return <div className="card"><Text text={input.plan ?? ''} /><p className="dim">{bad ? 'Declined' : 'Accepted'}</p></div>;
  if (questions.length) {
    return (
      <form className="card asks" onSubmit={(e) => { e.preventDefault(); send({ answers: Object.fromEntries(questions.map((q) => [q.question, given(q)])) }); }}>
        {questions.map((q) => (
          <fieldset key={q.question}>
            <legend>{q.question}</legend>
            {q.options.map(({ label, description }: any) => (
              <label key={label}>
                <input type={q.multiSelect ? 'checkbox' : 'radio'} name={q.question} checked={chosen[q.question]?.includes(label) ?? false} onChange={(e) => {
                  const others = q.multiSelect ? (chosen[q.question] ?? []).filter((other) => other !== label) : [];
                  setChosen({ ...chosen, [q.question]: e.target.checked ? [...others, label] : others });
                  if (!q.multiSelect) setOwn({ ...own, [q.question]: '' });
                }} />
                <span>{label}<small>{description}</small></span>
              </label>
            ))}
            <input type="text" placeholder="An answer of your own" aria-label={`An answer of your own: ${q.question}`} value={own[q.question] ?? ''} onChange={(e) => {
              setOwn({ ...own, [q.question]: e.target.value });
              if (!q.multiSelect) setChosen({ ...chosen, [q.question]: [] });
            }} />
          </fieldset>
        ))}
        <div className="flex gap-2"><Button type="submit" size="sm" disabled={isSent || !questions.every(given)}>Answer</Button><Button type="button" size="sm" variant="outline" disabled={isSent} onClick={() => send({ no: 'The user skipped the question.' })}>Skip</Button></div>
      </form>
    );
  }
  // Without what auto mode has stopped Claude has gone on, but a person can still allow it.
  return (
    <div className={`card${asks ? ' asks' : ''}`}>
      {stopped && <p className="dim">{stopped}</p>}
      {name === 'ExitPlanMode' ? <Text text={input.plan ?? ''} /> : <><b>{input.description ?? name}</b><Json value={input} /></>}
      <div className="flex gap-2"><Button type="button" size="sm" variant={asks ? 'default' : 'outline'} disabled={isSent} onClick={() => send({})}>{name === 'ExitPlanMode' ? 'Do it' : 'Allow'}</Button>{asks && <Button type="button" size="sm" variant="outline" disabled={isSent} onClick={() => send({ no: '' })}>Decline</Button>}</div>
    </div>
  );
}

// ---------- the conversation ----------

function Attachments({ files }: { files: string[] }) {
  const { chats, openFile } = useHere();
  return <div className="files">{files.map((file) => (isPicture(file)
    ? <button key={file} type="button" title={nameOf(file)} onClick={() => openFile(file)}><img src={chats.addressOf(file)} alt={nameOf(file)} /></button>
    : <button key={file} type="button" className="chip" onClick={() => openFile(file)}><File />{nameOf(file)}</button>))}</div>;
}

const Act = ({ icon: Icon, label, onClick }: { icon: LucideIcon; label: string; onClick: () => void }) => (
  <Button type="button" variant="ghost" size="icon-xs" className="text-muted-foreground" title={label} aria-label={label} onClick={onClick}><Icon /></Button>
);

const Said = memo(function Said({ item, before, chat }: { item: Item; before?: string; chat: string }) {
  const { text = '', files = [], waits } = item;
  const { chats } = useHere();
  const again = () => {
    const written = { text, files: files.map((file) => ({ name: nameOf(file), file })) };
    if (before) chats.fork(chat, before, written); else chats.blank(written);
  };
  return (
    <div className={`said${waits ? ' waits' : ''}`}>
      {files.length > 0 && <Attachments files={files} />}
      {text && <p>{text}</p>}
      {waits ? <small>Claude reads it as soon as it can</small> : <div className="acts">{item.at && <Act icon={Pencil} label="Say it differently, in a fork" onClick={again} />}<CopyButton text={text} /></div>}
    </div>
  );
});

const isStep = ({ kind, name, asks, stopped }: Item) => kind === 'thinking' || (kind === 'tool' && !asks && !stopped && name !== 'AskUserQuestion' && name !== 'ExitPlanMode');

export function Talk({ chat }: { chat: Chat }) {
  const { id, items, state } = chat;
  const { chats } = useHere();
  const all = useMemo(() => [...items.values()].filter((item) => !item.parent || item.stopped), [items]);
  // Steps in a row are taken together.
  const parts: (Item | Item[])[] = [];
  for (const item of all) {
    const last = parts.at(-1);
    if (!isStep(item)) parts.push(item); else if (Array.isArray(last)) last.push(item); else parts.push([item]);
  }
  // Once a second, for the seconds that are shown.
  const [, tick] = useState(0);
  useEffect(() => {
    if (state !== 'working') return;
    const timer = setInterval(() => tick((n) => n + 1), 1000);
    return () => clearInterval(timer);
  }, [state]);
  const box = useRef<HTMLElement>(null);
  // The end stays in view as long as it is.
  const isPinned = useRef(true);
  const [isAway, setAway] = useState(false);
  const follow = () => { if (isPinned.current) box.current!.scrollTop = box.current!.scrollHeight; };
  const said = all.findLast((item) => item.kind === 'user')?.id;
  useLayoutEffect(() => { isPinned.current = true; follow(); }, [id, said]);
  useEffect(() => {
    const observer = new ResizeObserver(follow);
    for (const element of [box.current!, box.current!.firstElementChild!]) observer.observe(element);
    return () => observer.disconnect();
  }, []);

  return (
    <section ref={box} className="log" role="log" aria-label="Conversation" onScroll={({ currentTarget: { scrollTop, scrollHeight, clientHeight } }) => {
      isPinned.current = scrollHeight - scrollTop - clientHeight < 60;
      setAway(!isPinned.current);
    }}>
      <div className="talk">
        {parts.map((part, i) => {
          const isLast = i === parts.length - 1 && state === 'working';
          if (Array.isArray(part)) return <Steps key={part[0].id} steps={part} items={items} isLast={isLast} />;
          const { kind, text = '', bad } = part;
          if (kind === 'user') return <Said key={part.id} item={part} chat={id} before={all.slice(0, all.indexOf(part)).findLast((item) => item.at)?.at} />;
          if (kind === 'note') return <p key={part.id} className={`note${bad ? ' bad' : text.length > 200 || text.includes('\n') ? ' long' : ''}`}>{text}</p>;
          if (kind === 'tool') return <Question key={part.id} item={part} />;
          // The last words of an answer, which is what one wants to take along.
          const next = parts[i + 1];
          const isEnd = next ? !Array.isArray(next) && next.kind === 'user' : state === 'idle';
          return (
            <div key={part.id} className="answer">
              <Text text={text} files={part.files} />
              {isEnd && <div className="acts"><CopyButton text={text} />{part.at && <Act icon={Split} label="Fork the chat here" onClick={() => chats.fork(id, part.at)} />}</div>}
            </div>
          );
        })}
        {chat.isComing && !all.length && <Coming />}
        <Work chat={chat} />
      </div>
      {isAway && <button type="button" className="to-end" title="To the end" aria-label="To the end" onClick={() => { isPinned.current = true; follow(); }}><ArrowDown /></button>}
    </section>
  );
}

// What stands in for something that is on its way. What comes at once does not flicker.
export const Coming = () => <div role="status" aria-label="Loading" className="coming"><i /><i /><i /><i /></div>;

// That it works, and for how long already.
function Work({ chat: { state, since, doing, tasks } }: { chat: Chat }) {
  if (state === 'idle') return tasks.length > 0 ? <p className="work"><i className="working" />In the background: {tasks.join(', ')}</p> : null;
  const seconds = Math.max(0, Math.round((Date.now() - since) / 1000));
  return <p className="work" role="status"><i className={state} />{state === 'asking' ? 'Waits for your answer' : `${doing || 'Working'} · ${span(seconds)}`}</p>;
}
