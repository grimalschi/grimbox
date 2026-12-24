// The page of one connection: what it is, its tools with their rules, and its values.
import { useEffect, useState, type FormEvent } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { Bot, Cable, ChevronRight, CopyPlus, Ellipsis, Folder, Pencil, RotateCw, Server, ShieldCheck, SquareTerminal, Trash2, Waypoints } from 'lucide-react';
import { run, useOp } from '@/lib/api.ts';
import { periodText } from '@/lib/format.ts';
import { cn } from '@/lib/utils.ts';
import { Button } from '@/components/ui/button.tsx';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog.tsx';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu.tsx';
import { Input } from '@/components/ui/input.tsx';
import { Checkbox } from '@/components/ui/checkbox.tsx';
import { Switch } from '@/components/ui/switch.tsx';
import { useConfirm } from '@/components/confirm.tsx';
import { Choice, Copyable, Field, SecretInput } from '@/components/fields.tsx';
import { Empty, Loading, Note, Page, Properties, Property, Section, table } from '@/components/page.tsx';
import { Sites } from '@/components/service-form.tsx';
import { KindTag, RunState, Status, Tag } from '@/components/tag.tsx';
import { ContainerTerminal, STARTING } from '@/components/terminal.tsx';
import { ToolPanel } from '@/pages/tool-panel.tsx';

export const toReview = (t: any) => !t.missing && (!t.confirmed || !!t.pending);

// What sets a tool apart from an ordinary one: it is new, it changed, or its server no longer reports it.
export function ToolState({ t }: { t: any }) {
  if (t.missing) return <Tag>Missing</Tag>;
  if (!t.confirmed) return <Tag color="blue">New</Tag>;
  if (t.pending) return <Tag color="orange">Changed</Tag>;
  return null;
}

// What a tool of a hosted agent has of the agent (HA-26). The words of its file would be mistaken here:
// a tool that only reads the agent can still move money.
export const STATE: Record<string, string> = {
  none: 'It works in a container of its own that has nothing of the agent but its folder tools. Nothing stays.',
  read: 'It works in a copy of the agent, with its files, memory and sign-ins. The copy is thrown away afterwards.',
  write: 'It works in the agent itself, one call after the other. What it changes there stays.',
};
export function AgentToolTags({ t }: { t: any }) {
  const { agent } = t.pending ?? t.definition;
  if (!agent) return null;
  return (
    <>
      {agent.session && <Tag color="blue" title="Every answer of the agent says which steps are possible next.">Session</Tag>}
      {agent.state === 'none' && <Tag title={STATE.none}>Without the agent</Tag>}
      {agent.state === 'write' && <Tag color="orange" title={STATE.write}>Changes the agent</Tag>}
    </>
  );
}

export function RuleTags({ t }: { t: any }) {
  return (
    <>
      {(t.approval || t.definition.agent?.approval) && <Tag color="orange">Approval</Tag>}
      {t.rate_count && <Tag>{t.rate_count} per {periodText(t.rate_period_s)}</Tag>}
      {t.rule_schema && <Tag color="purple">Schema</Tag>}
      {t.rule_code && <Tag color="purple">Code</Tag>}
    </>
  );
}

