// Servers: the list.
import { Link, useNavigate } from 'react-router';
import { Plus } from 'lucide-react';
import { useOp } from '@/lib/api.ts';
import { buttonVariants } from '@/components/ui/button.tsx';
import { Empty, Loading, Note, Page, table } from '@/components/page.tsx';
import { KindTag, Tag } from '@/components/tag.tsx';

export function ServersPage() {
  const { data, error } = useOp<any[]>('server_list');
  const navigate = useNavigate();
  const create = <Link to="/servers/new" className={buttonVariants({ size: 'sm' })}><Plus />New server</Link>;
  return (
    <Page
      crumbs={[{ label: 'Servers' }]}
      title="Servers"
      description="A server is a way to reach an MCP server: a container image, a set of files the hub builds into an image, or the address of a remote server. It holds nothing of one account; that belongs to connections."
      actions={create}
    >
      {error && <Note kind="bad">{error.message}</Note>}
      {!data ? !error && <Loading /> : !data.length ? (
        <Empty title="No servers yet" action={create}>Add an image such as <code>mcp/time</code>, files with a Dockerfile, or a remote address.</Empty>
      ) : (
        <table className={table.wrap}>
          <thead>
            <tr>
              <th className={table.head}>Name</th>
              <th className={table.head}>Kind</th>
              <th className={table.head}>Source</th>
              <th className={table.head}>Fields</th>
              <th className={table.head}>Sign-in</th>
              <th className={table.head}>Connections</th>
            </tr>
          </thead>
          <tbody>
            {data.map((s) => (
              <tr key={s.id} className={`${table.row} cursor-pointer`} onClick={() => navigate(`/servers/${s.id}`)}>
                <td className={table.cell}><Link to={`/servers/${s.id}`} className="font-medium" onClick={(e) => e.stopPropagation()}>{s.name}</Link></td>
                <td className={table.cell}><KindTag kind={s.kind} /></td>
                <td className={`${table.cell} max-w-[280px]`}><div className="truncate font-mono text-xs text-muted-foreground">{s.source}</div></td>
                <td className={table.cell}>
                  <div className="flex flex-wrap gap-1">
                    {s.fields.length ? s.fields.map((f: any) => <Tag key={f.name} mono color={f.secret ? 'yellow' : 'gray'} title={f.secret ? 'Secret' : undefined}>{f.name}</Tag>) : <span className="text-faint">None</span>}
                  </div>
                </td>
                <td className={table.cell}>{s.signin.length ? 'Yes' : <span className="text-faint">No</span>}</td>
                <td className={table.cell}>
                  <div className="flex flex-wrap gap-1">
                    {s.connections.length
                      ? s.connections.map((c: any) => <Link key={c.id} to={`/connections/${c.id}`} onClick={(e) => e.stopPropagation()}><Tag mono>{c.name}</Tag></Link>)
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
