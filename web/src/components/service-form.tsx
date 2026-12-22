// The parts of a form that functions and agents share: both are containers the admin defines.
import { Plus, X } from 'lucide-react';
import { run } from '@/lib/api.ts';
import { cn } from '@/lib/utils.ts';
import { Button } from '@/components/ui/button.tsx';
import { Checkbox } from '@/components/ui/checkbox.tsx';
import { Input } from '@/components/ui/input.tsx';
import { Field, SecretInput } from '@/components/fields.tsx';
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

export function Output({ text, testid }: { text: string; testid: string }) {
  return (
    <Section title="Output" description="The last lines the container printed.">
      {text
        ? <pre className="max-h-96 overflow-auto rounded-lg bg-[#2b2a27] p-4 text-[12.5px] leading-relaxed text-[#e9e9e7]" data-testid={testid}>{text}</pre>
        : <p className="text-[13px] text-muted-foreground">Nothing printed yet.</p>}
    </Section>
  );
}
