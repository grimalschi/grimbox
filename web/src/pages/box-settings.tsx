// The settings of a box: what it is made from, what it reaches, and its mail.
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Link, useLocation, useNavigate } from 'react-router';
import { Globe, Plus, RotateCw, SquareTerminal, Trash2, X } from 'lucide-react';
import { run, useOp } from '@/lib/api.ts';
import { ago, plural } from '@/lib/format.ts';
import { cn } from '@/lib/utils.ts';
import { useConfirm } from '@/components/confirm.tsx';
import { FilesEditor, ListInput } from '@/components/editors.tsx';
import { Copyable, Field, SecretInput } from '@/components/fields.tsx';
import { PartOfBox, Section } from '@/components/page.tsx';
import { Button, buttonVariants } from '@/components/ui/button.tsx';
import { Checkbox } from '@/components/ui/checkbox.tsx';
import { Input } from '@/components/ui/input.tsx';
import { useBox, type Box } from '@/pages/box.tsx';

export type Kind = 'standard' | 'browser' | 'own';
const CONTAINERS: { value: Kind; title: string; about: string }[] = [
  { value: 'standard', title: 'Standard', about: 'Debian with Node.js, Bun, Python, git and the usual commands.' },
  { value: 'browser', title: 'With a browser', about: 'The same with Google Chrome, which Claude can use and in which you sign in to sites for it.' },
  { value: 'own', title: 'Of your own', about: 'Built from a Dockerfile. With FROM standard or FROM browser it adds to one of these, and takes only the room of what it adds.' },
];
const OWN = `# FROM browser is the standard container with a browser. Any other Linux image will do as well.
FROM standard
USER root
# RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg && rm -rf /var/lib/apt/lists/*
USER agent
`;

export function ContainerChoice({ value, onChange }: { value: Kind; onChange: (value: Kind) => void }) {
  return (
    <div className="grid max-w-[820px] gap-2" role="radiogroup" aria-label="Container">
      {CONTAINERS.map(({ value: kind, title, about }) => (
        <label key={kind} className="flex cursor-pointer items-start gap-2.5 rounded-lg border px-3 py-2.5 hover:bg-secondary/50 has-checked:border-primary has-checked:bg-primary/5">
          <input type="radio" name="container" value={kind} aria-label={title} checked={value === kind} onChange={() => onChange(kind)} className="mt-[3px] accent-primary" />
          <span className="text-[13.5px] font-medium">{title}<span className="block text-[12.5px] leading-relaxed font-normal text-muted-foreground">{about}</span></span>
        </label>
      ))}
    </div>
  );
}

function Variables({ box, env, onChange }: { box: number; env: Box['env']; onChange: (env: Box['env']) => void }) {
  const set = (i: number, patch: Partial<Box['env'][number]>) => onChange(env.map((e, j) => (j === i ? { ...e, ...patch } : e)));
  return (
    <div className="flex flex-col gap-2" data-testid="env-editor">
      {env.length > 0 && (
        <div className="grid max-w-[820px] grid-cols-[220px_minmax(0,1fr)_56px_32px] items-center gap-x-2 gap-y-2">
          {['Name', 'Value', 'Secret', ''].map((h) => <div key={h} className={cn('text-[12.5px] text-muted-foreground', h === 'Secret' && 'text-center')}>{h}</div>)}
          {env.map((e, i) => (
            <div key={i} className="contents">
              <Input name={`env-name-${i}`} className="font-mono text-[13px]" placeholder="SERVICE_KEY" value={e.name} onChange={(ev) => set(i, { name: ev.target.value })} />
              {e.secret ? (
                <SecretInput name={`env-value-${i}`} value={e.value} onChange={(value) => set(i, { value })}
                  reveal={() => run('secret_show', { kind: 'box_variable', id: box, name: e.name })} />
              ) : (
                <Input name={`env-value-${i}`} className="font-mono text-[13px]" value={e.value} onChange={(ev) => set(i, { value: ev.target.value })} />
              )}
              <Checkbox name={`env-secret-${i}`} className="justify-self-center" checked={e.secret} onCheckedChange={(v) => set(i, { secret: !!v })} aria-label="Secret" />
              <Button type="button" variant="ghost" size="icon" aria-label="Remove variable" onClick={() => onChange(env.filter((_, j) => j !== i))}><X /></Button>
            </div>
          ))}
        </div>
      )}
      <div><Button type="button" variant="outline" size="sm" onClick={() => onChange([...env, { name: '', value: '', secret: false }])}><Plus />Add variable</Button></div>
    </div>
  );
}

