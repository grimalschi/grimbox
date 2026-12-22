// Endpoints: the list, and creating one.
import { useState, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router';
import { Plus } from 'lucide-react';
import { run, useOp } from '@/lib/api.ts';
import { plural } from '@/lib/format.ts';
import { Button } from '@/components/ui/button.tsx';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog.tsx';
import { Input } from '@/components/ui/input.tsx';
import { Copyable, Field } from '@/components/fields.tsx';
import { Empty, Loading, Note, Page, table } from '@/components/page.tsx';
import { Status, Tag } from '@/components/tag.tsx';

function NewEndpoint({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [name, setName] = useState('');
  const navigate = useNavigate();
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const created = await run<{ id: number }>('endpoint_create', { name }, 'Endpoint created');
    if (created) navigate(`/endpoints/${created.id}`);
  };
  return (
    <Dialog open={open} onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent>
        <form onSubmit={submit} className="flex flex-col gap-4">
          <DialogHeader>
            <DialogTitle>New endpoint</DialogTitle>
            <DialogDescription>An MCP server of its own: its own address, keys and set of connections.</DialogDescription>
          </DialogHeader>
          <Field label="Name" hint={<>The address will end in <code>/mcp/{name || 'name'}</code>. Lowercase letters, digits, _ and -.</>}>
            <Input name="name" autoFocus required className="font-mono text-[13px]" placeholder="support" value={name} onChange={(e) => setName(e.target.value.trim())} />
          </Field>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>Cancel</Button>
            <Button type="submit">Create endpoint</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function EndpointsPage() {
  const { data, error } = useOp<any[]>('endpoint_list', undefined, { every: 5000 });
  const [creating, setCreating] = useState(false);
  const navigate = useNavigate();
  const create = <Button size="sm" onClick={() => setCreating(true)}><Plus />New endpoint</Button>;
  return (
    <Page
      crumbs={[{ label: 'Endpoints' }]}
      title="Endpoints"
      description="Each endpoint is an MCP server of its own: its own address, its own keys and its own set of connections. Agents connect to an endpoint like to any MCP server."
      actions={create}
    >
      {error && <Note kind="bad">{error.message}</Note>}
      {!data ? !error && <Loading /> : !data.length ? (
        <Empty title="No endpoints yet" action={create}>Create an endpoint, attach connections to it and issue a key for an agent.</Empty>
      ) : (
        <table className={table.wrap}>
          <thead>
            <tr>
              <th className={table.head}>Name</th>
              <th className={table.head}>Address</th>
              <th className={table.head}>Offers</th>
              <th className={table.head}>Access</th>
              <th className={table.head}>State</th>
            </tr>
          </thead>
          <tbody>
            {data.map((e) => (
              <tr key={e.id} className={`${table.row} cursor-pointer ${e.enabled ? '' : 'opacity-60'}`} onClick={() => navigate(`/endpoints/${e.id}`)}>
                <td className={table.cell}>
                  <Link to={`/endpoints/${e.id}`} className="font-medium" onClick={(ev) => ev.stopPropagation()}>{e.name}</Link>
                  {e.eval_code && <div className="mt-1"><Tag color="purple">eval_code</Tag></div>}
                </td>
                <td className={table.cell} onClick={(ev) => ev.stopPropagation()}><Copyable text={e.url} /></td>
                <td className={`${table.cell} whitespace-nowrap`}>{plural(e.tools, 'tool')}<span className="text-muted-foreground"> of {plural(e.connections, 'connection')}</span></td>
                <td className={`${table.cell} whitespace-nowrap`}>{plural(e.keys, 'key')}{e.oauth_access ? <span className="text-muted-foreground">, {e.oauth_access} through OAuth</span> : ''}{e.agents ? <span className="text-muted-foreground">, {plural(e.agents, 'hosted agent')}</span> : ''}</td>
                <td className={table.cell}>{e.enabled ? <Status color="green">Active</Status> : <Status>Off</Status>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <NewEndpoint open={creating} onClose={() => setCreating(false)} />
    </Page>
  );
}
