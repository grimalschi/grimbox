// Connections: the list.
import { Link, useNavigate } from 'react-router';
import { Plus } from 'lucide-react';
import { useOp } from '@/lib/api.ts';
import { plural } from '@/lib/format.ts';
import { buttonVariants } from '@/components/ui/button.tsx';
import { Empty, Loading, Note, Page, table } from '@/components/page.tsx';
import { KindTag, RunState, Tag } from '@/components/tag.tsx';

export function ConnectionsPage() {
  const { data, error } = useOp<any[]>('connection_list', undefined, { every: 5000 });
  const navigate = useNavigate();
  const create = <Link to="/connections/new" className={buttonVariants({ size: 'sm' })}><Plus />New connection</Link>;
  return (
    <Page
      crumbs={[{ label: 'Connections' }]}
      title="Connections"
      description="A connection is a server plus everything of one use of it: values and secrets, its own data, which tools are enabled and the rules on them. An agent that has tools for others is one too. Connections are attached to endpoints."
      actions={create}
    >
      {error && <Note kind="bad">{error.message}</Note>}
      {!data ? !error && <Loading /> : !data.length ? (
        <Empty title="No connections yet" action={create}>A connection runs or reaches a server with your values and reads its tools.</Empty>
      ) : (
        <table className={table.wrap}>
          <thead>
            <tr>
              <th className={table.head}>Name</th>
              <th className={table.head}>Server</th>
              <th className={table.head}>State</th>
              <th className={table.head}>Tools</th>
              <th className={table.head}>Rules</th>
              <th className={table.head}>Endpoints</th>
            </tr>
          </thead>
          <tbody>
            {data.map((c) => (
              <tr key={c.id} className={`${table.row} cursor-pointer`} onClick={() => navigate(`/connections/${c.id}`)}>
                <td className={table.cell}>
                  <Link to={`/connections/${c.id}`} className="font-medium" onClick={(e) => e.stopPropagation()}>{c.name}</Link>
                  {c.error && <div className="mt-0.5 max-w-[260px] truncate text-[12.5px] text-destructive">{c.error.split('\n')[0]}</div>}
                </td>
                <td className={table.cell}>
                  {c.server ? (
                    <>
                      <div className="flex items-center gap-1.5">{c.server.name}<KindTag kind={c.server.kind} /></div>
                      <div className="mt-0.5 max-w-[240px] truncate font-mono text-xs text-muted-foreground">{c.server.source}</div>
                    </>
                  ) : c.agent ? (
                    <div className="flex items-center gap-1.5">{c.agent.name}<KindTag kind="agent" /></div>
                  ) : (
                    <>
                      <KindTag kind="hub" />
                      <div className="mt-0.5 text-xs text-muted-foreground">Its tools are the operations of the hub.</div>
                    </>
                  )}
                </td>
                <td className={table.cell}><RunState state={c.state} error={c.error} signinNeeded={c.signin_needed} /></td>
                <td className={`${table.cell} whitespace-nowrap`}>
                  <span className="tabular-nums">{c.tools_available}</span><span className="text-muted-foreground"> of {c.tools_total} enabled</span>
                  {c.tools_to_review > 0 && <div className="mt-1"><Tag color="orange">{c.tools_to_review} to review</Tag></div>}
                </td>
                <td className={table.cell}>{c.rules ? `${plural(c.rules, 'tool')} with rules` : <span className="text-faint">None</span>}</td>
                <td className={table.cell}>
                  <div className="flex flex-wrap gap-1">
                    {c.endpoints.length
                      ? c.endpoints.map((e: any) => <Link key={e.id} to={`/endpoints/${e.id}`} onClick={(ev) => ev.stopPropagation()}><Tag mono>{e.name}</Tag></Link>)
                      : <span className="text-faint">None</span>}
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </Page>
  );
}
