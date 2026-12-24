// What all agents will do later, as each of them tells it. It is changed at the agent.
import { Link, useNavigate } from 'react-router';
import { useOp } from '@/lib/api.ts';
import { Empty, Loading, Note, Page, Section, table } from '@/components/page.tsx';

type Planned = { name: string; when: string; next?: string; mail?: string[]; agent: { id: number; name: string } };

const midnight = (at: number) => new Date(at).setHours(0, 0, 0, 0);
function dayOf({ next, mail }: Planned): string {
  if (!next) return mail ? 'When an email comes' : 'Paused';
  const at = Date.parse(next);
  const days = Math.round((midnight(at) - midnight(Date.now())) / 86_400_000);
  if (at < Date.now()) return 'Due';
  if (days < 2) return ['Today', 'Tomorrow'][days];
  return new Date(at).toLocaleDateString('en', { weekday: 'long', day: 'numeric', month: 'long', ...(days > 300 && { year: 'numeric' }) });
}

// By time, then what waits for an email, then what is paused.
const order = ({ next, mail }: Planned) => next ?? (mail ? '8' : '9');

export function SchedulePage() {
  const { data, error } = useOp<any[]>('agent_list', undefined, { every: 5000 });
  const navigate = useNavigate();
  const planned: Planned[] = (data ?? []).flatMap((agent) => agent.schedule.map((it: any) => ({ ...it, agent })))
    .sort((a: Planned, b: Planned) => order(a).localeCompare(order(b)) || a.name.localeCompare(b.name));
  const days = new Map<string, Planned[]>();
  for (const it of planned) days.set(dayOf(it), [...days.get(dayOf(it)) ?? [], it]);
  return (
    <Page crumbs={[{ label: 'Schedule' }]} title="Schedule" description="What the agents will do later, or when an email comes. The hub wakes them for it. To add or change something, ask the agent.">
      {error && <Note kind="bad">{error.message}</Note>}
      {!data ? !error && <Loading /> : !planned.length ? (
        <Empty title="Nothing is planned">Ask an agent to remind you of something, or to do something every week.</Empty>
      ) : [...days].map(([day, all]) => (
        <Section key={day} title={day}>
          <table className={table.wrap}>
            <tbody>
              {all.map((it, i) => (
                <tr key={i} className={`${table.row} cursor-pointer`} onClick={() => navigate(`/agents/${it.agent.id}`)}>
                  <td className={`${table.cell} w-16 tabular-nums`}>{it.next && new Date(it.next).toLocaleTimeString('en', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })}</td>
                  <td className={`${table.cell} font-medium`}>{it.name}</td>
                  <td className={`${table.cell} w-[30%] text-muted-foreground`}>{it.when}</td>
                  <td className={`${table.cell} w-[22%]`}><Link to={`/agents/${it.agent.id}`} onClick={(e) => e.stopPropagation()}>{it.agent.name}</Link></td>
                </tr>
              ))}
            </tbody>
          </table>
        </Section>
      ))}
    </Page>
  );
}