// Which sites the box reaches, and whether the admin is asked when it wants another one. `stored` is the list as the
// hub has it.
function Sites({ rules, stored, onChange }: { rules: Pick<Box, 'sites' | 'sites_approval'>; stored: string[] | null; onChange: (patch: Partial<Box>) => void }) {
  // A site that is allowed always while the form is open comes into it, so that saving does not take it off again.
  const before = useRef(stored);
  useEffect(() => {
    const written = rules.sites?.map((site) => site.toLowerCase().replace(/^https?:\/\/|\/$/g, ''));
    const added = (stored ?? []).filter((site) => !before.current?.includes(site) && !written?.includes(site));
    before.current = stored;
    if (rules.sites && added.length) onChange({ sites: [...rules.sites, ...added] });
  }, [stored]);
  return (
    <Section title="Sites" description="Without a list the box reaches everything: the internet, this machine and its network. With one it reaches the sites on the list and nothing else.">
      <div className="flex max-w-[720px] flex-col gap-4">
        <label className="flex w-fit items-center gap-2.5 text-[13px]">
          <Checkbox name="sites-listed" checked={rules.sites !== null} onCheckedChange={(on) => onChange({ sites: on ? [] : null })} />
          Only the sites on a list
        </label>
        {rules.sites && (
          <>
            <Field label="Sites" hint={<>One in each line: <code>example.com</code>, <code>*.example.com</code> for every name below it, or <code>*</code> for every site. They are reached over HTTP and HTTPS; SSH, databases and mail are not.</>}>
              <ListInput name="sites" placeholder="example.com" value={rules.sites} onChange={(sites) => onChange({ sites })} />
            </Field>
            <label className="flex w-fit items-center gap-2.5 text-[13px]">
              <Checkbox name="sites-approval" checked={rules.sites_approval} onCheckedChange={(on) => onChange({ sites_approval: !!on })} />
              Ask for approval when it wants to reach another site
            </label>
          </>
        )}
      </div>
    </Section>
  );
}

