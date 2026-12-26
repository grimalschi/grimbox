// What all boxes do by themselves, by the time at which they do it next.
import { Link } from 'react-router';
import { useOp } from '@/lib/api.ts';
import { clock, dayOf } from '@/lib/format.ts';
import { Empty, Loading, Note, Page, Section } from '@/components/page.tsx';
import { TaskActions, type Task } from '@/components/tasks.tsx';

type Planned = Task & { box: { id: number; name: string } };

function groupOf({ next, isPaused, problem, isOnce, isGoing }: Planned): string {
  if (isGoing) return 'Now';
  if (problem) return 'Not done';
  if (isPaused) return 'Paused';
  if (!next) return isOnce ? 'Done' : 'When an email comes';
  return next < Date.now() ? 'Due' : dayOf(next);
}
// By time, then what waits for something else.
const LAST = ['When an email comes', 'Paused', 'Not done', 'Done'];

export function SchedulePage() {
  const { data, error } = useOp<Planned[]>('task_list', undefined, { every: 5000 });
  const groups = Object.entries(Object.groupBy(data ?? [], groupOf)).sort(([a], [b]) => LAST.indexOf(a) - LAST.indexOf(b));
  return (
    <Page title="Schedule" description="What the boxes do by themselves, and when. To add or change something, tell the box in a chat.">
      {error && <Note kind="bad">{error.message}</Note>}
      {!data ? !error && <Loading /> : !groups.length ? (
        <Empty title="Nothing is planned">Ask a box to remind you of something, or to do something every week.</Empty>
      ) : groups.map(([group, tasks]) => (
        <Section key={group} title={group}>
          <ul className="divide-y border-y">
            {tasks!.map((it) => (
              <li key={`${it.box.id} ${it.name}`} className="flex items-center gap-3 py-2 pl-1" data-task={it.name}>
                <span className="w-11 shrink-0 text-muted-foreground tabular-nums">{it.next && clock(it.next)}</span>
                <div className="min-w-0 flex-1">
                  <Link to={`/boxes/${it.box.id}/tasks`} className="font-medium hover:underline">{it.title}</Link>
                  <span className="ml-2 text-[13px] text-muted-foreground">{it.box.name} · {it.when}</span>
                  {(it.problem || it.error) && <p className="line-clamp-2 text-[12.5px] text-destructive">{it.problem ?? it.error}</p>}
                </div>
                <TaskActions box={it.box.id} task={it} />
              </li>
            ))}
          </ul>
        </Section>
      ))}
    </Page>
  );
}
