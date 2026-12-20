// Functions: the list.
import { Link, useNavigate } from 'react-router';
import { Plus } from 'lucide-react';
import { useOp } from '@/lib/api.ts';
import { buttonVariants } from '@/components/ui/button.tsx';
import { Copyable } from '@/components/fields.tsx';
import { Empty, Loading, Note, Page, table } from '@/components/page.tsx';
import { KindTag, RunState, Tag } from '@/components/tag.tsx';

export function FunctionsPage() {
  const { data, error } = useOp<any[]>('function_list', undefined, { every: 5000 });
  const navigate = useNavigate();
  const create = <Link to="/functions/new" className={buttonVariants({ size: 'sm' })}><Plus />New function</Link>;
  return (
    <Page
      crumbs={[{ label: 'Functions' }]}
      title="Functions"
      description="A function is an HTTP service of your own that the hub runs in a container and publishes at an address. It sleeps until a request arrives and keeps its data in its own folder. A function can receive webhooks, run a bot, or decide approval requests."
      actions={create}
    >
      {error && <Note kind="bad">{error.message}</Note>}
      {!data ? !error && <Loading /> : !data.length ? (
        <Empty title="No functions yet" action={create}>A function is any container that serves HTTP on the port given in <code>PORT</code>.</Empty>
      ) : (
        <table className={table.wrap}>
          <thead>
            <tr>
              <th className={table.head}>Name</th>
              <th className={table.head}>Kind</th>
              <th className={table.head}>Address</th>
              <th className={table.head}>State</th>
              <th className={table.head}>Decides approvals for</th>
            </tr>
          </thead>
          <tbody>
            {data.map((f) => (
              <tr key={f.id} className={`${table.row} cursor-pointer`} onClick={() => navigate(`/functions/${f.id}`)}>
                <td className={table.cell}>
                  <Link to={`/functions/${f.id}`} className="font-medium" onClick={(e) => e.stopPropagation()}>{f.name}</Link>
                  {f.error && <div className="mt-0.5 max-w-[260px] truncate text-[12.5px] text-destructive">{f.error.split('\n')[0]}</div>}
                </td>
                <td className={table.cell}><KindTag kind={f.kind} /><div className="mt-0.5 max-w-[200px] truncate font-mono text-xs text-muted-foreground">{f.source}</div></td>
                <td className={table.cell} onClick={(e) => e.stopPropagation()}><Copyable text={f.url} /></td>
                <td className={table.cell}><RunState state={f.state} error={f.error} /></td>
                <td className={table.cell}>
                  <div className="flex flex-wrap gap-1">
                    {f.approves_for.length ? f.approves_for.map((c: string) => <Tag key={c} mono>{c}</Tag>) : <span className="text-faint">None</span>}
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
