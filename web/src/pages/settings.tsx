// Settings of the whole hub.
import { useEffect, useState, type FormEvent } from 'react';
import { run, useOp } from '@/lib/api.ts';
import { Button } from '@/components/ui/button.tsx';
import { Input } from '@/components/ui/input.tsx';
import { SignInState } from '@/components/claude.tsx';
import { Field } from '@/components/fields.tsx';
import { Loading, Note, Page, Section } from '@/components/page.tsx';

type Settings = { approval_wait_s: number; idle_s: number; stop_s: number; journal_days: number };

export function SettingsPage() {
  const { data, error } = useOp<Settings>('settings_get');
  const [s, setS] = useState<Record<string, string> | null>(null);
  useEffect(() => {
    if (data && !s) setS({ wait_min: String(data.approval_wait_s / 60), idle_s: String(data.idle_s), stop_s: String(data.stop_s), journal_days: String(data.journal_days) });
  }, [data]);
  const set = (k: string) => (e: React.ChangeEvent<HTMLInputElement>) => setS({ ...s!, [k]: e.target.value });
  const save = (changes: () => Partial<Settings>, done: string) => (e: FormEvent) => {
    e.preventDefault();
    run('settings_update', changes(), done);
  };
  return (
    <Page crumbs={[{ label: 'Settings' }]} title="Settings" description="Settings of the whole hub.">
      {error && <Note kind="bad">{error.message}</Note>}
      {!s ? !error && <Loading /> : (
        <div className="max-w-[560px]">
          <Section title="Approvals">
            <form className="flex flex-col gap-4" onSubmit={save(() => ({ approval_wait_s: Math.round(Number(s.wait_min) * 60) }), 'Waiting time saved')}>
              <Field label="A request waits, in minutes" hint="After this the call fails and the agent receives an error.">
                <Input type="number" min={0.1} step="any" name="approval-wait" className="max-w-[160px]" value={s.wait_min} onChange={set('wait_min')} />
              </Field>
              <div><Button type="submit" variant="outline">Save</Button></div>
            </form>
          </Section>
          <Section title="Claude" description="All agents use this sign-in, and none of them gets to see it. An agent that has a token or a key among its variables signs in with that.">
            <SignInState />
          </Section>
          <Section title="Containers">
            <form className="flex flex-col gap-4" onSubmit={save(() => ({ idle_s: Number(s.idle_s), stop_s: Number(s.stop_s) }), 'Defaults saved')}>
              <Field label="Idle time, seconds" hint="A server, a function or an agent sleeps after this long without use, unless it sets its own.">
                <Input type="number" min={1} name="idle" className="max-w-[160px]" value={s.idle_s} onChange={set('idle_s')} />
              </Field>
              <Field label="Stop time, seconds" hint="Time to save state when stopped, before a kill.">
                <Input type="number" min={0} name="stop" className="max-w-[160px]" value={s.stop_s} onChange={set('stop_s')} />
              </Field>
              <div><Button type="submit" variant="outline">Save</Button></div>
            </form>
          </Section>
          <Section title="Journal">
            <form className="flex flex-col gap-4" onSubmit={save(() => ({ journal_days: Number(s.journal_days) }), 'Retention saved')}>
              <Field label="Keep entries, days" hint="Older entries are deleted, and ended approval requests and emails with them.">
                <Input type="number" min={1} name="retention" className="max-w-[160px]" value={s.journal_days} onChange={set('journal_days')} />
              </Field>
              <div><Button type="submit" variant="outline">Save</Button></div>
            </form>
          </Section>
        </div>
      )}
    </Page>
  );
}
