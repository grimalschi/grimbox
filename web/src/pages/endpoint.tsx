// The page of one endpoint: its address, the connections attached to it, who may use it, and what agents see.
import { useState, type FormEvent } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { Bot, Code, Ellipsis, Link2, Pencil, Plus, Power, Trash2 } from 'lucide-react';
import { run, useOp } from '@/lib/api.ts';
import { ago, periodText, plural } from '@/lib/format.ts';
import { Button } from '@/components/ui/button.tsx';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog.tsx';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu.tsx';
import { Input } from '@/components/ui/input.tsx';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover.tsx';
import { Switch } from '@/components/ui/switch.tsx';
import { useConfirm } from '@/components/confirm.tsx';
import { Choice, Copyable, CopyButton, Field } from '@/components/fields.tsx';
import { Empty, Loading, Note, Page, Properties, Property, Section, table } from '@/components/page.tsx';
import { KindTag, Status, Tag } from '@/components/tag.tsx';

function PrefixField({ value, onChange }: { value: string; onChange: (value: string) => void }) {
  return (
    <Field label="Prefix" hint={<>Agents see each tool as the prefix followed by its name, for example <code>{value}search</code>.</>}>
      <Input name="prefix" className="font-mono text-[13px]" value={value} onChange={(e) => onChange(e.target.value)} />
    </Field>
  );
}

