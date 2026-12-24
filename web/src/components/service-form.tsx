// The parts of a form that functions and agents share: both are containers the admin defines. The list
// of sites a connection has as well.
import { useEffect, useRef, type ReactNode } from 'react';
import { Plus, X } from 'lucide-react';
import { run, useOp } from '@/lib/api.ts';
import { cn } from '@/lib/utils.ts';
import { Button } from '@/components/ui/button.tsx';
import { Checkbox } from '@/components/ui/checkbox.tsx';
import { Input } from '@/components/ui/input.tsx';
import { ListInput } from '@/components/editors.tsx';
import { Choice, Field, SecretInput } from '@/components/fields.tsx';
import { Section } from '@/components/page.tsx';

type Variable = { name: string; value: string; secret: boolean };

// `stored` says where the hub keeps the values, so that a masked one can be shown.
export function Variables({ env, onChange, placeholder, stored }: {
  env: Variable[];
  onChange: (env: Variable[]) => void;
  placeholder: string;
  stored?: { kind: 'function_value' | 'agent_value'; id: number };
}) {
  const set = (i: number, patch: Partial<Variable>) => onChange(env.map((e, j) => (j === i ? { ...e, ...patch } : e)));
  return (
    <div className="flex flex-col gap-2" data-testid="env-editor">
      {env.length > 0 && (
        <div className="grid max-w-[820px] grid-cols-[220px_minmax(0,1fr)_56px_32px] items-center gap-x-2 gap-y-2">
          {['Name', 'Value', 'Secret', ''].map((h) => <div key={h} className={cn('text-[12.5px] text-muted-foreground', h === 'Secret' && 'text-center')}>{h}</div>)}
          {env.map((e, i) => (
            <div key={i} className="contents">
              <Input name={`env-name-${i}`} className="font-mono text-[13px]" placeholder={placeholder} value={e.name} onChange={(ev) => set(i, { name: ev.target.value })} />
              {e.secret ? (
                <SecretInput name={`env-value-${i}`} value={e.value} onChange={(value) => set(i, { value })}
                  reveal={stored && (() => run('secret_show', { ...stored, name: e.name }))} />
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

type Times = { idle_s: number | null; stop_s: number | null };

export function Lifetime({ what, times, onChange }: { what: 'function' | 'agent'; times: Times; onChange: (patch: Partial<Times>) => void }) {
  const seconds = (e: React.ChangeEvent<HTMLInputElement>) => (e.target.value === '' ? null : Number(e.target.value));
  return (
    <Section title="Lifetime">
      <div className="grid max-w-[900px] grid-cols-2 gap-4">
        <Field label="Idle time, seconds" hint={`How long the ${what} keeps running after its last use. Empty: the default from Settings.`}>
          <Input type="number" min={1} name="idle" placeholder="Default" value={times.idle_s ?? ''} onChange={(e) => onChange({ idle_s: seconds(e) })} />
        </Field>
        <Field label="Stop time, seconds" hint={`How long the ${what} is given to save its state when it is stopped, before it is killed. Empty: the default.`}>
          <Input type="number" min={0} name="stop" placeholder="Default" value={times.stop_s ?? ''} onChange={(e) => onChange({ stop_s: seconds(e) })} />
        </Field>
      </div>
    </Section>
  );
}

type Rules = { sites: string[] | null; sites_approval: boolean };

// Which sites a container reaches, and whether somebody is asked when it wants another one. `stored` is
// the list as the hub has it.
export function Sites({ rules, stored, onChange, children }: { rules: Rules; stored?: string[] | null; onChange: (patch: Partial<Rules>) => void; children?: ReactNode }) {
  // A site that is allowed always while the form is open comes into it, so that saving does not take it off again.
  const before = useRef(stored);
  useEffect(() => {
    const written = rules.sites?.map((site) => site.toLowerCase().replace(/^https?:\/\/|\/$/g, ''));
    const added = (stored ?? []).filter((site) => !before.current?.includes(site) && !written?.includes(site));
    before.current = stored;
    if (rules.sites && added.length) onChange({ sites: [...rules.sites, ...added] });
  }, [stored]);
  return (
    <Section title="Sites" description="Without a list the container reaches everything: the internet, this machine and its network. With one it reaches the sites on the list and nothing else.">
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
            {rules.sites_approval && children}
          </>
        )}
      </div>
    </Section>
  );
}

// Which function receives the approval requests. `except` is a function that cannot be chosen: itself.
export function Approver({ id, onChange, except }: { id: number | null; onChange: (id: number | null) => void; except?: number }) {
  const functions = (useOp<any[]>('function_list').data ?? []).filter((f) => f.id !== except);
  return (
    <Field label="Approval function" group className="max-w-[320px]" hint={id === null ? 'Requests wait on the Approvals page.' : 'Requests wait on the Approvals page and are sent to this function.'}>
      <Choice name="approval-function" value={id === null ? '' : String(id)} options={[{ value: '', label: 'None' }, ...functions.map((f) => ({ value: String(f.id), label: f.name }))]} onChange={(v) => onChange(v === '' ? null : Number(v))} />
    </Field>
  );
}

export function Output({ text, testid }: { text: string; testid: string }) {
  return (
    <Section title="Output" description="The last lines the container printed.">
      {text
        ? <pre className="max-h-96 overflow-auto rounded-lg bg-[#2b2a27] p-4 text-[12.5px] leading-relaxed text-[#e9e9e7]" data-testid={testid}>{text}</pre>
        : <p className="text-[13px] text-muted-foreground">Nothing printed yet.</p>}
    </Section>
  );
}
