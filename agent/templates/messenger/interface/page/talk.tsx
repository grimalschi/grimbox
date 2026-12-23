// The conversation: what people and Claude said, and what Claude did in between.
import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { Item, Items } from '../item';
import { Icon, type IconName } from './icons';
import { Copy, IconButton, Text } from './parts';
import { addressOf, answer, blank, type Chat, enterCode, fork, signIn, stopSignIn, useKnown } from './state';

type OnFile = (name: string) => void;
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
type Tool = [icon: IconName, one: (input: Record<string, any>) => string, now: (input: Record<string, any>) => string, doing: string, done: string];
const TOOLS: Record<string, Tool> = {
  Bash: ['terminal', (i) => i.description ?? i.command, (i) => `$ ${i.command ?? ''}`, 'running $ command', 'ran $ command'],
  Read: ['file', (i) => `Read ${near(i.file_path)}`, (i) => near(i.file_path), 'reading $ file', 'read $ file'],
  Write: ['pencil', (i) => `Wrote ${near(i.file_path)}`, (i) => near(i.file_path) + linesOf(i.content), 'writing $ file', 'wrote $ file'],
  Edit: ['pencil', (i) => `Changed ${near(i.file_path)}`, (i) => near(i.file_path) + linesOf(i.new_string), 'changing $ file', 'changed $ file'],
  NotebookEdit: ['pencil', (i) => `Changed ${near(i.notebook_path)}`, (i) => near(i.notebook_path), 'changing $ file', 'changed $ file'],
  Glob: ['search', (i) => `Looked for files: ${i.pattern}`, (i) => quoted(i.pattern), 'searching $ time', 'searched $ time'],
  Grep: ['search', (i) => `Searched for ${i.pattern}`, (i) => quoted(i.pattern), 'searching $ time', 'searched $ time'],
  WebFetch: ['web', (i) => `Opened ${host(i.url)}`, (i) => i.url ?? '', 'opening $ page', 'opened $ page'],
  WebSearch: ['web', (i) => `Searched the web for ${i.query}`, (i) => quoted(i.query), 'searching the web $ time', 'searched the web $ time'],
  Agent: ['helper', (i) => i.description, (i) => i.description ?? '', 'using $ helper', 'used $ helper'],
  Task: ['helper', (i) => i.description, (i) => i.description ?? '', 'using $ helper', 'used $ helper'],
  Skill: ['skill', (i) => `Used the skill ${i.skill}`, (i) => i.skill ?? '', 'using $ skill', 'used $ skill'],
  ToolSearch: ['search', () => 'Looked for a tool', () => '', '', ''],
  TodoWrite: ['plan', () => 'Planned the steps', (i) => i.todos?.find((todo: any) => todo.status === 'in_progress')?.content ?? '', 'planning', 'planned'],
};
function toolOf(name = ''): Tool {
  const [, server, tool] = /^mcp__(.+?)__(.+)$/.exec(name) ?? [];
  if (!server) return TOOLS[name] ?? ['tool', () => plain(name), (i) => values(i).join(' · '), 'using $ tool', 'used $ tool'];
  return ['tool', () => `${plain(tool)} (${server})`, (i) => [plain(tool), ...values(i)].join(' · '), `calling ${server} $ time`, `called ${server} $ time`];
}
const labelOf = ({ kind, name, input = {}, seconds }: Item) => (kind === 'thinking' ? `Thought${lasted(seconds)}` : String(toolOf(name)[1](input) ?? name).split('\n')[0]);
const iconOf = ({ kind, name }: Item): IconName => (kind === 'thinking' ? 'thought' : toolOf(name)[0]);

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
function Details({ step, items, onFile }: { step: Item; items: Items; onFile: OnFile }) {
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
      {inner.map((item) => (item.kind === 'text' ? <Text key={item.id} text={item.text!} files={item.files} onFile={onFile} /> : <Step key={item.id} step={item} items={items} onFile={onFile} />))}
      {pictures?.map((picture, i) => <img key={i} src={picture} alt="" />)}
      {result && (bad || !['Edit', 'Write', 'TodoWrite'].includes(name!)) && (isHelper && !bad ? <Text text={result} /> : <pre className={bad ? 'bad' : undefined}>{result}</pre>)}
    </>
  );
}

