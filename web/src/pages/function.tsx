// One form for adding and changing a function, with its address and what its container printed.
import { useEffect, useState, type FormEvent } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { Ellipsis, Link2, Plus, RotateCw, ShieldCheck, Trash2, X } from 'lucide-react';
import { run, useOp } from '@/lib/api.ts';
import { cn } from '@/lib/utils.ts';
import { Button, buttonVariants } from '@/components/ui/button.tsx';
import { Checkbox } from '@/components/ui/checkbox.tsx';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu.tsx';
import { Input } from '@/components/ui/input.tsx';
import { useConfirm } from '@/components/confirm.tsx';
import { FilesEditor, Segmented } from '@/components/editors.tsx';
import { Copyable, Field, SecretInput } from '@/components/fields.tsx';
import { Loading, Note, Page, Properties, Property, Section } from '@/components/page.tsx';
import { RunState, Tag } from '@/components/tag.tsx';

const BLANK = {
  name: '', kind: 'files', image: '', env: [], idle_s: null, stop_s: null,
  files: [
    { path: 'Dockerfile', content: 'FROM node:24-alpine\nCOPY server.mjs /app/server.mjs\nCMD ["node", "/app/server.mjs"]\n' },
    { path: 'server.mjs', content: "import http from 'node:http';\n\nhttp.createServer((req, res) => {\n  res.end('Hello from a function.\\n');\n}).listen(process.env.PORT);\n" },
  ],
};

type Variable = { name: string; value: string; secret: boolean };

