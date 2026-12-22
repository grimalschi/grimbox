// Hosted agents: the list that leads to their settings, and creating one.
import { useState, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router';
import { Plus } from 'lucide-react';
import { run, useOp } from '@/lib/api.ts';
import { Button } from '@/components/ui/button.tsx';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog.tsx';
import { Input } from '@/components/ui/input.tsx';
import { Field } from '@/components/fields.tsx';
import { Empty, Loading, Note, Page, table } from '@/components/page.tsx';
import { RunState } from '@/components/tag.tsx';

// What the interface of a new agent begins as.
const TEMPLATES = [
  { value: 'messenger', title: 'Messenger', about: 'Chats with forks and attached files, and the files of the agent beside them.' },
  { value: 'minimal', title: 'Minimal', about: 'A list of consoles of Claude Code. Small enough for the agent to turn it into anything.' },
];

function NewAgent({ onClose }: { onClose: () => void }) {
  const [name, setName] = useState('');
  const [template, setTemplate] = useState(TEMPLATES[0].value);
  const navigate = useNavigate();
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const created = await run<{ id: number }>('agent_create', { name, template });
    if (created) navigate(`/manage/agents/${created.id}`);
  };
  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent>
        <form onSubmit={submit} className="flex flex-col gap-4">
          <DialogHeader>
            <DialogTitle>New agent</DialogTitle>
            <DialogDescription>The interface is a beginning: the agent can change it when you ask it to.</DialogDescription>
          </DialogHeader>
          <Field label="Name"><Input name="agent-name" autoFocus required placeholder="Assistant" value={name} onChange={(e) => setName(e.target.value)} /></Field>
          <Field label="Interface" group>
            {TEMPLATES.map(({ value, title, about }) => (
              <label key={value} className="flex cursor-pointer items-start gap-2.5 rounded-lg border px-3 py-2.5 hover:bg-secondary/50 has-checked:border-primary has-checked:bg-primary/5">
                <input type="radio" name="template" value={value} aria-label={title} checked={template === value} onChange={() => setTemplate(value)} className="mt-[3px] accent-primary" />
                <span className="text-[13.5px] font-medium">{title}<span className="block text-[12.5px] font-normal leading-relaxed text-muted-foreground">{about}</span></span>
              </label>
            ))}
          </Field>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>Cancel</Button>
            <Button type="submit">Create agent</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function AgentsPage() {
  const { data, error } = useOp<any[]>('agent_list', undefined, { every: 5000 });
  const [creating, setCreating] = useState(false);
  const navigate = useNavigate();
  const create = <Button size="sm" onClick={() => setCreating(true)}><Plus />New agent</Button>;
  return (
    <Page
      crumbs={[{ label: 'Agents' }]}
      title="Agents"
      description="An agent is a folder and a container with Claude Code that works in it. Everything that makes the agent is in the folder, its interface included. The container sleeps until the agent is used, and the folder stays."
      actions={create}
    >
      {error && <Note kind="bad">{error.message}</Note>}
      {!data ? !error && <Loading /> : !data.length ? (
        <Empty title="No agents yet" action={create}>An agent needs nothing but a name.</Empty>
      ) : (
        <table className={table.wrap}>
          <thead>
            <tr>
              <th className={table.head}>Name</th>
              <th className={table.head}>State</th>
            </tr>
          </thead>
          <tbody>
            {data.map((a) => (
              <tr key={a.id} className={`${table.row} cursor-pointer`} onClick={() => navigate(`/manage/agents/${a.id}`)}>
                <td className={table.cell}>
                  <Link to={`/manage/agents/${a.id}`} className="font-medium" onClick={(e) => e.stopPropagation()}>{a.name}</Link>
                  {a.error && <div className="mt-0.5 max-w-[620px] truncate text-[12.5px] text-destructive">{a.error.split('\n')[0]}</div>}
                </td>
                <td className={table.cell}><RunState state={a.state} error={a.error} /></td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {creating && <NewAgent onClose={() => setCreating(false)} />}
    </Page>
  );
}