function Step({ step, items, onFile }: { step: Item; items: Items; onFile: OnFile }) {
  const [isOpen, setOpen] = useState(false);
  return (
    <details className={`step${step.bad ? ' failed' : ''}`} onToggle={(e) => { if (e.target === e.currentTarget) setOpen(e.currentTarget.open); }}>
      <summary><Icon name={iconOf(step)} /><span className={step.kind === 'tool' && !step.done && !step.asks ? 'live' : undefined}>{labelOf(step)}</span></summary>
      {isOpen && <div className="inside"><Details step={step} items={items} onFile={onFile} /></div>}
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
function Steps({ steps, items, onFile, isLast }: { steps: Item[]; items: Items; onFile: OnFile; isLast: boolean }) {
  const now = steps.findLast((step) => step.kind === 'tool' && !step.done) ?? steps.at(-1)!;
  // The seconds are counted from when it was first seen.
  const since = useRef({ id: '', at: 0 });
  if (since.current.id !== now.id) since.current = { id: now.id, at: Date.now() };
  if (steps.length === 1 && !isLast) return <Step step={steps[0]} items={items} onFile={onFile} />;
  const seconds = Math.round((Date.now() - since.current.at) / 1000);
  const seen = isLast && hint(now, items).trim();
  return (
    <div>
      <details className="steps">
        <summary>
          <Icon name={isLast ? iconOf(now) : steps.some((s) => s.bad) ? 'alert' : iconOf(steps.find((s) => s.kind === 'tool' && s.name !== 'ToolSearch') ?? steps[0])} />
          <span className={isLast ? 'live' : undefined}>{summary(steps, isLast)}{isLast && seconds > 1 && ` · ${span(seconds)}`}</span>
        </summary>
        <div className="inside">{steps.map((step) => <Step key={step.id} step={step} items={items} onFile={onFile} />)}</div>
      </details>
      {seen && <div className={`now${now.kind === 'thinking' ? ' thought' : ''}`} aria-live="off"><p>{seen}</p></div>}
    </div>
  );
}

// ---------- what Claude asks ----------

function Question({ item }: { item: Item }) {
  const { id, name = '', input = {}, asks, answers, bad } = item;
  const questions: any[] = name === 'AskUserQuestion' && Array.isArray(input.questions) ? input.questions : [];
  const [chosen, setChosen] = useState<Record<string, string[]>>({});
  const [own, setOwn] = useState<Record<string, string>>({});
  // What was sent may be lost with the connection, so after a while it can be sent again.
  const [isSent, setSent] = useState(false);
  const send = (given: Parameters<typeof answer>[1]) => { setSent(true); setTimeout(() => setSent(false), 8000); answer(id, given); };
  const given = (q: any) => [...chosen[q.question] ?? [], own[q.question]?.trim()].filter(Boolean).join(', ');

  if (!asks && !questions.length) return <div className="card"><Text text={input.plan ?? ''} /><p className="dim">{bad ? 'Declined' : 'Accepted'}</p></div>;
  if (!asks) return <dl className="card">{questions.map((q) => <div key={q.question}><dt>{q.question}</dt><dd>{answers?.[q.question] ?? 'Nothing chosen'}</dd></div>)}</dl>;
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
        <div className="buttons"><button type="submit" className="main" disabled={isSent || !questions.every(given)}>Answer</button><button type="button" disabled={isSent} onClick={() => send({ no: 'The user skipped the question.' })}>Skip</button></div>
      </form>
    );
  }
  return (
    <div className="card asks">
      {name === 'ExitPlanMode' ? <Text text={input.plan ?? ''} /> : <><b>{labelOf(item)}</b><pre>{JSON.stringify(input, null, 2)}</pre></>}
      <div className="buttons"><button type="button" className="main" disabled={isSent} onClick={() => send({})}>{name === 'ExitPlanMode' ? 'Do it' : 'Allow'}</button><button type="button" disabled={isSent} onClick={() => send({ no: '' })}>Decline</button></div>
    </div>
  );
}

// `isMissing` says that Claude cannot answer without it. Otherwise somebody asked for it.
export function SignInCard({ isMissing = false }: { isMissing?: boolean }) {
  const step = useKnown((known) => known.signIn);
  const [code, setCode] = useState('');
  return (
    <div className="card asks">
      <b>{isMissing ? 'The agent is not signed in to Claude' : 'Sign in to Claude'}</b>
      {!step ? <p className="dim">Sign in here, and all agents of the hub are signed in.</p>
        : step.error ? <p className="bad">{step.error}</p>
        : !step.address ? <p className="dim">One moment…</p> : (
          <form onSubmit={(e) => { e.preventDefault(); enterCode(code); setCode(''); }}>
            <p><a href={step.address} target="_blank" rel="noreferrer">Open Claude</a>, agree there, and bring the code that it shows.</p>
            <input type="text" placeholder="The code" aria-label="The code" value={code} onChange={(e) => setCode(e.target.value)} disabled={step.isChecking} />
            <div className="buttons"><button type="submit" className="main" disabled={!code.trim() || step.isChecking}>{step.isChecking ? 'Signing in…' : 'Sign in'}</button><button type="button" onClick={stopSignIn}>Cancel</button></div>
          </form>
        )}
      {(!step || step.error) && <div className="buttons"><button type="button" className="main" onClick={signIn}>{step ? 'Try again' : 'Sign in'}</button></div>}
    </div>
  );
}

