// The settings of a hosted agent: its container, and what it printed. Its browser and its terminal have
// pages of their own.
import { useEffect, useState, type FormEvent } from 'react';
import { Link, useNavigate, useOutletContext, useParams } from 'react-router';
import { Ellipsis, Globe, SquareTerminal, Trash2 } from 'lucide-react';
import { run, useOp } from '@/lib/api.ts';
import { plural } from '@/lib/format.ts';
import { cn } from '@/lib/utils.ts';
import { Button, buttonVariants } from '@/components/ui/button.tsx';
import { Checkbox } from '@/components/ui/checkbox.tsx';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu.tsx';
import { Input } from '@/components/ui/input.tsx';
import { useConfirm } from '@/components/confirm.tsx';
import { FilesEditor } from '@/components/editors.tsx';
import { Field } from '@/components/fields.tsx';
import { Loading, Note, Page, Section } from '@/components/page.tsx';
import { Approver, Lifetime, Output, Sites, Variables } from '@/components/service-form.tsx';
import { RunState } from '@/components/tag.tsx';
import { AgentTools } from '@/components/agent-tools.tsx';
import { Triggers } from '@/components/triggers.tsx';
import type { Mail } from '@/pages/mailboxes.tsx';

// What the hub has of one kind, each to be given to the agent or not.
function Choices({ what, offered, from, chosen, onChange }: {
  what: 'endpoint' | 'mailbox';
  offered?: { id: number; name: string; note: string }[];
  // Where the first one is made.
  from: { to: string; label: string };
  chosen: number[];
  onChange: (ids: number[]) => void;
}) {
  if (!offered) return <Loading />;
  if (!offered.length) return <p className="text-[13px] text-muted-foreground">There are none yet. Create one under <Link to={from.to} className="underline underline-offset-4">{from.label}</Link>.</p>;
  return (
    <div className="flex flex-col gap-2.5" data-testid={`agent-${what}`}>
      {offered.map(({ id, name, note }) => (
        <label key={id} className="flex w-fit items-center gap-2.5 text-[13px]">
          <Checkbox name={`${what}-${name}`} checked={chosen.includes(id)} onCheckedChange={(on) => onChange(on ? [...chosen, id] : chosen.filter((x) => x !== id))} />
          <span className="font-mono">{name}</span>
          <span className="text-muted-foreground">{note}</span>
        </label>
      ))}
    </div>
  );
}

