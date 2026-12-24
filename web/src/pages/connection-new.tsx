// Creating a connection: choose the server, give the values; the hub then reads the tools.
import { useState, type FormEvent } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router';
import { run, useOp } from '@/lib/api.ts';
import { Button, buttonVariants } from '@/components/ui/button.tsx';
import { Input } from '@/components/ui/input.tsx';
import { Choice, Field, SecretInput } from '@/components/fields.tsx';
import { Loading, Note, Page } from '@/components/page.tsx';
import { Sites } from '@/components/service-form.tsx';
import { Tag } from '@/components/tag.tsx';

const suggest = (name: string) => name.toLowerCase().replace(/[^a-z0-9_-]+/g, '_').replace(/^[^a-z]+|_+$/g, '').slice(0, 40) || 'connection';

export function NewConnectionPage() {
  const { data: servers } = useOp<any[]>('server_list');
  const [search] = useSearchParams();
  const [serverId, setServerId] = useState(search.get('server') ?? '');
  const [name, setName] = useState('');
  const [values, setValues] = useState<Record<string, string>>({});
  const [rules, setRules] = useState<{ sites: string[] | null; sites_approval: boolean }>({ sites: null, sites_approval: true });
  const [busy, setBusy] = useState(false);
  const navigate = useNavigate();
  const server = (servers ?? []).find((s) => String(s.id) === serverId);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    const created = await run<{ id: number }>('connection_create', { name: name || suggest(server.name), server_id: Number(serverId), values, ...(server.kind !== 'remote' && rules) });
    setBusy(false);
    if (created) navigate(`/connections/${created.id}`);
  };
  return (
    <Page
      crumbs={[{ label: 'Connections', to: '/connections' }, { label: 'New' }]}
      title="New connection"
      description="Supply the values; the hub then starts or reaches the server and reads its tools. The tools arrive turned off: you review and enable them next."
    >
      {!servers ? <Loading /> : !servers.length ? (
        <Note kind="info">There are no servers yet. <Link to="/servers/new" className="font-medium underline underline-offset-4">Add a server</Link> first.</Note>
      ) : (
        <form onSubmit={submit} className="flex max-w-[560px] flex-col gap-4">
          <Field label="Server">
            <Choice name="server" value={serverId} onChange={(v) => { setServerId(v); setValues({}); }}
              options={[{ value: '', label: 'Choose a server…' }, ...servers.map((s) => ({ value: String(s.id), label: `${s.name} (${s.kind}: ${s.source})` }))]} />
          </Field>
          {server && (
            <>
              <Field label="Name" hint="Letters, digits, _ and -. Endpoints show its tools as <name>_<tool> unless you choose another prefix.">
                <Input name="name" className="font-mono text-[13px]" placeholder={suggest(server.name)} value={name} onChange={(e) => setName(e.target.value.trim())} />
              </Field>
              {server.fields.map((f: any) => (
                <Field
                  key={f.name}
                  label={<><span className="font-mono text-[12.5px]">{f.name}</span>{f.required && <span className="text-destructive">*</span>}{f.secret && <Tag color="yellow">Secret</Tag>}</>}
                  hint={f.description}
                >
                  {f.secret ? (
                    <SecretInput name={`value-${f.name}`} value={values[f.name] ?? ''} placeholder={f.default ? `Default: ${f.default}` : ''} onChange={(v) => setValues({ ...values, [f.name]: v })} />
                  ) : (
                    <Input name={`value-${f.name}`} className="font-mono text-[13px]" value={values[f.name] ?? ''} placeholder={f.default ? `Default: ${f.default}` : ''}
                      onChange={(e) => setValues({ ...values, [f.name]: e.target.value })} />
                  )}
                </Field>
              ))}
              {!server.fields.length && <p className="text-[13px] text-muted-foreground">This server declares no fields.</p>}
              {server.kind !== 'remote' && <div className="mt-6"><Sites rules={rules} onChange={(patch) => setRules({ ...rules, ...patch })} /></div>}
              <div className="mt-2 flex items-center gap-2">
                <Button type="submit" disabled={busy}>Create and read tools</Button>
                <Link to="/connections" className={buttonVariants({ variant: 'ghost' })}>Cancel</Link>
              </div>
              {busy && <p className="text-[13px] text-muted-foreground">Starting the server and reading its tools… A files server is built first, which can take a while.</p>}
            </>
          )}
        </form>
      )}
    </Page>
  );
}