// The addresses at which the box gets emails. They are made and removed at once, and the box goes on meanwhile.
function Mailboxes({ box: { id, mailboxes } }: { box: Box }) {
  const { data: mail } = useOp<{ domain: string | null }>('mail_get');
  const [name, setName] = useState('');
  const confirm = useConfirm();
  const create = async (e: FormEvent) => {
    e.preventDefault();
    if (await run('mailbox_create', { box_id: id, name }, 'It has another address')) setName('');
  };
  const remove = async (mailbox: Box['mailboxes'][number]) => {
    const description = `Its ${plural(mailbox.emails, 'email')} ${mailbox.emails === 1 ? 'is' : 'are'} deleted, and what is sent to its address is refused from then on.`;
    if (await confirm({ title: `Remove ${mailbox.name}?`, description, action: 'Remove' })) await run('mailbox_remove', { id: mailbox.id }, 'Mailbox removed');
  };
  return (
    <Section title="Mail" description={<>The box can read what comes to these addresses, in the folder <code>/mail</code>, but not change it. Tell it in a chat what it is to do when an email comes; until then it does nothing.</>}>
      {mail && !mail.domain ? <p className="text-[13px] text-muted-foreground">The hub takes no emails yet. The <Link to="/settings" className="underline underline-offset-4">settings</Link> say what it needs for that.</p> : (
        <div className="flex max-w-[820px] flex-col gap-3">
          {mailboxes.length > 0 && (
            <ul className="divide-y border-y" data-testid="mailboxes">
              {mailboxes.map((mailbox) => (
                <li key={mailbox.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2 pl-1">
                  <span className="font-medium">{mailbox.name}</span>
                  <Copyable text={mailbox.address} />
                  <Link to={`/boxes/${id}`} state={{ file: `/mail/${mailbox.name}/` }} className="ml-auto text-[13px] text-muted-foreground hover:underline">{mailbox.last_at ? `${plural(mailbox.emails, 'email')}, the last ${ago(mailbox.last_at)}` : 'No emails yet'}</Link>
                  <Button type="button" size="icon-sm" variant="ghost" title="Remove" aria-label={`Remove ${mailbox.name}`} onClick={() => remove(mailbox)}><Trash2 /></Button>
                </li>
              ))}
            </ul>
          )}
          <form onSubmit={create} className="flex gap-2">
            <Input name="mailbox-name" aria-label="Name of the address" required maxLength={40} placeholder="bank" className="max-w-[220px] font-mono text-[13px]" value={name} onChange={(e) => setName(e.target.value.trim())} />
            <Button type="submit" variant="outline"><Plus />Add an address</Button>
          </form>
        </div>
      )}
    </Section>
  );
}

export function BoxSettingsPage() {
  const { data } = useBox();
  const [form, setForm] = useState<Box>();
  const [busy, setBusy] = useState(false);
  const confirm = useConfirm();
  const navigate = useNavigate();
  const { state } = useLocation();
  const set = (patch: Partial<Box>) => setForm((now) => ({ ...now!, ...patch }));
  const choose = (container: Kind) => set({ container, ...(container === 'own' && !(form ?? data)!.files.length && { files: [{ path: 'Dockerfile', content: OWN }] }) });
  // The form is filled once; what the hub reports later is read from `data`.
  useEffect(() => {
    if (!data || form) return;
    setForm(data);
    if (state?.isOwn) choose('own');
  }, [data]);
  if (!data || !form) return null;
  const { id } = data;
  const save = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    const { name, container, files, env, idle_s, sites, sites_approval } = form;
    await run('box_update', { id, name, container, ...(container === 'own' && { files }), env, idle_s, sites, sites_approval }, 'Box saved');
    setBusy(false);
  };
  const remove = async () => {
    const users = [...new Set(data.slots.flatMap((slot) => slot.connections.map(({ box }) => box.name)))].filter((name) => name !== data.name);
    const description = `Its container is stopped, and its folder is deleted with all files and chats.${users.length ? ` ${users.join(', ')} ${users.length > 1 ? 'are' : 'is'} connected to it and ${users.length > 1 ? 'lose' : 'loses'} its tools.` : ''}`;
    if (await confirm({ title: `Remove the box ${data.name}?`, description, action: 'Remove' }) && await run('box_remove', { id }, 'Box removed')) navigate('/');
  };

  return (
    <PartOfBox title="Settings">
      <div className="mb-8 flex flex-wrap gap-2">
        <Link to={`/boxes/${id}/terminal`} className={cn(buttonVariants({ size: 'sm', variant: 'outline' }))}><SquareTerminal />Open a terminal</Link>
        {data.container !== 'standard' && <Link to={`/boxes/${id}/browser`} className={cn(buttonVariants({ size: 'sm', variant: 'outline' }))}><Globe />Open its browser</Link>}
        <Button size="sm" variant="outline" onClick={() => run('box_restart', { id }, 'It starts anew')}><RotateCw />Restart</Button>
        <Button size="sm" variant="outline" onClick={remove}><Trash2 />Remove</Button>
      </div>
      <form onSubmit={save}>
        <Section title="Name">
          <Input name="box-name" required className="max-w-[720px]" value={form.name} onChange={(e) => set({ name: e.target.value })} />
        </Section>

        <Section title="Container" description={<>What Claude and the programs of the box run in. Only <code>/workspace</code> and <code>/home/agent</code> are kept when it sleeps.</>}>
          <ContainerChoice value={form.container} onChange={choose} />
          {form.container === 'own' && <div className="mt-4"><FilesEditor files={form.files} onChange={(files) => set({ files })} /></div>}
          <Field label="It sleeps after, minutes" hint="When nothing has gone on in it for so long." className="mt-5 max-w-[260px]">
            <Input type="number" name="idle" min={0.1} step="any" required value={form.idle_s / 60} onChange={(e) => set({ idle_s: Math.round(Number(e.target.value) * 60) })} />
          </Field>
        </Section>

        <Sites rules={form} stored={data.sites} onChange={set} />

        <Section title="Environment variables" description="What the box needs to know. Everything in it can read them, Claude too: a password that it is not to see belongs into a connection.">
          <Variables box={id} env={form.env} onChange={(env) => set({ env })} />
        </Section>

        <Button type="submit" className="mt-8" disabled={busy}>Save box</Button>
      </form>
      <div className="mt-10 border-t pt-8"><Mailboxes box={data} /></div>
    </PartOfBox>
  );
}