export function AgentSettingsPage() {
  const id = Number(useParams().id);
  const { data, error } = useOp<any>('agent_get', { id }, { every: 4000 });
  const { data: endpoints } = useOp<any[]>('endpoint_list');
  const { data: mail } = useOp<Mail>('mailbox_list');
  const [a, setA] = useState<any>(null);
  const [busy, setBusy] = useState(false);
  const closeInterface = useOutletContext<(id: number) => void>();
  const confirm = useConfirm();
  const navigate = useNavigate();
  // The form is filled once; what the hub reports later (state, output) is read from `data`.
  useEffect(() => { if (data && !a) setA(data); }, [data]);
  const crumbs = [{ label: 'Agents', to: '/manage/agents' }, { label: data?.name ?? '…' }];
  if (error) return <Page crumbs={crumbs} title="Agent"><Note kind="bad">{error.message}</Note></Page>;
  if (!a) return <Page crumbs={crumbs} title="…"><Loading /></Page>;

  const set = (patch: Record<string, unknown>) => setA((now: any) => ({ ...now, ...patch }));
  const save = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    const saved = await run<{ restarted: boolean }>('agent_update', { id, name: a.name, files: a.files, env: a.env, idle_s: a.idle_s, stop_s: a.stop_s, sites: a.sites, sites_approval: a.sites_approval, approval_function_id: a.approval_function_id, endpoint_ids: a.endpoint_ids, mailbox_ids: a.mailbox_ids }, 'Agent saved');
    // The admin may have gone to it already.
    if (saved?.restarted) closeInterface(id);
    setBusy(false);
  };
  const openTerminal = async () => {
    if (data.state === 'running' && !(await confirm({ title: 'Open the terminal?', description: 'It takes the place of the interface. A chat that is at work is interrupted.', action: 'Open' }))) return;
    navigate(`/manage/agents/${id}/terminal`);
  };
  const remove = async () => {
    if (!(await confirm({ title: `Remove the agent ${data.name}?`, description: 'Its container is stopped, and its folder is deleted with all files and chats.', action: 'Remove' }))) return;
    if (await run('agent_remove', { id }, 'Agent removed')) navigate('/manage/agents');
  };

  return (
    <Page
      crumbs={crumbs}
      title={data.name}
      badge={<RunState state={data.state} error={data.error} />}
      actions={(
        <>
          <Link to={`/manage/agents/${id}/browser`} className={buttonVariants({ size: 'sm', variant: 'ghost' })}><Globe />Browser</Link>
          <Button size="sm" variant="ghost" onClick={openTerminal}><SquareTerminal />Terminal</Button>
          <Link to={`/agents/${id}`} className={buttonVariants({ size: 'sm' })}>Open</Link>
          <DropdownMenu>
            <DropdownMenuTrigger render={<Button size="icon-sm" variant="ghost" aria-label="More" />}><Ellipsis /></DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-52">
              <DropdownMenuItem variant="destructive" onClick={remove}><Trash2 />Remove agent</DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </>
      )}
    >
      {data.error && (
        <div className="mb-6" data-testid="agent-error">
          <Note kind="bad" title="The agent could not be built or started." action={<Button size="sm" variant="outline" onClick={openTerminal}><SquareTerminal />Open the terminal</Button>}>
            Correct its container below, or repair its interface in the terminal.
            <pre className="mt-2 max-h-56 overflow-auto text-xs whitespace-pre-wrap">{data.error}</pre>
          </Note>
        </div>
      )}

      <form onSubmit={save} className={cn(data.error && 'mt-11')}>
        <Section title="What it is">
          <Field label="Name" className="max-w-[720px]"><Input name="agent-name" required value={a.name} onChange={(e) => set({ name: e.target.value })} /></Field>
        </Section>

        <Section title="Endpoints" description="The agent has the tools of these endpoints. It needs no key. Rules, approvals and the journal work as for any agent. An agent with an endpoint has no other MCP servers.">
          <Choices
            what="endpoint" from={{ to: '/endpoints', label: 'Endpoints' }} chosen={a.endpoint_ids} onChange={(endpoint_ids) => set({ endpoint_ids })}
            offered={endpoints?.map((e) => ({ id: e.id, name: e.name, note: `${plural(e.tools + (e.eval_code ? 1 : 0), 'tool')}${e.enabled ? '' : ', turned off'}` }))}
          />
        </Section>

        <Section title="Mailboxes" description={<>The agent can read what comes to these addresses, in the folder <code>/mail</code>, but not change or delete it. Tell it in a chat what it is to do when an email comes; until then it does nothing.</>}>
          <Choices
            what="mailbox" from={{ to: '/mailboxes', label: 'Mailboxes' }} chosen={a.mailbox_ids} onChange={(mailbox_ids) => set({ mailbox_ids })}
            offered={mail?.mailboxes.map((m) => ({ id: m.id, name: m.name, note: m.address }))}
          />
        </Section>

        <Sites rules={a} stored={data?.sites} onChange={set}>
          <Approver id={a.approval_function_id} onChange={(approval_function_id) => set({ approval_function_id })} />
        </Sites>

        <Section title="Environment variables" description="What the agent needs to know, such as the key of a service. Everything in the container can read them, Claude Code included.">
          <Variables env={a.env} onChange={(env) => set({ env })} placeholder="SERVICE_KEY" stored={{ kind: 'agent_value', id }} />
        </Section>

        <Section title="Container" description={<>What Claude Code and the interface run in. The agent cannot change it itself, so a program that has to be installed as root is added here. Only <code>/workspace</code> and <code>/home/agent</code> are kept when it sleeps.</>}>
          <FilesEditor files={a.files} onChange={(files) => set({ files })} />
        </Section>

        <Lifetime what="agent" times={a} onChange={set} />

        <div className="mt-10 flex items-center gap-2 border-t pt-5">
          <Button type="submit" disabled={busy}>Save agent</Button>
          <Link to="/manage/agents" className={buttonVariants({ variant: 'ghost' })}>Cancel</Link>
        </div>
      </form>

      <div className="mt-11"><AgentTools agent={data} /></div>
      <div className="mt-11"><Triggers agentId={id} triggers={data.triggers} /></div>

      <Output text={data.output} testid="agent-output" />
    </Page>
  );
}