function Variables({ env, onChange, functionId }: { env: Variable[]; onChange: (env: Variable[]) => void; functionId: number | null }) {
  const set = (i: number, patch: Partial<Variable>) => onChange(env.map((e, j) => (j === i ? { ...e, ...patch } : e)));
  return (
    <div className="flex flex-col gap-2" data-testid="env-editor">
      {env.length > 0 && (
        <div className="grid max-w-[820px] grid-cols-[220px_minmax(0,1fr)_56px_32px] items-center gap-x-2 gap-y-2">
          {['Name', 'Value', 'Secret', ''].map((h) => <div key={h} className={cn('text-[12.5px] text-muted-foreground', h === 'Secret' && 'text-center')}>{h}</div>)}
          {env.map((e, i) => (
            <div key={i} className="contents">
              <Input name={`env-name-${i}`} className="font-mono text-[13px]" placeholder="BOT_TOKEN" value={e.name} onChange={(ev) => set(i, { name: ev.target.value })} />
              {e.secret ? (
                <SecretInput name={`env-value-${i}`} value={e.value} onChange={(value) => set(i, { value })}
                  reveal={functionId === null ? undefined : () => run('secret_show', { kind: 'function_value', id: functionId, name: e.name })} />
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

export function FunctionPage() {
  const params = useParams();
  const isNew = params.id === undefined;
  const id = Number(params.id);
  const { data, error } = useOp<any>('function_get', { id }, { enabled: !isNew, every: 4000 });
  const [f, setF] = useState<any>(isNew ? structuredClone(BLANK) : null);
  const [busy, setBusy] = useState(false);
  const confirm = useConfirm();
  const navigate = useNavigate();
  // The form is filled once; what the hub reports later (state, output) is read from `data`.
  useEffect(() => { if (data && !f) setF(structuredClone({ ...BLANK, ...data, files: data.files?.length ? data.files : BLANK.files })); }, [data]);
  const crumbs = [{ label: 'Functions', to: '/functions' }, { label: isNew ? 'New' : data?.name ?? '…' }];
  if (error) return <Page crumbs={crumbs} title="Function"><Note kind="bad">{error.message}</Note></Page>;
  if (!f) return <Page crumbs={crumbs} title="…"><Loading /></Page>;

  const set = (patch: Record<string, unknown>) => setF({ ...f, ...patch });
  const definition = () => ({ name: f.name, kind: f.kind, image: f.image, files: f.files, env: f.env, idle_s: f.idle_s, stop_s: f.stop_s });
  const save = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    const saved = await run<{ id?: number }>(isNew ? 'function_create' : 'function_update', isNew ? definition() : { id, ...definition() });
    setBusy(false);
    if (saved && isNew) navigate(`/functions/${saved.id}`);
  };
  const restart = async () => {
    setBusy(true);
    await run('function_restart', { id });
    setBusy(false);
  };
  const remove = async () => {
    if (!(await confirm({ title: `Remove the function ${data.name}?`, description: 'Its container is stopped and its data folder is deleted.', action: 'Remove' }))) return;
    if (await run('function_remove', { id }, 'Function removed')) navigate('/functions');
  };

  return (
    <Page
      crumbs={crumbs}
      title={isNew ? 'New function' : data.name}
      badge={!isNew && <RunState state={data.state} error={data.error} />}
      actions={!isNew && (
        <>
          <Button size="sm" variant="ghost" onClick={restart} disabled={busy}><RotateCw className={cn(busy && 'animate-spin')} />{busy ? 'Starting…' : 'Restart'}</Button>
          <DropdownMenu>
            <DropdownMenuTrigger render={<Button size="icon-sm" variant="ghost" aria-label="More" />}><Ellipsis /></DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-52">
              <DropdownMenuItem variant="destructive" onClick={remove}><Trash2 />Remove function</DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </>
      )}
    >
      {!isNew && data.error && (
        <div className="mb-6" data-testid="function-error">
          <Note kind="bad" title="The function could not be built or started.">Correct it and save again.<pre className="mt-2 max-h-56 overflow-auto text-xs whitespace-pre-wrap">{data.error}</pre></Note>
        </div>
      )}
      {!isNew && (
        <Properties>
          <Property icon={Link2} label="Address"><span data-testid="function-url" className="contents"><Copyable text={data.url} /></span></Property>
          <Property icon={ShieldCheck} label="Decides approvals for">
            {data.approves_for.length ? data.approves_for.map((c: string) => <Tag key={c} mono>{c}</Tag>) : <span className="text-faint">No connection</span>}
          </Property>
        </Properties>
      )}

      <form onSubmit={save} className={cn(!isNew && 'mt-11')}>
        <Section title="What it is">
          <div className="flex max-w-[720px] flex-col gap-4">
            <div className="flex flex-wrap gap-4">
              <Field label="Name" className="min-w-[280px] flex-1" hint={<>Lowercase letters, digits, _ and -. The function is reached at <code>/fn/{f.name || 'name'}/</code>; it receives the path without that part.</>}>
                <Input name="function-name" required className="font-mono text-[13px]" placeholder="telegram" value={f.name} onChange={(e) => set({ name: e.target.value.trim() })} />
              </Field>
              <Field label="Kind"><Segmented name="kind" value={f.kind} onChange={(kind) => set({ kind })} options={[['files', 'Files'], ['image', 'Image']]} /></Field>
            </div>
            {f.kind === 'image' && (
              <Field label="Image" hint="Any image that serves HTTP on the port given in PORT, for example one made for Cloud Run or with a Functions Framework. The hub pulls it if it is missing.">
                <Input name="image" className="font-mono text-[13px]" placeholder="registry.example.com/my-function" value={f.image} onChange={(e) => set({ image: e.target.value })} />
              </Field>
            )}
          </div>
        </Section>

        {f.kind === 'files' && (
          <Section title="Files" description="One of them must be Dockerfile. The hub builds the image itself. The container has to serve HTTP on the port given in the environment variable PORT, and has its own folder at /data.">
            <FilesEditor files={f.files} onChange={(files) => set({ files })} />
          </Section>
        )}

        <Section title="Environment variables" description="What the function needs to know, such as the token of a bot. Secrets are never shown to agents. The hub adds PORT.">
          <Variables env={f.env} onChange={(env) => set({ env })} functionId={isNew ? null : id} />
        </Section>

        <Section title="Lifetime">
          <div className="grid max-w-[900px] grid-cols-2 gap-4">
            <Field label="Idle time, seconds" hint="How long the function keeps running after its last request. Empty: the default from Settings.">
              <Input type="number" min={1} name="idle" placeholder="Default" value={f.idle_s ?? ''} onChange={(e) => set({ idle_s: e.target.value === '' ? null : Number(e.target.value) })} />
            </Field>
            <Field label="Stop time, seconds" hint="How long the function is given to save its state when it is stopped, before it is killed. Empty: the default.">
              <Input type="number" min={0} name="stop" placeholder="Default" value={f.stop_s ?? ''} onChange={(e) => set({ stop_s: e.target.value === '' ? null : Number(e.target.value) })} />
            </Field>
          </div>
        </Section>

        <div className="mt-10 flex items-center gap-2 border-t pt-5">
          <Button type="submit" disabled={busy}>{isNew ? 'Create function' : 'Save function'}</Button>
          <Link to="/functions" className={buttonVariants({ variant: 'ghost' })}>Cancel</Link>
          {busy && <span className="text-[13px] text-muted-foreground">Building and starting the function…</span>}
        </div>
      </form>

      {!isNew && (
        <Section title="Output" description="The last lines the container printed.">
          {data.output
            ? <pre className="max-h-96 overflow-auto rounded-lg bg-[#2b2a27] p-4 text-[12.5px] leading-relaxed text-[#e9e9e7]" data-testid="function-output">{data.output}</pre>
            : <p className="text-[13px] text-muted-foreground">Nothing printed yet.</p>}
        </Section>
      )}
    </Page>
  );
}
