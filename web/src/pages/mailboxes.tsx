// Mailboxes: the list, and creating one.
import { useState, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router';
import { Plus } from 'lucide-react';
import { run, useOp } from '@/lib/api.ts';
import { ago, plural } from '@/lib/format.ts';
import { Button } from '@/components/ui/button.tsx';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog.tsx';
import { Input } from '@/components/ui/input.tsx';
import { Copyable, Field } from '@/components/fields.tsx';
import { Empty, Loading, Note, Page, Section, table } from '@/components/page.tsx';
import { Tag } from '@/components/tag.tsx';

type Mailbox = { id: number; name: string; address: string; emails: number; last_at: number | null; agents: { id: number; name: string }[] };
type DnsRecord = { type: string; name: string | null; value: string | null; priority: number };
export type Mail = { domain: string | null; error: string | null; dns: DnsRecord; mailboxes: Mailbox[] };

function NewMailbox({ domain, onClose }: { domain: string; onClose: () => void }) {
  const [name, setName] = useState('');
  const navigate = useNavigate();
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const created = await run<{ id: number }>('mailbox_create', { name }, 'Mailbox created');
    if (created) navigate(`/mailboxes/${created.id}`);
  };
  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent>
        <form onSubmit={submit} className="flex flex-col gap-4">
          <DialogHeader>
            <DialogTitle>New mailbox</DialogTitle>
            <DialogDescription>An address that you give to a service, so that agents can read what it sends.</DialogDescription>
          </DialogHeader>
          <Field label="Name" hint={<>The address will be <code>{name || 'name'}-…@{domain}</code>, with letters in place of the dots that nobody can guess.</>}>
            <Input name="mailbox-name" autoFocus required maxLength={40} className="font-mono text-[13px]" placeholder="bank" value={name} onChange={(e) => setName(e.target.value.trim())} />
          </Field>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>Cancel</Button>
            <Button type="submit">Create mailbox</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

// What a hub that does not know its own name can go by: the name at which it was opened.
const opened = location.hostname.includes('.') && !/^[\d.]+$/.test(location.hostname) ? location.hostname : null;

// What has to stand in the DNS so that emails find the hub.
function Dns({ type, name, value, priority }: DnsRecord) {
  const server = value ?? opened ?? 'grimbox.example.com';
  return (
    <Section title="DNS record" description="Add it where your domain is managed. Port 25 of the server has to be open.">
      <table className={table.wrap} data-testid="dns">
        <thead>
          <tr>
            <th className={table.head}>Type</th>
            <th className={table.head}>Name</th>
            <th className={table.head}>Value</th>
            <th className={table.head}>Priority</th>
          </tr>
        </thead>
        <tbody>
          <tr className="border-b">
            <td className={`${table.cell} font-medium`}>{type}</td>
            <td className={table.cell}><Copyable text={name ?? `in.${server}`} /></td>
            <td className={table.cell}><Copyable text={server} /></td>
            <td className={`${table.cell} tabular-nums`}>{priority}</td>
          </tr>
        </tbody>
      </table>
    </Section>
  );
}

export function MailboxesPage() {
  const { data, error } = useOp<Mail>('mailbox_list', undefined, { every: 5000 });
  const [creating, setCreating] = useState(false);
  const navigate = useNavigate();
  const create = data?.domain && <Button size="sm" onClick={() => setCreating(true)}><Plus />New mailbox</Button>;
  return (
    <Page
      crumbs={[{ label: 'Mailboxes' }]}
      title="Mailboxes"
      description="Addresses at which the hub takes emails of services, such as a bank or a shop. Which agents can read them is chosen in the settings of an agent."
      actions={create}
    >
      {error && <Note kind="bad">{error.message}</Note>}
      {data?.error && <div className="mb-6"><Note kind="bad">{data.error}</Note></div>}
      {data && !data.domain && (
        <Note title="The hub does not know its own name, so it takes no emails.">Start it with <Copyable text={`GRIMBOX_PUBLIC_URL=https://${opened ?? 'grimbox.example.com'}`} /></Note>
      )}
      {!data ? !error && <Loading /> : !data.mailboxes.length ? (
        data.domain && <Empty title="No mailboxes yet" action={create}>Create one, give its address to a service and choose it in the settings of an agent.</Empty>
      ) : (
        <table className={table.wrap} data-testid="mailboxes">
          <thead>
            <tr>
              <th className={table.head}>Name</th>
              <th className={table.head}>Address</th>
              <th className={table.head}>Emails</th>
              <th className={table.head}>Read by</th>
            </tr>
          </thead>
          <tbody>
            {data.mailboxes.map((m) => (
              <tr key={m.id} className={`${table.row} cursor-pointer`} onClick={() => navigate(`/mailboxes/${m.id}`)}>
                <td className={table.cell}><Link to={`/mailboxes/${m.id}`} className="font-medium" onClick={(e) => e.stopPropagation()}>{m.name}</Link></td>
                <td className={table.cell}><Copyable text={m.address} /></td>
                <td className={`${table.cell} whitespace-nowrap`}>{m.last_at ? <>{plural(m.emails, 'email')}<span className="text-muted-foreground">, last {ago(m.last_at)}</span></> : <span className="text-faint">None yet</span>}</td>
                <td className={table.cell}>
                  <div className="flex flex-wrap gap-1">{m.agents.length ? m.agents.map((a) => <Tag key={a.id}>{a.name}</Tag>) : <span className="text-faint">Nobody</span>}</div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {data && <div className="mt-11"><Dns {...data.dns} /></div>}
      {creating && <NewMailbox domain={data!.domain!} onClose={() => setCreating(false)} />}
    </Page>
  );
}
