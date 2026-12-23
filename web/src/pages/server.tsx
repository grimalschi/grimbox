// One form for adding and changing a server of any kind.
import { useEffect, useState, type FormEvent } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { Ellipsis, Plus, Trash2, X } from 'lucide-react';
import { run, useOp } from '@/lib/api.ts';
import { cn } from '@/lib/utils.ts';
import { Button, buttonVariants } from '@/components/ui/button.tsx';
import { Checkbox } from '@/components/ui/checkbox.tsx';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu.tsx';
import { Input } from '@/components/ui/input.tsx';
import { useConfirm } from '@/components/confirm.tsx';
import { FilesEditor, ListInput, NameValues, Segmented, type FileEntry } from '@/components/editors.tsx';
import { Choice, Field } from '@/components/fields.tsx';
import { Loading, Note, Page, Section } from '@/components/page.tsx';
import { KindTag, Tag } from '@/components/tag.tsx';

const DOCKERFILE = 'FROM node:24-alpine\n';
const BLANK = {
  name: '', kind: 'image', image: '', files: [{ path: 'Dockerfile', content: DOCKERFILE }], url: '', headers: [],
  entrypoint: [], command: [], env: [], fields: [], signin: [], idle_s: null, stop_s: null,
};

type ServerField = { name: string; description: string; secret: boolean; required: boolean; default?: string };

function Fields({ fields, onChange }: { fields: ServerField[]; onChange: (fields: ServerField[]) => void }) {
  const set = (i: number, patch: Partial<ServerField>) => onChange(fields.map((f, j) => (j === i ? { ...f, ...patch } : f)));
  return (
    <div className="flex flex-col gap-2" data-testid="fields-editor">
      {fields.length > 0 && (
        <div className="grid grid-cols-[180px_minmax(0,1fr)_56px_72px_160px_32px] items-center gap-x-2 gap-y-2">
          {['Name', 'Description', 'Secret', 'Required', 'Default', ''].map((h) => <div key={h} className={cn('text-[12.5px] text-muted-foreground', (h === 'Secret' || h === 'Required') && 'text-center')}>{h}</div>)}
          {fields.map((f, i) => (
            <div key={i} className="contents">
              <Input name={`field-name-${i}`} className="font-mono text-[13px]" placeholder="API_KEY" value={f.name} onChange={(e) => set(i, { name: e.target.value })} />
              <Input value={f.description} onChange={(e) => set(i, { description: e.target.value })} />
              <Checkbox name={`field-secret-${i}`} className="justify-self-center" checked={f.secret} onCheckedChange={(v) => set(i, { secret: !!v })} aria-label="Secret" />
              <Checkbox className="justify-self-center" checked={f.required} onCheckedChange={(v) => set(i, { required: !!v })} aria-label="Required" />
              <Input className="font-mono text-[13px]" value={f.default ?? ''} onChange={(e) => set(i, { default: e.target.value })} />
              <Button type="button" variant="ghost" size="icon" aria-label="Remove field" onClick={() => onChange(fields.filter((_, j) => j !== i))}><X /></Button>
            </div>
          ))}
        </div>
      )}
      <div><Button type="button" variant="outline" size="sm" onClick={() => onChange([...fields, { name: '', description: '', secret: false, required: false, default: '' }])}><Plus />Add field</Button></div>
    </div>
  );
}

// The hub writes a Dockerfile for a package; the admin uses it as it is or edits it. Offered for a new server only.
function FromPackage({ files, onChange }: { files: FileEntry[]; onChange: (files: FileEntry[]) => void }) {
  const [manager, setManager] = useState('npm');
  const [name, setName] = useState('');
  const confirm = useConfirm();
  const generate = async () => {
    const made = await run<{ files: FileEntry[] }>('server_files_from_package', { manager, package: name });
    if (!made) return;
    const own = files.some((f) => f.path === 'Dockerfile' && f.content.trim() && f.content !== DOCKERFILE);
    if (own && !(await confirm({ title: 'Replace the current Dockerfile?', action: 'Replace' }))) return;
    onChange([...made.files, ...files.filter((f) => f.path !== 'Dockerfile')]);
  };
  return (
    <div className="mb-5 rounded-lg bg-muted p-3">
      <div className="mb-2 text-[13px] font-medium">Start from a package</div>
      <div className="flex gap-2">
        <Choice className="w-28 bg-background" value={manager} onChange={setManager} options={[{ value: 'npm', label: 'npm' }, { value: 'pypi', label: 'PyPI' }]} />
        <Input className="bg-background font-mono text-[13px]" placeholder={manager === 'npm' ? '@modelcontextprotocol/server-everything' : 'mcp-server-fetch'} value={name} onChange={(e) => setName(e.target.value.trim())} />
        <Button type="button" variant="outline" className="bg-background" disabled={!name} onClick={generate}>Write the Dockerfile</Button>
      </div>
      <p className="mt-2 text-[12.5px] text-muted-foreground">For servers published as a package and started with npx or uvx. The hub writes a Dockerfile that installs and starts it.</p>
    </div>
  );
}

