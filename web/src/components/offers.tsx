// What a box has published for others (OF-2): its slots with whoever is connected, and its webhooks. The box says all of
// that itself, in its file box.yaml, so here it is only looked at.
import type { ReactNode } from 'react';
import { Link } from 'react-router';
import { RefreshCw, Undo2 } from 'lucide-react';
import { run } from '@/lib/api.ts';
import { ago } from '@/lib/format.ts';
import { cn } from '@/lib/utils.ts';
import { Advisers, Advises } from '@/components/advisers.tsx';
import { useConfirm } from '@/components/confirm.tsx';
import type { Slot as Shown, Standing } from '@/components/connections.tsx';
import { CopyButton } from '@/components/fields.tsx';
import { Empty, Section } from '@/components/page.tsx';
import { RunDot, Tag } from '@/components/tag.tsx';
import { Button } from '@/components/ui/button.tsx';

export type Slot = Shown & { connections: (Standing & { box: { id: number; name: string } })[] };
export type Webhook = { id: number; name: string; title: string; description: string; answers: 'program' | 'claude'; ephemeral: boolean; limit: string; called_at: number | null; error: string | null };

const KIND: Record<string, string> = { server: 'MCP server', remote: 'Remote MCP server', claude: 'Claude answers', program: 'A program answers' };
const COPY = <Tag title="It works in a copy of the box, which is thrown away afterwards.">In a copy</Tag>;

// One thing that is published, with what there is to know about it.
function Entry({ name, title, tags, description, actions, children }: { name: string; title: string; tags?: ReactNode; description?: string; actions?: ReactNode; children?: ReactNode }) {
  return (
    <li data-entry={name} className="flex items-start gap-2 py-3 pl-1">
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <span className="font-medium">{title}</span>
          <span className="font-mono text-xs text-muted-foreground">{name}</span>
          {tags}
        </div>
        {description && <p className="mt-0.5 max-w-[720px] text-[13px] leading-snug text-muted-foreground">{description}</p>}
        {children}
      </div>
      {actions}
    </li>
  );
}
const List = ({ title, testid, children }: { title: string; testid: string; children: ReactNode }) => (
  <div className="mt-6 first:mt-0">
    <h3 className="mb-1.5 text-[13px] font-medium text-muted-foreground">{title}</h3>
    <ul className="divide-y border-y" data-testid={testid}>{children}</ul>
  </div>
);

function SlotEntry({ slot: s }: { slot: Slot }) {
  if (s.for_approvals) {
    return (
      <Entry name={s.name} title={s.title} description={s.description} tags={<><Tag title={s.behind}>{KIND[s.kind]}</Tag><Tag color="orange" title="It is for you: it gives advice about calls that need your approval.">Advice on approvals</Tag>{COPY}</>}>
        <Advises about={s.advises} />
      </Entry>
    );
  }
  return (
    <Entry
      name={s.name} title={s.title} description={s.description}
      tags={<><Tag title={s.behind}>{KIND[s.kind]}</Tag>{s.session && <Tag color="blue" title="Every answer says which steps are possible next.">Step by step</Tag>}{s.ephemeral && COPY}</>}
    >
      <ul className="mt-2 flex flex-col gap-1">
        {s.tools.map((t) => (
          <li key={t.name} className="flex min-w-0 items-center gap-2 text-[13px]" data-tool={t.name}>
            <span className={cn('shrink-0 font-mono text-[12.5px]', t.problem && 'text-muted-foreground line-through')}>{t.name}</span>
            {t.approval && <Tag color="orange">Approval</Tag>}
            {t.limit && <Tag>{t.limit}</Tag>}
            {t.input && <Tag color="purple" title={JSON.stringify(t.input)}>Restricted</Tag>}
            {t.problem ? <span className="truncate text-destructive">{t.problem}</span> : t.description && <span className="truncate text-muted-foreground">{t.description}</span>}
          </li>
        ))}
      </ul>
      <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-[13px] text-muted-foreground" data-testid="used-by">
        {s.connections.length ? 'Used by' : 'Nobody is connected. That is done on this page of the box that is to use it.'}
        {s.connections.map((c) => (
          <Link key={c.id} to={`/boxes/${c.box.id}/connections`} title={c.error ?? undefined} className="inline-flex items-center gap-1.5 text-foreground hover:underline"><RunDot state={c.state} error={c.error} />{c.box.name}</Link>
        ))}
      </div>
      {/* It is of use only where something needs approval, which a step of a session can. */}
      {(s.advisers.length > 0 || s.session || s.tools.some((t) => t.approval)) && <Advisers of={{ what: 'slot', id: s.id, name: s.name, title: s.title }} advisers={s.advisers} />}
    </Entry>
  );
}

function WebhookEntry({ webhook: w }: { webhook: Webhook }) {
  const confirm = useConfirm();
  const address = async () => (await run<{ value: string }>('secret_show', { kind: 'webhook_address', id: w.id }))?.value;
  const renew = async () => {
    if (await confirm({ title: 'Give it another address?', description: 'The one it has now answers nothing from then on.', action: 'Give another' })) await run('webhook_address_renew', { id: w.id }, 'It has another address');
  };
  return (
    <Entry
      name={w.name} title={w.title} description={w.description} tags={<><Tag>{KIND[w.answers]}</Tag>{w.ephemeral && COPY}<Tag title="More requests are refused.">{w.limit}</Tag></>}
      actions={(
        <>
          <CopyButton text={address} label="Copy its address" className="mt-1" />
          <Button type="button" size="icon-sm" variant="ghost" className="text-muted-foreground" title="Give it another address" aria-label={`Give ${w.name} another address`} onClick={renew}><RefreshCw /></Button>
        </>
      )}
    >
      <p className="mt-0.5 text-[13px] text-muted-foreground">{w.called_at ? `Called ${ago(w.called_at)}` : 'Not called yet. Whoever has its address can call it.'}</p>
      {w.error && <pre className="mt-1 max-h-40 overflow-auto text-xs whitespace-pre-wrap text-destructive">{w.error}</pre>}
    </Entry>
  );
}

export function Offers({ box: { id, published_at, can_go_back, slots, webhooks } }: { box: { id: number; published_at: number | null; can_go_back: boolean; slots: Slot[]; webhooks: Webhook[] } }) {
  const confirm = useConfirm();
  const goBack = async () => {
    if (await confirm({ title: 'Go back to the version before?', description: 'What the box offers is as it was before the last time, and so are its programs. This holds until the box publishes again. Its tasks stay as they are.', action: 'Go back' })) await run('box_restore', { id }, 'The version before holds again');
  };
  return (
    <Section
      title="What it offers" description={<>The box says this itself, in its file <code>box.yaml</code>: tell Claude in a chat what others should have of it.</>}
      actions={published_at && (
        <>
          <span className="text-[12.5px] text-muted-foreground">Published {ago(published_at)}</span>
          {can_go_back && <Button type="button" size="icon-sm" variant="ghost" title="Go back to the version before" aria-label="Go back to the version before" onClick={goBack}><Undo2 /></Button>}
        </>
      )}
    >
      {slots.length + webhooks.length === 0 && <Empty title="Nothing yet">It can show other boxes some tools of an MCP server, or answer them itself, and it can take requests of services outside.</Empty>}
      {slots.length > 0 && <List title="Slots, for other boxes" testid="slots">{slots.map((s) => <SlotEntry key={s.id} slot={s} />)}</List>}
      {webhooks.length > 0 && <List title="Webhooks, for services outside" testid="webhooks">{webhooks.map((w) => <WebhookEntry key={w.id} webhook={w} />)}</List>}
    </Section>
  );
}
