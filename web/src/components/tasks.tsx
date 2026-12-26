// What boxes do at a certain time, again and again, or when an email has come. What that is each box says itself, so a
// task is changed by telling Claude.
import { NavLink } from 'react-router';
import { Pause, Play, RefreshCw } from 'lucide-react';
import { run } from '@/lib/api.ts';
import { moment } from '@/lib/format.ts';
import { addressOf } from '@/chat/live.ts';
import { Button } from '@/components/ui/button.tsx';

export type Task = {
  name: string; title: string; text: string; isProgram: boolean; when: string; next: number | null; isOnce: boolean; isPaused: boolean; problem: string | null;
  last: number | null; runs: string[]; printed: string; error: string | null; isGoing: boolean;
};

const whenOf = ({ when, next, isPaused, isOnce }: Task) => [isOnce && next ? `Once, ${moment(next)}` : when, isPaused ? 'paused' : !isOnce && next && `next ${moment(next)}`].filter(Boolean).join(' · ');

export function TaskActions({ box, task: { name, isPaused, isGoing, isOnce, next, problem } }: { box: number; task: Task }) {
  return (
    <span className="flex shrink-0 items-center">
      <Button type="button" size="icon-sm" variant="ghost" className="text-muted-foreground" title="Do it now" aria-label={`Do ${name} now`} disabled={isGoing} onClick={() => run('task_do', { box_id: box, name }, 'It is being done')}><Play /></Button>
      {!problem && (!isOnce || next) && <Button type="button" size="icon-sm" variant={isPaused ? 'outline' : 'ghost'} className="text-muted-foreground" title={isPaused ? 'Let it go on' : 'Pause it'} aria-label={`${isPaused ? 'Resume' : 'Pause'} ${name}`} onClick={() => run('task_pause', { box_id: box, name, paused: !isPaused })}>{isPaused ? <RefreshCw /> : <Pause />}</Button>}
    </span>
  );
}

const BLOCK = 'mt-1.5 max-h-72 overflow-auto rounded-lg bg-muted p-3 text-xs leading-relaxed whitespace-pre-wrap wrap-anywhere';

// The chats in which it was done are found here, because they leave the list of chats once they were seen.
export function TaskRow({ box, task }: { box: number; task: Task }) {
  const { name, title, text, isProgram, problem, last, runs, printed, error, isGoing } = task;
  return (
    <li className="flex items-start gap-2 py-3 pl-1" data-task={name}>
      <div className="min-w-0 flex-1">
        <span className="font-medium">{title}</span>
        <p className="mt-0.5 text-[13px] text-muted-foreground">{whenOf(task)}{isGoing ? ' · being done now' : last && ` · done ${moment(last)}`}</p>
        {(problem || error) && <p className="mt-0.5 text-[13px] whitespace-pre-wrap text-destructive">{problem ? `It is not done: ${problem}.` : `It failed: ${error}`}</p>}
        <details className="mt-1 text-[13px]">
          <summary className="w-fit cursor-pointer text-muted-foreground select-none hover:text-foreground">What it does{runs.length > 0 && ' and has done'}</summary>
          <pre className={isProgram ? `${BLOCK} font-mono` : `${BLOCK} font-sans text-[13px]`}>{text}</pre>
          {printed && <pre className={BLOCK}>{printed}</pre>}
          {runs.length > 0 && <div className="mt-2 flex flex-wrap gap-1.5">{runs.slice(0, 20).map((chat, i) => <NavLink key={chat} to={addressOf(box, chat)} className="rounded-md bg-muted px-2 py-0.5 text-[12.5px] hover:bg-accent">{i ? `Chat ${runs.length - i}` : 'The last chat'}</NavLink>)}</div>}
        </details>
      </div>
      <TaskActions box={box} task={task} />
    </li>
  );
}
