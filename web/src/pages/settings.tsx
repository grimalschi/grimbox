// Settings of the whole hub.
import { useEffect, useState, type FormEvent } from 'react';
import { LogOut } from 'lucide-react';
import { run, signOut, useOp } from '@/lib/api.ts';
import { SignInState } from '@/components/claude.tsx';
import { Copyable, Field } from '@/components/fields.tsx';
import { Loading, Note, Page, Section } from '@/components/page.tsx';
import { Button } from '@/components/ui/button.tsx';
import { Input } from '@/components/ui/input.tsx';

// What a hub that does not know its own name can go by: the name at which it was opened.
const opened = location.hostname.includes('.') && !/^[\d.]+$/.test(location.hostname) ? location.hostname : 'grimbox.example.com';

// Whether the hub takes emails, and what has to stand in the DNS so that they find it.
function Mail() {
  const { data } = useOp<{ domain: string | null; error: string | null; dns: { type: string; name: string | null; value: string | null; priority: number } }>('mail_get');
  if (!data) return <Loading />;
  const { domain, error, dns } = data;
  const rows = [['Type', dns.type], ['Name', dns.name ?? `in.${opened}`], ['Value', dns.value ?? opened], ['Priority', String(dns.priority)]];
  return (
    <div className="flex flex-col gap-3 text-[13px]">
      {error && <Note kind="bad">{error}</Note>}
      {domain ? <p>It takes emails for <code>{domain}</code>. A box gets its addresses in its settings.</p> : <Note>The hub does not know its own name, so it takes no emails. Start it with <Copyable text={`GRIMBOX_PUBLIC_URL=https://${opened}`} /></Note>}
      <p className="text-muted-foreground">Emails find it by this record, which you add where your domain is managed. Port 25 of the server has to be open.</p>
      <dl className="grid w-fit grid-cols-[auto_1fr] items-center gap-x-6 gap-y-1.5" data-testid="dns">
        {rows.map(([name, value]) => <div key={name} className="contents"><dt className="text-muted-foreground">{name}</dt><dd><Copyable text={value} /></dd></div>)}
      </dl>
    </div>
  );
}

export function SettingsPage() {
  const { data, error } = useOp<{ approval_wait_s: number; calls_per_hour: number; journal_days: number }>('settings_get');
  const [form, setForm] = useState<{ calls: string; minutes: string; days: string }>();
  useEffect(() => { if (data && !form) setForm({ calls: String(data.calls_per_hour), minutes: String(data.approval_wait_s / 60), days: String(data.journal_days) }); }, [data]);
  const save = (e: FormEvent) => {
    e.preventDefault();
    void run('settings_update', { calls_per_hour: Number(form!.calls), approval_wait_s: Math.round(Number(form!.minutes) * 60), journal_days: Number(form!.days) }, 'Settings saved');
  };
  return (
    <Page title="Settings" actions={<Button size="sm" variant="outline" onClick={() => signOut()}><LogOut />Sign out</Button>}>
      {error && <Note kind="bad">{error.message}</Note>}
      <div className="max-w-[620px]">
        <Section title="Claude" description="All boxes use this sign-in, and none of them gets to see it. A box that has a token or a key among its variables signs in with that.">
          <SignInState />
        </Section>
        <Section title="Mail"><Mail /></Section>
        {form && (
          <Section title="Limits">
            <form className="flex flex-col gap-4" onSubmit={save}>
              <Field label="Calls of a tool within an hour" hint="So often a box can call each tool of another before you are asked. A webhook takes as many requests and refuses the others. A box can say another limit for what it offers.">
                <Input type="number" min={1} max={999_999} required name="calls-per-hour" className="max-w-[160px]" value={form.calls} onChange={(e) => setForm({ ...form, calls: e.target.value })} />
              </Field>
              <Field label="What needs approval waits, in minutes" hint="After that the call fails, and Claude is told so.">
                <Input type="number" min={0.1} step="any" name="approval-wait" className="max-w-[160px]" value={form.minutes} onChange={(e) => setForm({ ...form, minutes: e.target.value })} />
              </Field>
              <Field label="The journal is kept, in days" hint="Older entries are deleted, and emails with them.">
                <Input type="number" min={1} name="retention" className="max-w-[160px]" value={form.days} onChange={(e) => setForm({ ...form, days: e.target.value })} />
              </Field>
              <div><Button type="submit" variant="outline">Save</Button></div>
            </form>
          </Section>
        )}
      </div>
    </Page>
  );
}