export function ServerPage() {
  const params = useParams();
  const isNew = params.id === undefined;
  const id = Number(params.id);
  const { data, error } = useOp<any>('server_get', { id }, { enabled: !isNew });
  const [s, setS] = useState<any>(isNew ? structuredClone(BLANK) : null);
  const [busy, setBusy] = useState(false);
  const confirm = useConfirm();
  const navigate = useNavigate();
  // The form is filled once; what is typed is not replaced by what the hub reports later.
  useEffect(() => { if (data && !s) setS(structuredClone({ ...BLANK, ...data, files: data.files?.length ? data.files : BLANK.files })); }, [data]);
  const crumbs = [{ label: 'Servers', to: '/servers' }, { label: isNew ? 'New' : data?.name ?? '…' }];
  if (error) return <Page crumbs={crumbs} title="Server"><Note kind="bad">{error.message}</Note></Page>;
  if (!s) return <Page crumbs={crumbs} title="…"><Loading /></Page>;

  const set = (patch: Record<string, unknown>) => setS({ ...s, ...patch });
  const container = s.kind !== 'remote';
  const used: any[] = data?.connections ?? [];
  const save = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    // What the server is, without what the hub added for the page.
    const { id: _id, created_at: _created, source: _source, connections: _connections, ...server } = s;
    server.fields = server.fields.map(({ default: value, ...f }: ServerField) => (value ? { ...f, default: value } : f));
    const saved = await run<{ id?: number }>(isNew ? 'server_create' : 'server_update', isNew ? server : { id, ...server }, isNew ? 'Server added' : 'Server saved. Its connections use the change at their next start.');
    setBusy(false);
    if (saved && isNew) navigate(`/servers/${saved.id}`);
  };
  const remove = async () => {
    if (!(await confirm({ title: `Remove the server ${s.name}?`, action: 'Remove' }))) return;
    if (await run('server_remove', { id }, 'Server removed')) navigate('/servers');
  };

  return (
    <Page
      crumbs={crumbs}
      title={isNew ? 'New server' : data.name}
      badge={!isNew && <KindTag kind={data.kind} />}
      actions={!isNew && (
        <>
          <Link to={`/connections/new?server=${id}`} className={buttonVariants({ size: 'sm', variant: 'ghost' })}><Plus />New connection</Link>
          <DropdownMenu>
            <DropdownMenuTrigger render={<Button size="icon-sm" variant="ghost" aria-label="More" />}><Ellipsis /></DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-64">
              <DropdownMenuItem variant="destructive" disabled={used.length > 0} onClick={remove}><Trash2 />{used.length ? 'Remove its connections first' : 'Remove server'}</DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </>
      )}
    >
      {used.length > 0 && (
        <p className="mb-6 flex flex-wrap items-center gap-1.5 text-[13px] text-muted-foreground">
          Used by {used.map((c) => <Link key={c.id} to={`/connections/${c.id}`}><Tag mono>{c.name}</Tag></Link>)}
        </p>
      )}
      <form onSubmit={save}>
        <Section title="What it is">
          <div className="flex max-w-[720px] flex-col gap-4">
            <div className="flex flex-wrap gap-4">
              <Field label="Name" className="min-w-[280px] flex-1"><Input name="server-name" required placeholder="Time" value={s.name} onChange={(e) => set({ name: e.target.value })} /></Field>
              {isNew && <Field label="Kind" group><Segmented name="kind" value={s.kind} onChange={(kind) => set({ kind })} options={[['image', 'Image'], ['files', 'Files'], ['remote', 'Remote']]} /></Field>}
            </div>
            {s.kind === 'image' && (
              <Field label="Image" hint="Any image that runs an MCP server on standard input and output, as docker run -i starts it; for example any image of the Docker MCP Catalog. The hub pulls it if it is missing.">
                <Input name="image" className="font-mono text-[13px]" placeholder="mcp/time" value={s.image} onChange={(e) => set({ image: e.target.value })} />
              </Field>
            )}
            {s.kind === 'remote' && (
              <>
                <Field label="Address" hint="An MCP server reachable over Streamable HTTP. If it requires OAuth, connections sign in on their page.">
                  <Input name="url" className="font-mono text-[13px]" placeholder="https://mcp.example.com/mcp" value={s.url} onChange={(e) => set({ url: e.target.value })} />
                </Field>
                <div className="flex flex-col gap-1.5">
                  <span className="text-[13px] font-medium">Request headers</span>
                  <NameValues testid="headers" rows={s.headers} onChange={(headers) => set({ headers })} namePlaceholder="Header" valuePlaceholder="Bearer ${API_KEY}" />
                </div>
              </>
            )}
          </div>
        </Section>

        {s.kind === 'files' && (
          <Section title="Files" description="One of them must be Dockerfile. The hub builds the image itself (no BuildKit needed) when a connection first starts.">
            {isNew && <FromPackage files={s.files} onChange={(files) => set({ files })} />}
            <FilesEditor files={s.files} onChange={(files) => set({ files })} />
          </Section>
        )}

        <Section title="Fields" description={`The values each connection supplies. \${name} in an environment variable, a command item or a request header is replaced by the value.${container ? ' A field that no placeholder names becomes an environment variable of the same name.' : ''}`}>
          <Fields fields={s.fields} onChange={(fields) => set({ fields })} />
        </Section>

        {container && (
          <Section title="Container">
            <div className="grid max-w-[900px] grid-cols-2 gap-4">
              <Field label="Entry point" hint="One item per line. Empty: the image's own."><ListInput name="entrypoint" value={s.entrypoint} onChange={(entrypoint) => set({ entrypoint })} /></Field>
              <Field label="Command" hint="One item per line. Empty: the image's own."><ListInput name="command" value={s.command} onChange={(command) => set({ command })} /></Field>
              <div className="col-span-2 flex flex-col gap-1.5">
                <span className="text-[13px] font-medium">Environment variables</span>
                <NameValues testid="env" rows={s.env} onChange={(env) => set({ env })} namePlaceholder="NAME" valuePlaceholder="value or ${field}" />
              </div>
              <Field label="Sign-in command" hint="One item per line; it replaces the entry point. A person runs it once in a terminal on the connection's page, for example to scan a QR code or type a code. Empty: no sign-in.">
                <ListInput name="signin" value={s.signin} onChange={(signin) => set({ signin })} placeholder={'node\n/app/signin.mjs'} />
              </Field>
            </div>
          </Section>
        )}

        <Section title="Lifetime">
          <div className="grid max-w-[900px] grid-cols-2 gap-4">
            <Field label="Idle time, seconds" hint={container ? 'How long the server keeps running after its last call. Empty: the default from Settings.' : 'How long the session with the remote server stays open after its last call. Empty: the default from Settings.'}>
              <Input type="number" min={1} name="idle" placeholder="Default" value={s.idle_s ?? ''} onChange={(e) => set({ idle_s: e.target.value === '' ? null : Number(e.target.value) })} />
            </Field>
            {container && (
              <Field label="Stop time, seconds" hint="How long the server is given to save its state when it is stopped, before it is killed. Empty: the default.">
                <Input type="number" min={0} name="stop" placeholder="Default" value={s.stop_s ?? ''} onChange={(e) => set({ stop_s: e.target.value === '' ? null : Number(e.target.value) })} />
              </Field>
            )}
          </div>
        </Section>

        <div className="mt-10 flex items-center gap-2 border-t pt-5">
          <Button type="submit" disabled={busy}>{isNew ? 'Add server' : 'Save server'}</Button>
          <Link to="/servers" className={buttonVariants({ variant: 'ghost' })}>Cancel</Link>
        </div>
      </form>
    </Page>
  );
}
