// One form for adding and changing a function, with its address and what its container printed.
import { useEffect, useState, type FormEvent } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { Ellipsis, Link2, RotateCw, ShieldCheck, Trash2 } from 'lucide-react';
import { run, useOp } from '@/lib/api.ts';
import { cn } from '@/lib/utils.ts';
import { Button, buttonVariants } from '@/components/ui/button.tsx';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu.tsx';
import { Input } from '@/components/ui/input.tsx';
import { useConfirm } from '@/components/confirm.tsx';
import { FilesEditor, Segmented } from '@/components/editors.tsx';
import { Copyable, Field } from '@/components/fields.tsx';
import { Loading, Note, Page, Properties, Property, Section } from '@/components/page.tsx';
import { Approver, Lifetime, Output, Sites, Variables } from '@/components/service-form.tsx';
import { RunState, Tag } from '@/components/tag.tsx';

const BLANK = {
  name: '', kind: 'files', image: '', env: [], idle_s: null, stop_s: null, sites: null, sites_approval: true, approval_function_id: null,
  files: [
    { path: 'Dockerfile', content: 'FROM node:24-alpine\nCOPY server.mjs /app/server.mjs\nCMD ["node", "/app/server.mjs"]\n' },
    { path: 'server.mjs', content: "import http from 'node:http';\n\nhttp.createServer((req, res) => {\n  res.end('Hello from a function.\\n');\n}).listen(process.env.PORT);\n" },
  ],
};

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
  const definition = () => {
    const { name, kind, image, files, env, idle_s, stop_s, sites, sites_approval, approval_function_id } = f;
    return { name, kind, image, files, env, idle_s, stop_s, sites, sites_approval, approval_function_id };
  };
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
            {data.approves_for.length ? data.approves_for.map((c: string) => <Tag key={c} mono>{c}</Tag>) : <span className="text-faint">Nothing</span>}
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
              {isNew && <Field label="Kind" group><Segmented name="kind" value={f.kind} onChange={(kind) => set({ kind })} options={[['files', 'Files'], ['image', 'Image']]} /></Field>}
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
          <Variables env={f.env} onChange={(env) => set({ env })} placeholder="BOT_TOKEN" stored={isNew ? undefined : { kind: 'function_value', id }} />
        </Section>

        <Sites rules={f} stored={data?.sites} onChange={set}>
          <Approver id={f.approval_function_id} onChange={(approval_function_id) => set({ approval_function_id })} except={isNew ? undefined : id} />
        </Sites>

        <Lifetime what="function" times={f} onChange={set} />

        <div className="mt-10 flex items-center gap-2 border-t pt-5">
          <Button type="submit" disabled={busy}>{isNew ? 'Create function' : 'Save function'}</Button>
          <Link to="/functions" className={buttonVariants({ variant: 'ghost' })}>Cancel</Link>
          {busy && <span className="text-[13px] text-muted-foreground">Building and starting the function…</span>}
        </div>
      </form>

      {!isNew && <Output text={data.output} testid="function-output" />}
    </Page>
  );
}
