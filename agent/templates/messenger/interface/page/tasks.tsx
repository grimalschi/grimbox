// What the agent does later, or again and again.
import { useRef } from 'react';
import { Icon } from './icons';
import { changeTask, openChat, type Planned, useKnown } from './state';

const clock = (at: number) => new Date(at).toLocaleTimeString('en', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
function dayOf(at: number): string {
  const days = Math.round((new Date(at).setHours(0, 0, 0, 0) - new Date().setHours(0, 0, 0, 0)) / 86_400_000);
  return ({ '-1': 'yesterday', 0: 'today', 1: 'tomorrow' } as Record<number, string>)[days] ?? new Date(at).toLocaleDateString('en', { weekday: 'short', day: 'numeric', month: 'short', ...(Math.abs(days) > 300 && { year: 'numeric' }) });
}
const moment = (at: number) => `${dayOf(at)} at ${clock(at)}`;

function TaskRow({ task, onFile }: { task: Planned; onFile: (name: string) => void }) {
  const { file, name, when, next, isOnce, isPaused, problem, last, runs } = task;
  const chats = useKnown((known) => known.chats);
  const question = useRef<HTMLDialogElement>(null);
  const done = runs.map((id) => chats?.find((chat) => chat.id === id)).filter((chat) => chat !== undefined);
  const isAtWork = !!done[0]?.state && done[0].state !== 'idle';
  return (
    <li className={isPaused ? 'paused' : undefined}>
      <div>
        <button type="button" className="name" title="Open the file of the task" onClick={() => onFile(`tasks/${file}`)}>{name}</button>
        <p>{[isOnce ? (next ? `Once, ${moment(next)}` : 'Once') : when, isPaused ? 'paused' : !isOnce && next && `next ${moment(next)}`].filter(Boolean).join(' · ')}</p>
        {problem && <p className="bad">{problem}</p>}
        {done.length > 0 && (
          <details>
            <summary><Icon name="right" /><span>{isAtWork ? 'Being done now' : `Last done ${moment(last ?? done[0].at)}`}</span></summary>
            <div className="inside">{done.slice(0, 20).map((chat) => <button key={chat.id} type="button" className="run" onClick={() => openChat(chat.id)}>{moment(chat.at)}{chat.unseen && <i className="unseen" title="There is a new answer" />}</button>)}</div>
          </details>
        )}
      </div>
      <div className="buttons">
        <button type="button" disabled={isAtWork || !!problem} onClick={() => changeTask(file, 'run')}>Run now</button>
        {!isOnce && !problem && <button type="button" onClick={() => changeTask(file, isPaused ? 'resume' : 'pause')}>{isPaused ? 'Resume' : 'Pause'}</button>}
        <button type="button" className="bad" onClick={() => question.current!.showModal()}>Remove</button>
      </div>
      <dialog ref={question} aria-label="Remove the task">
        <p>Remove “{name}”? The chats in which it was done stay.</p>
        <form method="dialog" className="buttons"><button>Cancel</button><button className="main bad" onClick={() => changeTask(file, 'remove')}>Remove</button></form>
      </dialog>
    </li>
  );
}

export function Tasks({ onFile }: { onFile: (name: string) => void }) {
  const tasks = useKnown((known) => known.tasks);
  if (!tasks.length) return <div className="empty"><div><h2>Nothing is planned</h2><p className="dim">Ask in a chat to be reminded, or to have something done every week.</p></div></div>;
  return <section><ul className="tasks">{tasks.map((task) => <TaskRow key={task.file} task={task} onFile={onFile} />)}</ul></section>;
}
