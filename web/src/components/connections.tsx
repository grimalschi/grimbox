// What a box is connected to: slots of other boxes, each with the values that its server needs. What may be done with a
// slot is said by its box; here the box is connected and the values are entered.
import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { Link } from 'react-router';
import { KeyRound, LogIn, Pencil, Play, Plus, RotateCw, SquareTerminal, Trash2, Wrench, X } from 'lucide-react';
import { run, useOp } from '@/lib/api.ts';
import { plural } from '@/lib/format.ts';
import { cn } from '@/lib/utils.ts';
import { useConfirm } from '@/components/confirm.tsx';
import { Copyable, Field, SecretInput } from '@/components/fields.tsx';
import { FormOfCalls, type Form } from '@/components/json.tsx';
import { Empty, Loading, Note, Section } from '@/components/page.tsx';
import { ContainerTerminal, STARTING } from '@/components/terminal.tsx';
import { RunState, Tag } from '@/components/tag.tsx';
import { Button } from '@/components/ui/button.tsx';
import { Checkbox } from '@/components/ui/checkbox.tsx';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog.tsx';
import { Input } from '@/components/ui/input.tsx';
import { Sheet, SheetContent, SheetDescription, SheetTitle } from '@/components/ui/sheet.tsx';
import { Textarea } from '@/components/ui/textarea.tsx';

type ValueField = { name: string; description: string; secret: boolean; port: number | null };
type SlotTool = { name: string; approval: boolean; limit: string | null; input: Record<string, unknown> | null; problem: string | null; description: string | null };
export type Standing = { id: number; name: string; state: string; error: string | null; signin_needed: boolean; signed_in: boolean; values: Record<string, string>; missing: string[] };
type Named = { id: number; name: string };
// One that is not offered any more has no title.
export type OtherSlot = { id: number; name: string; title: string | null; box: Named };
export type Slot = {
  id: number; name: string; box: Named | null; title: string; description: string; ephemeral: boolean; behind: string; kind: 'server' | 'remote' | 'claude' | 'program' | 'hub';
  session: boolean; oauth: boolean; signin: boolean; fields: ValueField[]; tools: SlotTool[];
  // It gives advice about approvals; who does so about the calls of this one, and about which slots this one does.
  for_approvals: boolean; advisers: OtherSlot[]; advises: OtherSlot[];
};
type Allowed = { id: number; tool: string } & ({ limit: string } | Form & { why: string });
// Of a slot that is not offered any more only its name is known.
export type Used = Standing & { slot: Slot | { id: number; name: string; box: Named; title: null }; allowed: Allowed[] };

// ---------- values ----------

function Values({ fields, values, onChange, reveal }: { fields: ValueField[]; values: Record<string, string>; onChange: (values: Record<string, string>) => void; reveal?: (name: string) => Promise<{ value: string } | undefined> }) {
  const set = (name: string) => (value: string) => onChange({ ...values, [name]: value });
  return fields.map((f) => (
    <Field
      key={f.name}
      label={<><span className="font-mono text-[12.5px]">{f.name}</span>{f.secret && <Tag color="yellow">Secret</Tag>}</>}
      hint={[f.description, f.port && `An address, as the hub reaches it. Without a port it is ${f.port}.`].filter(Boolean).join(' ')}
    >
      {f.secret
        ? <SecretInput name={`value-${f.name}`} value={values[f.name] ?? ''} onChange={set(f.name)} reveal={reveal && (() => reveal(f.name))} />
        : <Input name={`value-${f.name}`} className="font-mono text-[13px]" autoComplete="off" placeholder={f.port ? `db.example.com:${f.port}` : undefined} value={values[f.name] ?? ''} onChange={(e) => set(f.name)(e.target.value)} />}
    </Field>
  ));
}

