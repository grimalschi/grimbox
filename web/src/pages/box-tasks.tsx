// What a box does by itself.
import { useBox } from '@/pages/box.tsx';
import { Empty, PartOfBox } from '@/components/page.tsx';
import { TaskRow } from '@/components/tasks.tsx';

export function BoxTasksPage() {
  const { data } = useBox();
  if (!data) return null;
  return (
    <PartOfBox title="Tasks" description="What the box does at a certain time, again and again, or when an email has come. The hub wakes it for that. To add or change something, tell Claude in a chat.">
      {data.tasks.length ? <ul className="divide-y border-y" data-testid="tasks">{data.tasks.map((task) => <TaskRow key={task.name} box={data.id} task={task} />)}</ul>
        : <Empty title="Nothing is planned">Ask in a chat to be reminded of something, or to have something done every week.</Empty>}
    </PartOfBox>
  );
}