function Attach({ endpoint, open, onClose }: { endpoint: any; open: boolean; onClose: () => void }) {
  const { data } = useOp<any[]>('connection_list');
  const attached = new Set(endpoint.attachments.map((a: any) => a.connection_id));
  const options = (data ?? []).filter((c) => !attached.has(c.id));
  const [connectionId, setConnectionId] = useState('');
  const [prefix, setPrefix] = useState<string | null>(null);
  const chosen = options.find((c) => String(c.id) === connectionId);
  const effective = prefix ?? (chosen ? `${chosen.name}_` : '');
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (await run('endpoint_attach', { endpoint_id: endpoint.id, connection_id: Number(connectionId), prefix: effective }, 'Connection attached')) onClose();
  };
  return (
    <Dialog open={open} onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent>
        <form onSubmit={submit} className="flex flex-col gap-4">
          <DialogHeader>
            <DialogTitle>Attach a connection</DialogTitle>
            <DialogDescription>The endpoint then offers the enabled tools of the connection.</DialogDescription>
          </DialogHeader>
          {data && !options.length ? (
            <p className="text-[13px] text-muted-foreground">Every connection is already attached. <Link to="/connections/new" className="text-primary hover:underline">Create a connection</Link> first.</p>
          ) : (
            <>
              <Field label="Connection">
                <Choice name="connection" value={connectionId} onChange={(v) => { setConnectionId(v); setPrefix(null); }}
                  options={[{ value: '', label: 'Choose a connection…' }, ...options.map((c) => ({ value: String(c.id), label: `${c.name} (${c.server ? c.server.name : c.agent ? `the agent ${c.agent.name}` : 'the hub itself'})` }))]} />
              </Field>
              <PrefixField value={effective} onChange={setPrefix} />
            </>
          )}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>Cancel</Button>
            <Button type="submit" disabled={!connectionId}>Attach</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function IssueKey({ endpoint, open, onClose }: { endpoint: any; open: boolean; onClose: () => void }) {
  const [label, setLabel] = useState('');
  const [issued, setIssued] = useState<string | null>(null);
  const close = () => { onClose(); setIssued(null); setLabel(''); };
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const r = await run<{ key: string }>('key_issue', { endpoint_id: endpoint.id, label });
    if (r) setIssued(r.key);
  };
  return (
    <Dialog open={open} onOpenChange={(o) => { if (!o) close(); }}>
      <DialogContent className="sm:max-w-[680px]">
        {issued ? (
          <div className="flex flex-col gap-4">
            <DialogHeader>
              <DialogTitle>Key issued</DialogTitle>
              <DialogDescription>Give this key to {label}. The agent sends it in the Authorization header. You can see it again on this page.</DialogDescription>
            </DialogHeader>
            <div className="flex items-center gap-1">
              <code className="min-w-0 flex-1 truncate rounded-md bg-muted px-2.5 py-1.5 text-[12.5px]" data-testid="issued-key">{issued}</code>
              <CopyButton text={issued} />
            </div>
            <div>
              <div className="mb-1.5 text-[13px] font-medium">Example: Claude Code</div>
              <pre className="rounded-lg bg-muted p-3 text-xs leading-relaxed whitespace-pre-wrap">{`claude mcp add --transport http ${endpoint.name} \\\n  ${endpoint.url} \\\n  --header "Authorization: Bearer ${issued}"`}</pre>
            </div>
            <DialogFooter><Button onClick={close}>Done</Button></DialogFooter>
          </div>
        ) : (
          <form onSubmit={submit} className="flex flex-col gap-4">
            <DialogHeader>
              <DialogTitle>Issue a key</DialogTitle>
              <DialogDescription>A key lets an agent use this endpoint and no other.</DialogDescription>
            </DialogHeader>
            <Field label="Label" hint="Who will use the key, for example the name of the agent. The journal shows it with every call.">
              <Input name="label" autoFocus required placeholder="Claude Code" value={label} onChange={(e) => setLabel(e.target.value)} />
            </Field>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={close}>Cancel</Button>
              <Button type="submit">Issue key</Button>
            </DialogFooter>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}

function Rename({ endpoint, open, onClose }: { endpoint: any; open: boolean; onClose: () => void }) {
  const [name, setName] = useState(endpoint.name);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (await run('endpoint_update', { id: endpoint.id, name }, 'Endpoint renamed')) onClose();
  };
  return (
    <Dialog open={open} onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent>
        <form onSubmit={submit} className="flex flex-col gap-4">
          <DialogHeader>
            <DialogTitle>Rename the endpoint</DialogTitle>
            <DialogDescription>Renaming changes the address; agents have to be given the new one.</DialogDescription>
          </DialogHeader>
          <Field label="Name"><Input name="name" autoFocus required className="font-mono text-[13px]" value={name} onChange={(e) => setName(e.target.value.trim())} /></Field>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>Cancel</Button>
            <Button type="submit">Rename</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

// A key arrives masked; the hub shows it when the admin asks.
function KeyRow({ k }: { k: any }) {
  const [shown, setShown] = useState<string | null>(null);
  const confirm = useConfirm();
  const reveal = async () => (await run<{ value: string }>('secret_show', { kind: 'key', id: k.id }))?.value;
  const toggle = async () => {
    if (shown) return setShown(null);
    const value = await reveal();
    if (value) setShown(value);
  };
  const revoke = async () => {
    if (await confirm({ title: `Revoke the key "${k.label}"?`, description: 'Agents using it lose access at once.', action: 'Revoke' })) run('key_revoke', { id: k.id }, 'Key revoked');
  };
  return (
    <tr className={table.row}>
      <td className={`${table.cell} font-medium`}>{k.label}</td>
      <td className={table.cell}>
        <span className="flex items-center gap-1">
          <code className="rounded-[4px] bg-muted px-1.5 py-0.5 text-[12.5px]">{shown ?? k.key}</code>
          <Button variant="ghost" size="xs" onClick={toggle}>{shown ? 'Hide' : 'Show'}</Button>
          <CopyButton text={reveal} label="Copy key" />
        </span>
      </td>
      <td className={`${table.cell} whitespace-nowrap text-muted-foreground`}>{k.last_used_at ? ago(k.last_used_at) : 'Never'}</td>
      <td className={`${table.cell} text-right`}><Button variant="ghost" size="xs" className="text-destructive hover:text-destructive" onClick={revoke}>Revoke</Button></td>
    </tr>
  );
}

function Prefix({ endpointId, a }: { endpointId: number; a: any }) {
  const [open, setOpen] = useState(false);
  const [value, setValue] = useState(a.prefix);
  const save = async (e: FormEvent) => {
    e.preventDefault();
    if (await run('endpoint_prefix_set', { endpoint_id: endpointId, connection_id: a.connection_id, prefix: value }, 'Prefix changed')) setOpen(false);
  };
  return (
    <span className="flex items-center gap-1">
      {a.prefix ? <Tag mono>{a.prefix}</Tag> : <span className="text-faint">None</span>}
      <Popover open={open} onOpenChange={(o) => { if (o) setValue(a.prefix); setOpen(o); }}>
        <PopoverTrigger render={<Button variant="ghost" size="icon-xs" className="text-muted-foreground" aria-label="Change prefix" />}><Pencil /></PopoverTrigger>
        <PopoverContent align="start" className="w-80 p-3">
          <form onSubmit={save} className="flex flex-col gap-3">
            <PrefixField value={value} onChange={setValue} />
            <div className="flex justify-end gap-2">
              <Button type="button" size="sm" variant="ghost" onClick={() => setOpen(false)}>Cancel</Button>
              <Button type="submit" size="sm">Save</Button>
            </div>
          </form>
        </PopoverContent>
      </Popover>
    </span>
  );
}

const ruleText = (r: any) => [r.approval && 'approval', r.schema && 'schema', r.code && 'code', r.rate_count && `${r.rate_count} per ${periodText(r.rate_period_s)}`].filter(Boolean).join(', ');

export function EndpointPage() {
  const id = Number(useParams().id);
  const { data: e, error } = useOp<any>('endpoint_get', { id }, { every: 5000 });
  const [dialog, setDialog] = useState<'' | 'attach' | 'key' | 'rename'>('');
  const confirm = useConfirm();
  const navigate = useNavigate();
  const crumbs = [{ label: 'Endpoints', to: '/endpoints' }, { label: e?.name ?? '…' }];
  if (error) return <Page crumbs={crumbs} title="Endpoint"><Note kind="bad">{error.message}</Note></Page>;
  if (!e) return <Page crumbs={crumbs} title="…"><Loading /></Page>;

  const update = (changes: Record<string, unknown>, done: string) => run('endpoint_update', { id, ...changes }, done);
  const detach = async (a: any) => {
    if (await confirm({ title: `Detach ${a.name}?`, description: 'Agents of this endpoint lose its tools.', action: 'Detach' })) {
      run('endpoint_detach', { endpoint_id: id, connection_id: a.connection_id }, 'Connection detached');
    }
  };
  const revokeAccess = async (g: any) => {
    if (await confirm({ title: `Revoke the access of "${g.application}"?`, description: 'It is refused at once.', action: 'Revoke' })) run('oauth_access_revoke', { id: g.id }, 'Access revoked');
  };
  const remove = async () => {
    if (!(await confirm({ title: `Remove the endpoint ${e.name}?`, description: 'Its keys stop working. Connections are not affected.', action: 'Remove' }))) return;
    if (await run('endpoint_remove', { id }, 'Endpoint removed')) navigate('/endpoints');
  };
  const offered = e.offered.length + (e.eval_code ? 1 : 0);

  return (
    <Page
      crumbs={crumbs}
      title={e.name}
      badge={e.enabled ? <Status color="green">Active</Status> : <Status>Off</Status>}
      actions={(
        <DropdownMenu>
          <DropdownMenuTrigger render={<Button size="icon-sm" variant="ghost" aria-label="More" />}><Ellipsis /></DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-52">
            <DropdownMenuItem onClick={() => setDialog('rename')}><Pencil />Rename</DropdownMenuItem>
            <DropdownMenuItem onClick={() => update({ enabled: !e.enabled }, e.enabled ? 'Endpoint turned off' : 'Endpoint turned on')}><Power />{e.enabled ? 'Turn off endpoint' : 'Turn on endpoint'}</DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem variant="destructive" onClick={remove}><Trash2 />Remove endpoint</DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      )}
    >
      {!e.enabled && <div className="mb-6"><Note kind="warn">This endpoint is turned off. Agents cannot use it until it is turned on again.</Note></div>}
      {e.clashes.length > 0 && (
        <div className="mb-6">
          <Note kind="warn" title="Some tools share a name, so only the first of each is offered.">
            {e.clashes.map((c: any) => `${c.name} (of ${c.kept}, not of ${c.hidden})`).join('; ')}. Change a prefix.
          </Note>
        </div>
      )}

      <Properties>
        <Property icon={Link2} label="Address"><span data-testid="endpoint-url" className="contents"><Copyable text={e.url} /></span></Property>
        <Property icon={Code} label="eval_code">
          <label className="flex items-center gap-2.5">
            <Switch size="sm" name="eval_code" checked={e.eval_code} onCheckedChange={(on) => update({ eval_code: on }, on ? 'eval_code turned on' : 'eval_code turned off')} />
            <span className="text-muted-foreground">Let agents run Python that calls the tools of this endpoint: 30 seconds, 128 MB, 50 calls a run, no network.</span>
          </label>
        </Property>
        {e.agents.length > 0 && (
          <Property icon={Bot} label="Hosted agents">
            {e.agents.map((a: any) => <Link key={a.id} to={`/manage/agents/${a.id}`}><Tag>{a.name}</Tag></Link>)}
            <span className="text-[13px] text-muted-foreground">They need no key.</span>
          </Property>
        )}
      </Properties>

      <Section title="Connections" description="Agents see the enabled tools of these connections. Which tools are enabled, and their rules, are set on each connection."
        actions={<Button size="sm" variant="outline" onClick={() => setDialog('attach')}><Plus />Attach connection</Button>}>
        {!e.attachments.length ? <Empty title="No connections attached yet">Attach a connection to offer its tools at this address.</Empty> : (
          <table className={table.wrap}>
            <thead>
              <tr>
                <th className={table.head}>Connection</th>
                <th className={table.head}>Server</th>
                <th className={table.head}>Prefix</th>
                <th className={table.head}>Tools</th>
                <th className={table.head}>Rules on tools</th>
                <th className={table.head} />
              </tr>
            </thead>
            <tbody>
              {e.attachments.map((a: any) => (
                <tr key={a.connection_id} className={table.row}>
                  <td className={table.cell}><Link to={`/connections/${a.connection_id}`} className="font-medium underline decoration-border underline-offset-4 hover:decoration-foreground/40">{a.name}</Link></td>
                  <td className={table.cell}><span className="flex items-center gap-1.5">{a.server_name}<KindTag kind={a.server_kind ?? 'hub'} /></span></td>
                  <td className={table.cell}><Prefix endpointId={id} a={a} /></td>
                  <td className={`${table.cell} whitespace-nowrap`}><span className="tabular-nums">{a.tools_available}</span><span className="text-muted-foreground"> of {a.tools_total}</span></td>
                  <td className={table.cell}>
                    {a.rules.length ? a.rules.map((r: any) => <div key={r.tool} className="text-[12.5px]"><span className="font-mono">{r.tool}</span><span className="text-muted-foreground">: {ruleText(r)}</span></div>) : <span className="text-faint">None</span>}
                  </td>
                  <td className={`${table.cell} text-right`}><Button variant="ghost" size="xs" onClick={() => detach(a)}>Detach</Button></td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Section>

      <Section title="Keys" description="An agent sends a key in the Authorization header: Bearer <key>. Agents that support OAuth can instead connect with the address alone: they sign in with the admin password and get access to this endpoint only."
        actions={<Button size="sm" variant="outline" onClick={() => setDialog('key')}><Plus />Issue key</Button>}>
        {!e.keys.length ? <Empty title="No keys yet">Issue a key for each agent that should use this endpoint.</Empty> : (
          <table className={table.wrap}>
            <thead><tr><th className={table.head}>Label</th><th className={table.head}>Key</th><th className={table.head}>Last used</th><th className={table.head} /></tr></thead>
            <tbody>{e.keys.map((k: any) => <KeyRow key={k.id} k={k} />)}</tbody>
          </table>
        )}
      </Section>

      {e.oauth_access.length > 0 && (
        <Section title="Access through OAuth" description="Applications that signed in with the admin password.">
          <table className={table.wrap} data-testid="oauth-access">
            <thead><tr><th className={table.head}>Application</th><th className={table.head}>Granted</th><th className={table.head}>Last used</th><th className={table.head} /></tr></thead>
            <tbody>
              {e.oauth_access.map((g: any) => (
                <tr key={g.id} className={table.row}>
                  <td className={`${table.cell} font-medium`}>{g.application}</td>
                  <td className={`${table.cell} whitespace-nowrap text-muted-foreground`}>{ago(g.created_at)}</td>
                  <td className={`${table.cell} whitespace-nowrap text-muted-foreground`}>{g.last_used_at ? ago(g.last_used_at) : 'Never'}</td>
                  <td className={`${table.cell} text-right`}><Button variant="ghost" size="xs" className="text-destructive hover:text-destructive" onClick={() => revokeAccess(g)}>Revoke</Button></td>
                </tr>
              ))}
            </tbody>
          </table>
        </Section>
      )}

      <Section title="What agents see" description={`${plural(offered, 'tool')} offered at this address.`}>
        {!offered ? <Empty title="Nothing yet">Attach a connection and enable its tools.</Empty> : (
          <div className="divide-y border-y">
            {e.offered.map((t: any) => (
              <div key={t.name} className="flex items-baseline gap-3 py-2">
                <span className="shrink-0 font-mono text-[13px] font-medium">{t.name}</span>
                <span className="min-w-0 flex-1 truncate text-[13px] text-muted-foreground">{t.description}</span>
                <Tag>{t.connection}</Tag>
              </div>
            ))}
            {e.eval_code && (
              <div className="flex items-baseline gap-3 py-2">
                <span className="shrink-0 font-mono text-[13px] font-medium">eval_code</span>
                <span className="min-w-0 flex-1 truncate text-[13px] text-muted-foreground">Runs Python that calls the tools above.</span>
                <Tag color="purple">Code</Tag>
              </div>
            )}
          </div>
        )}
      </Section>

      <Attach endpoint={e} open={dialog === 'attach'} onClose={() => setDialog('')} />
      <IssueKey endpoint={e} open={dialog === 'key'} onClose={() => setDialog('')} />
      {dialog === 'rename' && <Rename endpoint={e} open onClose={() => setDialog('')} />}
    </Page>
  );
}