export function Dialogue({ title, description, action, isBusy, canSubmit = true, onSubmit, onClose, children }: {
  title: ReactNode; description: ReactNode; action: string; isBusy: boolean; canSubmit?: boolean; onSubmit: () => void; onClose: () => void; children: ReactNode;
}) {
  const submit = (e: FormEvent) => { e.preventDefault(); onSubmit(); };
  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent className="max-h-[92vh] overflow-y-auto sm:max-w-[560px]">
        <form onSubmit={submit} className="flex min-w-0 flex-col gap-4">
          <DialogHeader>
            <DialogTitle>{title}</DialogTitle>
            <DialogDescription>{description}</DialogDescription>
          </DialogHeader>
          {children}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>Cancel</Button>
            <Button type="submit" disabled={isBusy || !canSubmit}>{isBusy ? 'Starting…' : action}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

// How the box finds the tools.
const NameField = ({ name, placeholder, onName }: { name: string; placeholder?: string; onName: (name: string) => void }) => (
  <Field label="Name" hint={<>Claude finds the tools as <code>mcp__{name || placeholder}__…</code></>}>
    <Input name="connection-name" required={!placeholder} className="font-mono text-[13px]" placeholder={placeholder} value={name} onChange={(e) => onName(e.target.value.trim())} />
  </Field>
);

// ---------- connecting ----------

function Connect({ box, onClose }: { box: Named; onClose: () => void }) {
  // One that gives advice about approvals is for no box.
  const slots = useOp<Slot[]>('slot_list').data?.filter((s) => !s.for_approvals);
  const [slot, setSlot] = useState<Slot>();
  const [name, setName] = useState('');
  const [values, setValues] = useState<Record<string, string>>({});
  const [isBusy, setBusy] = useState(false);
  const connect = async () => {
    setBusy(true);
    const made = await run<{ error: string | null }>('slot_connect', { box_id: box.id, slot_id: slot!.id, values, ...(name && { name }) });
    setBusy(false);
    if (made) onClose();
  };
  return (
    <Dialogue
      title={`Connect ${box.name}`} action="Connect" isBusy={isBusy} canSubmit={!!slot} onSubmit={connect} onClose={onClose}
      description="Claude in the box gets the tools of the slot. What may be done with them is said by the slot; you enter the values that are needed, and no box sees them."
    >
      {!slots ? <Loading /> : (
        <div className="-mx-1 flex max-h-72 flex-col gap-px overflow-y-auto px-1" role="radiogroup" aria-label="Slot" data-testid="slots-to-choose">
          {slots.length === 1 && <p className="px-1.5 pb-2 text-[13px] text-muted-foreground">No box offers anything yet. Tell one in a chat what others should be able to have of it: it writes that into its file <code>box.yaml</code> and publishes it.</p>}
          {slots.map((s) => (
            <button
              key={s.id} type="button" role="radio" aria-checked={slot?.id === s.id} onClick={() => { setSlot(s); setValues({}); }}
              className={cn('rounded-md px-2.5 py-2 text-left transition-colors hover:bg-accent', slot?.id === s.id && 'bg-[#e7f3f8] hover:bg-[#e7f3f8]')}
            >
              <div className="flex items-baseline gap-2"><span className="font-medium">{s.title}</span><span className="truncate text-[12.5px] text-muted-foreground">{s.box?.name}</span></div>
              <div className="line-clamp-2 text-[12.5px] leading-snug text-muted-foreground">{s.description || s.tools.map((t) => t.name).join(', ')}</div>
            </button>
          ))}
        </div>
      )}
      {slot && (
        <>
          {slot.kind === 'remote' && <p className="text-[13px] text-muted-foreground">Its server is at <code className="wrap-anywhere">{slot.behind}</code>.</p>}
          <Values fields={slot.fields} values={values} onChange={setValues} />
          {slot.oauth && <p className="text-[13px] text-muted-foreground">You sign in to the remote server once it is connected.</p>}
          {slot.signin && <p className="text-[13px] text-muted-foreground">You sign in through a terminal once it is connected.</p>}
          {slot.kind === 'hub' && <p className="text-[13px] text-muted-foreground">At first it can only look. What else it may do you choose afterwards.</p>}
          <NameField name={name} placeholder={slot.name} onName={setName} />
        </>
      )}
    </Dialogue>
  );
}

function Change({ connection: { id, name, slot, values: stored }, onClose }: { connection: Used; onClose: () => void }) {
  const [values, setValues] = useState(stored);
  const [called, setCalled] = useState(name);
  const [isBusy, setBusy] = useState(false);
  const fields = 'fields' in slot ? slot.fields : [];
  const save = async () => {
    setBusy(true);
    const saved = await run('connection_update', { id, name: called, values: Object.fromEntries(fields.map((f) => [f.name, values[f.name] ?? ''])) });
    setBusy(false);
    if (saved) onClose();
  };
  return (
    <Dialogue title={slot.title ?? slot.name} description={slot.box ? `Of ${slot.box.name}.${fields.length ? ' Its server starts again with what you change.' : ''}` : 'The hub itself.'} action="Save" isBusy={isBusy} onSubmit={save} onClose={onClose}>
      {'kind' in slot && slot.kind === 'remote' && <p className="text-[13px] text-muted-foreground">Its server is at <code className="wrap-anywhere">{slot.behind}</code>.</p>}
      <Values fields={fields} values={values} onChange={setValues} reveal={(field) => run('secret_show', { kind: 'connection_value', id, name: field })} />
      <NameField name={called} onName={setCalled} />
    </Dialogue>
  );
}

// ---------- what a connection has: its tools and what its server printed ----------

type Tool = { name: string; description: string; session: boolean; input: any; approval: boolean; limit: string };
type Operation = { name: string; description: string; on: boolean; approval: boolean };

// Calls a tool as whoever is connected would, to see whether it works.
function Try({ id, tool }: { id: number; tool: Tool }) {
  const fields = Object.keys(tool.input?.properties ?? {});
  const [text, setText] = useState(tool.session ? '{\n  "step": "start"\n}' : `{${fields.map((name) => `\n  "${name}": ${JSON.stringify(tool.input.properties[name].default ?? '')}`).join(',')}${fields.length ? '\n' : ''}}`);
  const [answer, setAnswer] = useState<{ is_error: boolean; answer: unknown }>();
  const [isBusy, setBusy] = useState(false);
  let given: unknown;
  try { given = JSON.parse(text); } catch { /* shown by the button */ }
  const call = async () => {
    setBusy(true);
    setAnswer(await run('connection_call', { id, tool: tool.name, arguments: given }, undefined, 'journal_read'));
    setBusy(false);
  };
  return (
    <div className="mt-2 flex flex-col gap-2">
      <Textarea name="try-arguments" aria-label="Arguments" className="font-mono text-[12.5px]" value={text} onChange={(e) => setText(e.target.value)} />
      <div className="flex items-center gap-2">
        <Button type="button" size="sm" disabled={isBusy || typeof given !== 'object'} onClick={call}><Play />{isBusy ? 'Calling…' : 'Call'}</Button>
        {tool.approval && <span className="text-[12.5px] text-muted-foreground">It waits until you approve it.</span>}
      </div>
      {answer && <pre data-testid="try-answer" className={cn('max-h-80 overflow-auto rounded-lg bg-muted p-3 text-xs leading-relaxed whitespace-pre-wrap wrap-anywhere', answer.is_error && 'text-destructive')}>{typeof answer.answer === 'string' ? answer.answer : JSON.stringify(answer.answer, null, 2)}</pre>}
    </div>
  );
}

function Tools({ connection, onClose }: { connection: Used; onClose: () => void }) {
  const { data } = useOp<{ tools: Tool[]; others: string[]; output: string }>('connection_get', { id: connection.id }, { every: 5000 });
  const [tried, setTried] = useState<string>();
  const { tools, others = [] } = data ?? {};
  return (
    <Sheet open onOpenChange={(open) => { if (!open) onClose(); }}>
      <SheetContent className="overflow-y-auto p-6 data-[side=right]:w-[680px] data-[side=right]:max-w-[94vw] data-[side=right]:sm:max-w-[680px]">
        <SheetTitle className="pr-8 text-lg font-semibold">{connection.slot.title ?? connection.slot.name}</SheetTitle>
        <SheetDescription className="text-[13px]">The tools that this slot shows{others.length > 0 && `. Its server has ${plural(others.length, 'other')} that it does not show`}.</SheetDescription>
        {!tools ? <Loading /> : !tools.length ? <Note kind="warn">It shows none at the moment.{connection.error ? ' Its server does not start.' : ''}</Note> : (
          <ul className="divide-y border-y" data-testid="connection-tools">
            {tools.map((t) => (
              <li key={t.name} className="py-3" data-tool={t.name}>
                <div className="flex items-center gap-2">
                  <span className="font-mono text-[13px] font-medium">{t.name}</span>
                  {t.approval && <Tag color="orange">Approval</Tag>}
                  <Tag title="More calls wait until you let them through.">{t.limit}</Tag>
                  <Button type="button" size="xs" variant="ghost" className="ml-auto text-muted-foreground" onClick={() => setTried(tried === t.name ? undefined : t.name)}>{tried === t.name ? 'Close' : 'Try it'}</Button>
                </div>
                {t.description && <p className="mt-0.5 text-[13px] leading-snug whitespace-pre-wrap text-muted-foreground">{t.description}</p>}
                {tried === t.name && <Try id={connection.id} tool={t} />}
              </li>
            ))}
          </ul>
        )}
        {data?.output && (
          <div>
            <h3 className="mb-2 text-[13px] font-medium">What its server printed</h3>
            <pre data-testid="connection-output" className="max-h-96 overflow-auto rounded-lg bg-[#2b2a27] p-4 text-[12.5px] leading-relaxed whitespace-pre-wrap text-[#e9e9e7]">{data.output}</pre>
          </div>
        )}
      </SheetContent>
    </Sheet>
  );
}

// Of the hub itself the admin says what is shown, because there is no box that could say it.
function Operations({ connection: { id }, onClose }: { connection: Used; onClose: () => void }) {
  const { data } = useOp<{ operations: Operation[] }>('connection_get', { id });
  const [chosen, setChosen] = useState<Record<string, { on: boolean; approval: boolean }>>();
  const [isBusy, setBusy] = useState(false);
  useEffect(() => { if (data && !chosen) setChosen(Object.fromEntries(data.operations.map((t) => [t.name, { on: t.on, approval: t.approval }]))); }, [data]);
  const set = (name: string, patch: object) => setChosen({ ...chosen, [name]: { ...chosen![name], ...patch } });
  const save = async () => {
    setBusy(true);
    const names = (what: 'on' | 'approval') => Object.keys(chosen!).filter((name) => chosen![name][what]);
    const saved = await run('connection_operations_set', { id, on: names('on'), approval: names('approval') });
    setBusy(false);
    if (saved) onClose();
  };
  return (
    <Dialogue title="What it may do in the hub" description="A box that may change the hub can do whatever you can: connect boxes to any slot, show secrets, decide about approvals." action="Save" isBusy={isBusy} canSubmit={!!chosen} onSubmit={save} onClose={onClose}>
      {!chosen ? <Loading /> : (
        <div className="grid max-h-[56vh] grid-cols-[minmax(0,1fr)_auto_auto] gap-x-5 gap-y-1.5 overflow-y-auto pr-2 text-[13px]" data-testid="operations">
          <span /><span className="text-muted-foreground">Shown</span><span className="text-muted-foreground">Approval</span>
          {data!.operations.map((t) => (
            <div key={t.name} className="contents">
              <span className="truncate font-mono text-[12.5px]" title={t.description}>{t.name}</span>
              <Checkbox name={`on-${t.name}`} aria-label={`Show ${t.name}`} className="justify-self-center" checked={chosen[t.name]?.on} onCheckedChange={(on) => set(t.name, { on: !!on })} />
              <Checkbox name={`approval-${t.name}`} aria-label={`Approval for ${t.name}`} className="justify-self-center" disabled={!chosen[t.name]?.on} checked={chosen[t.name]?.approval} onCheckedChange={(on) => set(t.name, { approval: !!on })} />
            </div>
          ))}
        </div>
      )}
    </Dialogue>
  );
}

// ---------- signing in ----------

function Client({ connection: { id }, onClose }: { connection: Used; onClose: () => void }) {
  const { data } = useOp<{ oauth_client: { client_id: string; has_secret: boolean } | null; oauth_redirect_url: string }>('connection_get', { id });
  const [client, setClient] = useState<{ client_id: string; client_secret: string }>();
  const [isBusy, setBusy] = useState(false);
  useEffect(() => { if (data && !client) setClient({ client_id: data.oauth_client?.client_id ?? '', client_secret: data.oauth_client?.has_secret ? '********' : '' }); }, [data]);
  const save = async () => {
    setBusy(true);
    const saved = await run('connection_oauth_client_set', { id, ...client! });
    setBusy(false);
    if (saved) onClose();
  };
  return (
    <Dialogue title="OAuth client" description="For a server that does not let the hub register itself. Leave it empty for all others." action="Save" isBusy={isBusy} canSubmit={!!client} onSubmit={save} onClose={onClose}>
      {!client ? <Loading /> : (
        <>
          <Field label="Where the server sends you back" group><Copyable text={data!.oauth_redirect_url} /></Field>
          <Field label="Client identifier"><Input name="client-id" className="font-mono text-[13px]" value={client.client_id} onChange={(e) => setClient({ ...client, client_id: e.target.value })} /></Field>
          <Field label="Client secret"><SecretInput name="client-secret" value={client.client_secret} onChange={(client_secret) => setClient({ ...client, client_secret })} reveal={() => run('secret_show', { kind: 'connection_client_secret', id })} /></Field>
        </>
      )}
    </Dialogue>
  );
}

function SignIn({ connection: { id, slot }, onClose }: { connection: Used; onClose: () => void }) {
  const [status, setStatus] = useState(STARTING);
  const close = async () => { onClose(); await run('connection_restart', { id }); };
  return (
    <Dialog open onOpenChange={(open) => { if (!open) void close(); }}>
      <DialogContent className="sm:max-w-[860px]">
        <DialogHeader>
          <DialogTitle>Sign in: {slot.title ?? slot.name}</DialogTitle>
          <DialogDescription>{status.message}</DialogDescription>
        </DialogHeader>
        <ContainerTerminal operations="signin" owner={{ connection_id: id }} onStatus={setStatus} className="h-[420px] rounded-lg" />
        <DialogFooter><Button type="button" onClick={close}>Done</Button></DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// ---------- the list ----------

type Doing = { what: 'change' | 'tools' | 'client' | 'signin'; connection: Used };
const isServer = ({ slot }: Used) => 'kind' in slot && (slot.kind === 'server' || slot.kind === 'remote');

// What was allowed for good when the box asked: more calls of a tool, or calls of one form without approval.
function Allowance({ it }: { it: Allowed }) {
  return (
    <div className="mt-2 flex max-w-[560px] flex-col gap-1.5" data-allowed={it.tool}>
      <div className="flex items-center gap-2 text-[13px]">
        <span className="min-w-0 truncate font-mono text-[12.5px] font-medium">{it.tool}</span>
        <span className="shrink-0 text-muted-foreground" title={'form' in it ? it.why : undefined}>{'form' in it ? 'without asking' : it.limit}</span>
        <Button type="button" size="icon-xs" variant="ghost" className="text-muted-foreground" title="Ask again from now on" aria-label={`Ask again about ${it.tool}`} onClick={() => run('allowance_remove', { id: it.id }, 'You are asked again')}><X /></Button>
      </div>
      {'form' in it && <FormOfCalls {...it} className="max-h-72" />}
    </div>
  );
}

export function Connections({ box, connections }: { box: Named; connections: Used[] }) {
  const [isConnecting, setConnecting] = useState(false);
  const [doing, setDoing] = useState<Doing>();
  const [starting, setStarting] = useState<number>();
  const confirm = useConfirm();
  const restart = async (id: number) => { setStarting(id); await run('connection_restart', { id }); setStarting(undefined); };
  const authorize = async (id: number) => {
    const r = await run<{ authorization_url: string }>('connection_oauth_start', { id });
    if (r) window.location.href = r.authorization_url;
  };
  const remove = async ({ id, name }: Used) => {
    if (await confirm({ title: `Remove the connection ${name}?`, description: `${box.name} loses these tools. The values and the data of the connection are deleted.`, action: 'Remove' })) await run('connection_remove', { id }, 'Connection removed');
  };
  const act = (what: Doing['what'], connection: Used) => () => setDoing({ what, connection });
  const done = () => setDoing(undefined);
  return (
    <Section title="What it uses" description="What the box has of others: each is one slot, with values that no box sees." actions={<Button type="button" size="sm" variant="outline" onClick={() => setConnecting(true)}><Plus />Connect</Button>}>
      {connections.length > 0 ? (
        <ul className="divide-y border-y" data-testid="connections">
          {connections.map((c) => {
            const slot = 'kind' in c.slot ? c.slot : undefined;
            const small = (label: string, title: string, icon: ReactNode, onClick: () => void, disabled = false) => <Button type="button" size="icon-sm" variant="ghost" className="text-muted-foreground" title={title} aria-label={`${label} ${c.name}`} disabled={disabled} onClick={onClick}>{icon}</Button>;
            return (
              <li key={c.id} data-connection={c.name} className="flex items-start gap-2 py-2.5 pl-1">
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-x-2">
                    <span className="font-medium">{c.slot.title ?? c.slot.name}</span>
                    {c.slot.box && <Link to={`/boxes/${c.slot.box.id}/connections`} className="text-[13px] text-muted-foreground hover:underline">{c.slot.box.name}</Link>}
                    {!slot ? <Tag color="orange">Not offered any more</Tag> : isServer(c) && <RunState state={c.state} error={c.error} signinNeeded={c.signin_needed} />}
                  </div>
                  <div className="truncate font-mono text-xs leading-5 text-muted-foreground">
                    {c.name}{slot && slot.tools.length > 0 && ` · ${slot.tools.filter((t) => !t.problem).map((t) => t.name).join(', ')}`}
                  </div>
                  {c.missing.length > 0 && <p className="mt-1 text-[13px] text-destructive">{c.missing.join(', ')} {c.missing.length > 1 ? 'are' : 'is'} missing.</p>}
                  {c.error && !c.signin_needed && !c.missing.length && <pre className="mt-1 max-h-40 overflow-auto text-xs whitespace-pre-wrap text-destructive" data-testid="connection-error">{c.error}</pre>}
                  {c.allowed.map((it) => <Allowance key={it.id} it={it} />)}
                </div>
                {slot?.kind === 'remote' && (c.signin_needed || slot.oauth) && <Button type="button" size="sm" variant={c.signin_needed || !c.signed_in ? 'default' : 'ghost'} onClick={() => authorize(c.id)}><LogIn />{c.signed_in && !c.signin_needed ? 'Sign in again' : 'Sign in'}</Button>}
                {slot?.signin && <Button type="button" size="sm" variant="outline" onClick={act('signin', c)}><SquareTerminal />Sign in</Button>}
                {slot?.kind === 'hub' ? small('What it may do:', 'What it may do', <Wrench />, act('tools', c)) : slot && small('Tools of', 'Tools', <Wrench />, act('tools', c))}
                {slot?.kind === 'remote' && (slot.oauth || c.signin_needed) && small('OAuth client of', 'OAuth client', <KeyRound />, act('client', c))}
                {isServer(c) && c.error && small('Start again', 'Start its server again', <RotateCw className={cn(starting === c.id && 'animate-spin')} />, () => restart(c.id), starting === c.id)}
                {small('Change', 'Change', <Pencil />, act('change', c))}
                {small('Remove', 'Remove', <Trash2 />, () => remove(c))}
              </li>
            );
          })}
        </ul>
      ) : <Empty title="Nothing yet">Connect the box to what another box offers.</Empty>}
      {isConnecting && <Connect box={box} onClose={() => setConnecting(false)} />}
      {doing?.what === 'change' && <Change connection={doing.connection} onClose={done} />}
      {doing?.what === 'tools' && (doing.connection.slot.box ? <Tools connection={doing.connection} onClose={done} /> : <Operations connection={doing.connection} onClose={done} />)}
      {doing?.what === 'client' && <Client connection={doing.connection} onClose={done} />}
      {doing?.what === 'signin' && <SignIn connection={doing.connection} onClose={done} />}
    </Section>
  );
}