// ---------- the conversation ----------

export function Attachments({ files, onFile }: { files: string[]; onFile: OnFile }) {
  return <div className="files">{files.map((file) => (isPicture(file)
    ? <button key={file} type="button" title={nameOf(file)} onClick={() => onFile(file)}><img src={addressOf(file)} alt={nameOf(file)} /></button>
    : <button key={file} type="button" className="chip" onClick={() => onFile(file)}><Icon name="file" />{nameOf(file)}</button>))}</div>;
}

const Said = memo(function Said({ item, before, chat, onFile }: { item: Item; before?: string; chat: string; onFile: OnFile }) {
  const { text = '', files = [], waits } = item;
  const again = () => {
    const written = { text, files: files.map((file) => ({ name: nameOf(file), file })) };
    if (before) fork(chat, before, written); else blank(written);
  };
  return (
    <div className={`said${waits ? ' waits' : ''}`}>
      {files.length > 0 && <Attachments files={files} onFile={onFile} />}
      {text && <p>{text}</p>}
      {waits ? <small>Claude reads it as soon as it can</small> : <div className="acts">{item.at && <IconButton icon="pencil" label="Say it differently, in a fork" onClick={again} />}<Copy text={text} /></div>}
    </div>
  );
});

const isStep = ({ kind, name, asks }: Item) => kind === 'thinking' || (kind === 'tool' && !asks && name !== 'AskUserQuestion' && name !== 'ExitPlanMode');

export function Talk({ chat, onFile }: { chat: Chat; onFile: OnFile }) {
  const { id, items, state } = chat;
  const all = useMemo(() => [...items.values()].filter((item) => !item.parent), [items]);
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
    <section ref={box} role="log" aria-label="Conversation" onScroll={({ currentTarget: { scrollTop, scrollHeight, clientHeight } }) => {
      isPinned.current = scrollHeight - scrollTop - clientHeight < 60;
      setAway(!isPinned.current);
    }}>
      <div className="talk">
        {parts.map((part, i) => {
          const isLast = i === parts.length - 1 && state === 'working';
          if (Array.isArray(part)) return <Steps key={part[0].id} steps={part} items={items} onFile={onFile} isLast={isLast} />;
          const { kind, text = '', bad } = part;
          if (kind === 'user') return <Said key={part.id} item={part} chat={id} onFile={onFile} before={all.slice(0, all.indexOf(part)).findLast((item) => item.at)?.at} />;
          if (kind === 'note') return part.signIn ? <SignInCard key={part.id} isMissing /> : <p key={part.id} className={`note${bad ? ' bad' : text.length > 200 || text.includes('\n') ? ' long' : ''}`}>{text}</p>;
          if (kind === 'tool') return <Question key={part.id} item={part} />;
          // The last words of an answer, which is what one wants to take along.
          const next = parts[i + 1];
          const isEnd = next ? !Array.isArray(next) && next.kind === 'user' : state === 'idle';
          return (
            <div key={part.id} className="answer">
              <Text text={text} files={part.files} onFile={onFile} />
              {isEnd && <div className="acts"><Copy text={text} />{part.at && <IconButton icon="fork" label="Fork the chat here" onClick={() => fork(id, part.at)} />}</div>}
            </div>
          );
        })}
        <Work chat={chat} />
      </div>
      {isAway && <IconButton icon="down" label="To the end" onClick={() => { isPinned.current = true; follow(); }} />}
    </section>
  );
}

// That it works, and for how long already.
function Work({ chat: { state, since, doing, tasks } }: { chat: Chat }) {
  if (state === 'idle') return tasks.length > 0 ? <p className="work"><i className="working" />In the background: {tasks.join(', ')}</p> : null;
  const seconds = Math.max(0, Math.round((Date.now() - since) / 1000));
  return <p className="work" role="status"><i className={state} />{state === 'asking' ? 'Waits for your answer' : `${doing || 'Working'} · ${span(seconds)}`}</p>;
}
