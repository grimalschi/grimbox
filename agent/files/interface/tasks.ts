// What the agent does later, or again and again. Each task is a file in `tasks/`, whose CLAUDE.md
// says what is in one. The interface asks here what is due; the hub is told the times and wakes the
// agent. `bun tasks.ts` prints how the files are understood.
import fs from 'node:fs';
import path from 'node:path';
import { Cron } from 'croner';
import cronstrue from 'cronstrue';

export type Task = {
  file: string;
  name: string;
  text: string;
  // In words.
  when: string;
  // In milliseconds, unless it is paused or was not understood.
  next?: number;
  isOnce: boolean;
  isPaused: boolean;
  problem?: string;
  // The chat to answer in, if it is not to be a new one.
  chat?: string;
  // When it was done last, and the chats in which it was done, the last one first.
  last?: number;
  runs: string[];
};

const ROOT = path.dirname(import.meta.dir);
const FOLDER = path.join(ROOT, 'tasks');
const { HOME, INTERFACE_PORT, TRIAL } = process.env;
// An interface that is only tried, and this file when it is run by itself, do nothing and note nothing.
const isTrial = import.meta.main || !!TRIAL || !!INTERFACE_PORT;

// What is remembered: the time zone of the page used last, and of each task when it was done. `from`
// is the time after which it is due next.
type Past = { when: string; from: number; last?: number; runs: string[] };
const MEMORY = `${HOME}/.config/tasks.json`;
const memory: { zone?: string; tasks: Record<string, Past> } = fs.existsSync(MEMORY) ? JSON.parse(fs.readFileSync(MEMORY, 'utf8')) : { tasks: {} };
let saved = JSON.stringify(memory);
function remember(): void {
  const text = JSON.stringify(memory);
  if (isTrial || text === saved) return;
  fs.mkdirSync(path.dirname(MEMORY), { recursive: true });
  fs.writeFileSync(`${MEMORY}.new`, text);
  fs.renameSync(`${MEMORY}.new`, MEMORY);
  saved = text;
}

// For what is started for people: their clock.
export const clock = () => (memory.zone ? { TZ: memory.zone } : {});

export function useZone(zone: string): void {
  try { new Intl.DateTimeFormat('en', { timeZone: zone }); } catch { return; }
  memory.zone = zone;
  remember();
}

const HEADER = /^---\r?\n([^]*?)\r?\n---\r?\n?/;