function Tools({ c, open }: { c: any; open: (name: string) => void }) {
  const waiting = c.tools.filter(toReview).length;
  const reported = c.tools.filter((t: any) => !t.missing);
  const enabled = reported.filter((t: any) => t.enabled).length;
  const all = { connection_id: c.id };
  return (
    <Section
      title="Tools"
      description={`${enabled} of ${reported.length} enabled. Agents see a tool once its definition is confirmed and it is enabled.`}
      actions={c.tools.length > 0 && (
        <>
          {waiting > 0 && <Button size="sm" onClick={() => run('tool_confirm', { ...all, review: c.review }, 'All definitions confirmed')}>Confirm all ({waiting})</Button>}
          <Button size="sm" variant="outline" onClick={() => run('tool_enable', all, 'Confirmed tools enabled')}>Enable all</Button>
          <Button size="sm" variant="outline" onClick={() => run('tool_disable', all, 'All tools disabled')}>Disable all</Button>
        </>
      )}
    >
      {!c.tools.length ? (
        <Empty title="No tools yet">{c.error ? 'The tools are read once the server starts.' : 'This server reports no tools.'}</Empty>
      ) : (
        <table className={table.wrap}>
          <tbody>
            {c.tools.map((t: any) => (
              <tr key={t.id} data-tool={t.name} className={cn(table.row, 'cursor-pointer first:border-t', t.missing && 'opacity-55')} onClick={() => open(t.name)}>
                <td className="w-11 py-2.5 pr-1 pl-1 align-middle" onClick={(e) => e.stopPropagation()}>
                  <Switch
                    size="sm"
                    aria-label={`Enable ${t.name}`}
                    checked={t.enabled}
                    disabled={!t.confirmed || t.missing}
                    onCheckedChange={(on) => run(on ? 'tool_enable' : 'tool_disable', { ...all, names: [t.name] }, on ? `${t.name} enabled` : `${t.name} disabled`)}
                  />
                </td>
                <td className="max-w-0 py-2.5 pr-3 align-middle">
                  <div className="flex items-center gap-2">
                    <span className="truncate font-mono text-[13px] font-medium">{t.name}</span>
                    <AgentToolTags t={t} />
                    <ToolState t={t} />
                    <RuleTags t={t} />
                  </div>
                  {t.definition.description && <div className="mt-0.5 truncate text-[13px] text-muted-foreground">{t.definition.description}</div>}
                </td>
                <td className="w-8 py-2.5 pr-1 text-right align-middle"><ChevronRight className="ml-auto size-4 text-faint transition-colors group-hover/row:text-muted-foreground" /></td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </Section>
  );
}

function Values({ c }: { c: any }) {
  const [values, setValues] = useState<Record<string, string>>(c.values);
  useEffect(() => { setValues(c.values); }, [c.id]);
  const save = (e: FormEvent) => {
    e.preventDefault();
    run('connection_update', { id: c.id, values }, 'Saved');
  };
  return (
    <Section title="Values" description="Secrets are never shown to agents. Saving changed values stops the running server; the next call starts it with them.">
      <form onSubmit={save} className="flex max-w-[560px] flex-col gap-4">
        {c.fields.map((f: any) => (
          <Field
            key={f.name}
            label={<><span className="font-mono text-[12.5px]">{f.name}</span>{f.required && <span className="text-destructive">*</span>}{f.secret && <Tag color="yellow">Secret</Tag>}</>}
            hint={f.description}
          >
            {f.secret ? (
              <SecretInput name={`value-${f.name}`} value={values[f.name] ?? ''} placeholder={f.default ? `Default: ${f.default}` : ''}
                onChange={(v) => setValues({ ...values, [f.name]: v })}
                reveal={() => run('secret_show', { kind: 'connection_value', id: c.id, name: f.name })} />
            ) : (
              <Input name={`value-${f.name}`} className="font-mono text-[13px]" value={values[f.name] ?? ''} placeholder={f.default ? `Default: ${f.default}` : ''}
                onChange={(e) => setValues({ ...values, [f.name]: e.target.value })} />
            )}
          </Field>
        ))}
        {!c.fields.length && <p className="text-[13px] text-muted-foreground">This server declares no fields.</p>}
        <div><Button type="submit">Save values</Button></div>
      </form>
    </Section>
  );
}

function ReachedSites({ c }: { c: any }) {
  const [rules, setRules] = useState({ sites: c.sites, sites_approval: c.sites_approval });
  useEffect(() => { setRules({ sites: c.sites, sites_approval: c.sites_approval }); }, [c.id]);
  const save = (e: FormEvent) => {
    e.preventDefault();
    run('connection_update', { id: c.id, ...rules }, 'Saved');
  };
  return (
    <form onSubmit={save} className="mt-11">
      <Sites rules={rules} stored={c.sites} onChange={(patch) => setRules({ ...rules, ...patch })}>
        <p className="text-[12.5px] text-muted-foreground">The approval function of the connection receives these requests as well.</p>
      </Sites>
      <Button type="submit" className="mt-4">Save sites</Button>
    </form>
  );
}

// Asks for a name: for the connection itself, or for one that is made like it.
function Naming({ c, isCopy, onClose }: { c: any; isCopy: boolean; onClose: () => void }) {
  const others = useOp<any[]>('connection_list').data ?? [];
  const [given, setName] = useState<string>();
  const navigate = useNavigate();
  const base = c.name.replace(/_\d+$/, '');
  let free = 2;
  while (others.some((o) => o.name === `${base}_${free}`)) free++;
  const name = given ?? (isCopy ? `${base}_${free}` : c.name);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!isCopy) return void ((await run('connection_update', { id: c.id, name }, 'Connection renamed')) && onClose());
    const created = await run<{ id: number }>('connection_duplicate', { id: c.id, name }, 'Connection duplicated');
    if (created) navigate(`/connections/${created.id}`);
  };
  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent>
        <form onSubmit={submit} className="flex flex-col gap-4">
          <DialogHeader>
            <DialogTitle>{isCopy ? 'Duplicate the connection' : 'Rename the connection'}</DialogTitle>
            <DialogDescription>
              {isCopy
                ? 'The new one has the same values, sites, enabled tools and rules. Its data folder is empty, so a sign-in to the service is not taken over. It is in no endpoint yet.'
                : 'Endpoints keep their prefixes, so agents see its tools under the same names.'}
            </DialogDescription>
          </DialogHeader>
          <Field label="Name" hint="Letters, digits, _ and -.">
            <Input name="name" autoFocus required className="font-mono text-[13px]" value={name} onChange={(e) => setName(e.target.value.trim())} />
          </Field>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>Cancel</Button>
            <Button type="submit">{isCopy ? 'Duplicate' : 'Rename'}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

// OAuth towards a remote server: the admin signs in in this browser; the hub keeps and renews the access.
function RemoteSignIn({ c }: { c: any }) {
  const [clientId, setClientId] = useState<string>(c.oauth.client_id);
  const [clientSecret, setClientSecret] = useState<string>(c.oauth.client_secret);
  const [manual, setManual] = useState(!!c.oauth.client_id);
  const signIn = async () => {
    const r = await run<{ authorization_url: string }>('connection_oauth_start', { id: c.id });
    if (r) window.location.href = r.authorization_url;
  };
  const saveClient = (e: FormEvent) => {
    e.preventDefault();
    run('connection_oauth_client_set', { id: c.id, client_id: clientId, client_secret: clientSecret }, 'Client saved');
  };
  return (
    <Section
      title="Sign-in to the remote server"
      description={c.oauth.needed ? 'The remote server requires OAuth sign-in. You sign in in this browser; the hub keeps the tokens with this connection and renews them.'
        : c.oauth.signed_in ? 'Signed in with OAuth. The hub renews access by itself.' : 'If the remote server requires OAuth, sign in here.'}
      actions={(
        <>
          {c.oauth.signed_in && !c.oauth.needed && <Status color="green">Signed in</Status>}
          <Button size="sm" variant={c.oauth.needed ? 'default' : 'outline'} onClick={signIn}>{c.oauth.signed_in ? 'Sign in again' : 'Sign in'}</Button>
        </>
      )}
    >
      <label className="flex items-center gap-2.5 text-[13px]">
        <Checkbox checked={manual} onCheckedChange={(v) => setManual(!!v)} />
        The authorization server does not allow automatic registration: use a client I registered myself
      </label>
      {manual && (
        <form onSubmit={saveClient} className="mt-4 flex max-w-[720px] flex-col gap-4">
          <div className="grid grid-cols-2 gap-4">
            <Field label="Client ID"><Input className="font-mono text-[13px]" value={clientId} onChange={(e) => setClientId(e.target.value)} /></Field>
            <Field label="Client secret, if any">
              <SecretInput value={clientSecret} onChange={setClientSecret} reveal={() => run('secret_show', { kind: 'connection_oauth_client_secret', id: c.id })} />
            </Field>
          </div>
          <p className="text-[12.5px] text-muted-foreground">Register the redirect address <code className="rounded-[4px] bg-muted px-1 py-px">{c.oauth.redirect_url}</code> with the authorization server.</p>
          <div><Button type="submit" variant="outline">Save client</Button></div>
        </form>
      )}
    </Section>
  );
}

// The sign-in command of the server, which a person answers.
function SignInTerminal({ id, onEnd }: { id: number; onEnd: () => void }) {
  const [status, setStatus] = useState(STARTING);
  return (
    <div>
      <div className="mb-2 flex items-center justify-between gap-3">
        <div className="text-[13px] whitespace-pre-wrap text-muted-foreground" data-testid="terminal-status">{status.message}</div>
        <Button size="sm" variant="outline" onClick={onEnd}>{status.state === 'ended' ? 'Close' : 'Stop and close'}</Button>
      </div>
      <ContainerTerminal operations="signin" owner={{ connection_id: id }} onStatus={setStatus} className="h-[380px] rounded-lg" />
    </div>
  );
}

export function ConnectionPage() {
  const id = Number(useParams().id);
  const { data: c, error } = useOp<any>('connection_get', { id }, { every: 5000 });
  const { data: functions } = useOp<any[]>('function_list');
  const [tool, setTool] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [terminal, setTerminal] = useState(false);
  const [naming, setNaming] = useState<'rename' | 'duplicate'>();
  const confirm = useConfirm();
  const navigate = useNavigate();
  const crumbs = [{ label: 'Connections', to: '/connections' }, { label: c?.name ?? '…' }];
  if (error) return <Page crumbs={crumbs} title="Connection"><Note kind="bad">{error.message}</Note></Page>;
  if (!c) return <Page crumbs={crumbs} title="…"><Loading /></Page>;

  const server = c.server;
  const restart = async () => {
    setBusy(true);
    await run('connection_restart', { id });
    setBusy(false);
  };
  const remove = async () => {
    if (!(await confirm({ title: `Remove the connection ${c.name}?`, description: 'Its server is stopped and its data folder is deleted.', action: 'Remove' }))) return;
    if (await run('connection_remove', { id }, 'Connection removed')) navigate('/connections');
  };
  const approvers = [{ value: '', label: 'None' }, ...(functions ?? []).map((f) => ({ value: String(f.id), label: f.name }))];

  return (
    <Page
      crumbs={crumbs}
      title={c.name}
      badge={<RunState state={c.state} error={c.error} signinNeeded={c.signin_needed} />}
      actions={c.agent ? <Button size="sm" variant="ghost" onClick={() => setNaming('rename')}><Pencil />Rename</Button> : server && (
        <>
          <Button size="sm" variant="ghost" onClick={restart} disabled={busy}><RotateCw className={cn(busy && 'animate-spin')} />{busy ? 'Starting…' : 'Restart and read tools'}</Button>
          <DropdownMenu>
            <DropdownMenuTrigger render={<Button size="icon-sm" variant="ghost" aria-label="More" />}><Ellipsis /></DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-52">
              <DropdownMenuItem onClick={() => setNaming('rename')}><Pencil />Rename</DropdownMenuItem>
              <DropdownMenuItem onClick={() => setNaming('duplicate')}><CopyPlus />Duplicate</DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem variant="destructive" onClick={remove}><Trash2 />Remove connection</DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </>
      )}
    >
      {c.error && !c.signin_needed && (
        <div className="mb-6" data-testid="connection-error">
          <Note kind="bad" title="The server could not be started or reached." action={<Button size="sm" variant="outline" onClick={restart} disabled={busy}>Try again</Button>}>
            Correct the values and try again.
            <pre className="mt-2 max-h-56 overflow-auto text-xs whitespace-pre-wrap">{c.error}</pre>
          </Note>
        </div>
      )}

      <Properties>
        <Property icon={c.agent ? Bot : Server} label={c.agent ? 'Agent' : 'Server'}>
          {c.agent ? (
            <>
              <Link to={`/manage/agents/${c.agent.id}`} className="underline decoration-border underline-offset-4 hover:decoration-foreground/40">{c.agent.name}</Link>
              <span className="text-muted-foreground">It declares its tools itself, in its folder <code>tools</code>.</span>
            </>
          ) : server ? (
            <>
              <Link to={`/servers/${server.id}`} className="underline decoration-border underline-offset-4 hover:decoration-foreground/40">{server.name}</Link>
              <KindTag kind={server.kind} />
              <span className="truncate font-mono text-xs text-muted-foreground">{server.source}</span>
            </>
          ) : (
            <>
              <KindTag kind="hub" />
              <span className="text-muted-foreground">Its tools are the operations of the hub: what an agent may call here, it can do to the hub.</span>
            </>
          )}
        </Property>
        <Property icon={Waypoints} label="Endpoints">
          {c.endpoints.length
            ? c.endpoints.map((e: any) => <Link key={e.id} to={`/endpoints/${e.id}`}><Tag mono>{e.name}</Tag></Link>)
            : <span className="text-faint">Not in any endpoint</span>}
        </Property>
        <Property icon={ShieldCheck} label="Approval function">
          <Choice
            name="approval-function"
            size="sm"
            className="w-auto min-w-48"
            value={c.approval_function_id === null ? '' : String(c.approval_function_id)}
            options={approvers}
            onChange={(v) => run('connection_update', { id, approval_function_id: v === '' ? null : Number(v) }, 'Saved')}
          />
          <span className="text-[13px] text-muted-foreground">
            {c.approval_function_id === null ? 'Requests wait on the Approvals page.' : 'Requests wait on the Approvals page and are sent to this function.'}
          </span>
        </Property>
        {c.data_folder && <Property icon={Folder} label="Data folder"><Copyable text={c.data_folder} /></Property>}
        {!server && !c.agent && <Property icon={Cable} label="Tools"><span className="text-muted-foreground">One per operation; they need no confirmation.</span></Property>}
      </Properties>

      {c.oauth && (c.oauth.needed || c.oauth.signed_in || c.oauth.client_id || c.error) && <RemoteSignIn c={c} />}
      {server?.signin && (
        <Section title="Sign-in to the service" description="Runs the server's sign-in command in this connection's container, instead of the server. What it keeps in the connection's data stays after the server sleeps. Calls wait meanwhile.">
          {terminal
            ? <SignInTerminal id={c.id} onEnd={() => setTerminal(false)} />
            : <Button variant="outline" onClick={() => setTerminal(true)}><SquareTerminal />Open sign-in terminal</Button>}
        </Section>
      )}
      <Tools c={c} open={setTool} />
      {server && <Values c={c} />}
      {server && server.kind !== 'remote' && <ReachedSites c={c} />}
      <ToolPanel c={c} name={tool} onClose={() => setTool(null)} />
      {naming && <Naming c={c} isCopy={naming === 'duplicate'} onClose={() => setNaming(undefined)} />}
    </Page>
  );
}