function read(file: string): Task {
  const content = fs.readFileSync(path.join(FOLDER, file), 'utf8');
  const header = Object.fromEntries((HEADER.exec(content)?.[1] ?? '').split(/\r?\n/).map((line) => /^(\w+):\s*(.*?)\s*$/.exec(line)).filter((m) => m !== null)
    .map(([, key, value]) => [key, value.replace(/^(["'])(.*)\1$/, '$2')]));
  const { when = '', zone = memory.zone ?? 'UTC', chat, paused } = header;
  const isPaused = paused === 'true';
  const now = Date.now();
  // One that is new, was changed or is paused begins now: what lies before is not made up for.
  let past = memory.tasks[file];
  if (!past || past.when !== when || isPaused) past = memory.tasks[file] = { ...past, when, from: now, runs: past?.runs ?? [] };
  const task: Task = { file, name: header.name || path.basename(file, '.md'), text: content.replace(HEADER, '').trim(), when, isOnce: false, isPaused, chat, last: past.last, runs: past.runs };
  try {
    const time = /^(\d{4}-\d\d-\d\d)[ T](\d\d?:\d\d)(:\d\d)?$/.exec(when);
    if (!time && when.split(/\s+/).length !== 5) throw new Error('It is neither a time, such as 2026-12-25 09:00, nor a cron expression with five parts.');
    const cron = new Cron(time ? `${time[1]}T${time[2].padStart(5, '0')}${time[3] ?? ':00'}` : when, { timezone: zone, paused: true });
    if (!task.text) throw new Error('It does not say what is to be done.');
    task.isOnce = !!time;
    task.when = time ? 'Once' : cronstrue.toString(when, { use24HourTimeFormat: true });
    if (zone !== memory.zone && header.zone) task.when += `, ${zone}`;
    // One whose time has passed before it was read is late, but not forgotten.
    const next = time ? cron.nextRun(new Date(0)) : cron.nextRun(new Date(past.from));
    if (next && !isPaused) task.next = next.getTime();
  } catch (e) {
    task.problem = when ? (e as Error).message : 'It does not say when.';
    task.when = `Not understood: ${when || 'no time'}`;
  }
  return task;
}

// All tasks, the next one first.
export function tasks(): Task[] {
  const files = fs.existsSync(FOLDER) ? fs.readdirSync(FOLDER).filter((name) => name.endsWith('.md') && name !== 'CLAUDE.md') : [];
  for (const file of Object.keys(memory.tasks)) if (!files.includes(file)) delete memory.tasks[file];
  const all = files.map(read).sort((a, b) => (a.next ?? Infinity) - (b.next ?? Infinity) || a.name.localeCompare(b.name));
  remember();
  return all;
}

// What the hub is told (`schedule` in the answer to /ping).
export const schedule = () => tasks().map(({ name, when, next }) => ({ name, when, next: next && new Date(next).toISOString() }));

// Commits what happened to a task by itself, if the file was committed before.
function commit(file: string, message: string): void {
  const git = (...args: string[]) => Bun.spawnSync(['git', ...args, '--', path.join('tasks', file)], { cwd: ROOT, stdio: ['ignore', 'ignore', 'ignore'] }).success;
  if (git('ls-files', '--error-unmatch')) git('commit', '--quiet', '--message', message);
}

export function change(file: string, what: 'pause' | 'resume' | 'remove', reason = what[0].toUpperCase() + what.slice(1)): void {
  const task = tasks().find((task) => task.file === file);
  if (!task) throw new Error('There is no such task any more.');
  const name = path.join(FOLDER, file);
  if (what === 'remove') fs.rmSync(name);
  else {
    fs.writeFileSync(name, fs.readFileSync(name, 'utf8').replace(HEADER, (_, header: string) =>
      `---\n${[...header.split(/\r?\n/).filter((line) => !/^paused:/.test(line)), ...(what === 'pause' ? ['paused: true'] : [])].join('\n')}\n---\n`));
  }
  commit(file, `${reason} the task “${task.name}”`);
}

// Notes that a task is being done in a chat. It is noted first, so that nothing is done twice.
export function begun(task: Task, chat: string): void {
  const past = memory.tasks[task.file];
  Object.assign(past, { from: Date.now(), last: Date.now(), runs: [chat, ...past.runs.filter((run) => run !== chat)] });
  remember();
  if (task.isOnce) change(task.file, 'remove', 'Done:');
}

// What is said to Claude when it is time.
export const NOTHING = 'Nothing to report.';
export function saying({ name, file, when, text, next, isOnce }: Task): string {
  const late = next && Date.now() - next > 10 * 60_000 ? ` It was due at ${new Date(next).toISOString()}.` : '';
  return `Scheduled task “${name}” (${isOnce ? 'once' : `tasks/${file}, ${when}`}).${late} Nobody may be looking, so do it to its end and tell the result in your last answer. If there is nothing that people should be alerted to, that answer is only: ${NOTHING}\n\n${text}`;
}

// Calls `run` for each task when it is due, which returns the chat in which it is done, or nothing
// while the last run still goes on.
export function watch(run: (task: Task) => string | undefined, failed: (e: unknown) => void): void {
  if (isTrial) return;
  const look = () => {
    try {
      for (const task of tasks()) {
        if (!task.next || task.next > Date.now()) continue;
        const chat = run(task);
        if (chat) begun(task, chat);
      }
    } catch (e) {
      failed(e);
    }
  };
  look();
  setInterval(look, 10_000);
}

if (import.meta.main) {
  const shown = (at: number) => new Date(at).toLocaleString('en', { timeZone: memory.zone ?? 'UTC', weekday: 'short', year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZoneName: 'short' });
  const all = tasks();
  if (!all.length) console.log('There are no tasks.');
  for (const task of all) console.log(`${task.file}: ${task.name}. ${task.problem ? `NOT UNDERSTOOD: ${task.problem}` : `${task.when}, ${task.isPaused ? 'paused' : `next ${shown(task.next!)}`}`}`);
  if (!memory.zone) console.log('No page has told the time zone of its browser yet, so times are meant in UTC.');
}
