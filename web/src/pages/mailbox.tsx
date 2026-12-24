// One mailbox: its address, who reads it, and what came. An email opens beside the list.
import { useState } from 'react';
import { keepPreviousData, useInfiniteQuery } from '@tanstack/react-query';
import { Link, useNavigate, useParams } from 'react-router';
import { AtSign, Bot, Download, Ellipsis, Paperclip, ShieldCheck, Trash2, User } from 'lucide-react';
import { toast } from 'sonner';
import { op, run, useOp } from '@/lib/api.ts';
import { plural, size, when } from '@/lib/format.ts';
import { Button } from '@/components/ui/button.tsx';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu.tsx';
import { Sheet, SheetContent, SheetDescription, SheetTitle } from '@/components/ui/sheet.tsx';
import { useConfirm } from '@/components/confirm.tsx';
import { Copyable } from '@/components/fields.tsx';
import { Empty, Loading, Note, Page, Properties, Property, table } from '@/components/page.tsx';
import { Tag } from '@/components/tag.tsx';
import type { Mail } from '@/pages/mailboxes.tsx';

type Email = { id: number; at: number; sender: string; subject: string; confirmed: string | null; attachments: { name: string; size: number }[] };

const Unconfirmed = ({ label = 'Sender not confirmed' }: { label?: string }) => <Tag color="orange" title="The domain of the sender did not sign this email, so anybody can have written it.">{label}</Tag>;

// A text with its links to be opened. What a link says it is stands before it, so its address is shown.
const linked = (text: string) => text.split(/(https?:\/\/[^\s[\]<>"]+)/).map((part, i) => (i % 2
  ? <a key={i} href={part} target="_blank" rel="noreferrer" title={part} className="text-primary underline underline-offset-2">{part.length > 70 ? `${part.slice(0, 70)}…` : part}</a>
  : part));

// The text of an email. Where it has columns, which are at least three spaces apart, they stand below each other.
function Text({ children }: { children: string }) {
  return (
    <div className="flex flex-col gap-3.5 text-[13.5px] leading-relaxed" data-testid="email-text">
      {children.split(/\n{2,}/).map((part, i) => (
        <div key={i} className={/\S {3,}\S/.test(part) ? 'overflow-x-auto font-mono text-[12.5px] whitespace-pre' : 'whitespace-pre-wrap wrap-anywhere'}>{linked(part)}</div>
      ))}
    </div>
  );
}

// Who wrote, with the address on a line of its own: the name before it can say anything.
function Sender({ sender, confirmed }: Pick<Email, 'sender' | 'confirmed'>) {
  const [, name, address] = /^(.+) <(.+)>$/.exec(sender) ?? [];
  return (
    <>
      <div className="truncate" title={sender}>{name ?? sender}</div>
      {address && <div className="truncate text-xs text-muted-foreground" title={address}>{address}</div>}
      {!confirmed && <div className="mt-1"><Unconfirmed /></div>}
    </>
  );
}

async function download(id: number, name: string): Promise<void> {
  try {
    const { content } = await op<{ content: string }>('email_attachment_get', { id, name });
    // Of no type that a browser would open: it is a stranger's file.
    const address = URL.createObjectURL(new Blob([Uint8Array.from(atob(content), (c) => c.charCodeAt(0))], { type: 'application/octet-stream' }));
    Object.assign(document.createElement('a'), { href: address, download: name }).click();
    setTimeout(() => URL.revokeObjectURL(address), 60_000);
  } catch (e) {
    toast.error((e as Error).message);
  }
}

function Detail({ id }: { id: number }) {
  const { data: d, error } = useOp<Email & { text: string }>('email_get', { id });
  if (error) return <Note kind="bad">{error.message}</Note>;
  if (!d) return <Loading />;
  return (
    <div className="flex flex-col gap-6" data-testid="email">
      <div className="pr-10">
        <SheetTitle className="text-lg font-semibold wrap-anywhere">{d.subject}</SheetTitle>
        <SheetDescription className="mt-1 text-[13px]">{new Date(d.at).toLocaleString()}</SheetDescription>
      </div>
      <Properties>
        <Property icon={User} label="From"><span className="wrap-anywhere">{d.sender}</span></Property>
        <Property icon={ShieldCheck} label="Sender">{d.confirmed ? <Tag color="green">Confirmed by {d.confirmed}</Tag> : <Unconfirmed label="Not confirmed" />}</Property>
        {d.attachments.length > 0 && (
          <Property icon={Paperclip} label="Attached">
            {d.attachments.map((a) => <Button key={a.name} type="button" size="xs" variant="outline" className="max-w-full" onClick={() => download(d.id, a.name)}><Download /><span className="truncate">{a.name}</span><span className="text-muted-foreground">{size(a.size)}</span></Button>)}
          </Property>
        )}
      </Properties>
      {d.text ? <Text>{d.text}</Text> : <p className="text-[13px] text-muted-foreground">It has no text.</p>}
    </div>
  );
}

const PAGE = 50;

export function MailboxPage() {
  const id = Number(useParams().id);
  const { data: mail, error } = useOp<Mail>('mailbox_list', undefined, { every: 5000 });
  const [open, setOpen] = useState<number | null>(null);
  const confirm = useConfirm();
  const navigate = useNavigate();
  const { data, hasNextPage, fetchNextPage, isFetchingNextPage } = useInfiniteQuery<Email[], Error>({
    queryKey: ['email_list', id],
    queryFn: ({ pageParam }) => op('email_list', { mailbox_id: id, limit: PAGE, ...(pageParam ? { before: pageParam } : {}) }),
    initialPageParam: 0,
    getNextPageParam: (last) => (last.length === PAGE ? last[last.length - 1].id : undefined),
    placeholderData: keepPreviousData,
    refetchInterval: 5000,
  });
  const rows = data?.pages.flat();
  const mailbox = mail?.mailboxes.find((m) => m.id === id);
  const crumbs = [{ label: 'Mailboxes', to: '/mailboxes' }, { label: mailbox?.name ?? '…' }];
  if (error) return <Page crumbs={crumbs} title="Mailbox"><Note kind="bad">{error.message}</Note></Page>;
  if (!mail) return <Page crumbs={crumbs} title="…"><Loading /></Page>;
  if (!mailbox) return <Page crumbs={crumbs} title="Mailbox"><Empty title="There is no such mailbox" /></Page>;

  const remove = async () => {
    if (!(await confirm({ title: `Remove the mailbox ${mailbox.name}?`, description: `Its ${plural(mailbox.emails, 'email')} ${mailbox.emails === 1 ? 'is' : 'are'} deleted, and what is sent to its address is refused from then on.`, action: 'Remove' }))) return;
    if (await run('mailbox_remove', { id }, 'Mailbox removed')) navigate('/mailboxes');
  };
  return (
    <Page
      crumbs={crumbs}
      title={mailbox.name}
      actions={(
        <DropdownMenu>
          <DropdownMenuTrigger render={<Button size="icon-sm" variant="ghost" aria-label="More" />}><Ellipsis /></DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-52">
            <DropdownMenuItem variant="destructive" onClick={remove}><Trash2 />Remove mailbox</DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      )}
    >
      <Properties>
        <Property icon={AtSign} label="Address"><Copyable text={mailbox.address} /></Property>
        <Property icon={Bot} label="Read by">
          {mailbox.agents.length ? mailbox.agents.map((a) => <Link key={a.id} to={`/manage/agents/${a.id}`} className="rounded-[4px] bg-muted px-1.5 text-[13px] hover:underline">{a.name}</Link>) : <span className="text-muted-foreground">No agent yet. It is chosen in the settings of an agent.</span>}
        </Property>
      </Properties>
      <div className="mt-9">
        {!rows ? <Loading /> : !rows.length ? (
          <Empty title="No emails yet">Give the address to a service. What it sends appears here, such as the email with which it wants to have the address confirmed. If nothing comes, check the <Link to="/mailboxes" className="underline underline-offset-4">DNS record</Link>.</Empty>
        ) : (
          <>
            <table className={table.wrap}>
              <thead><tr><th className={table.head}>Time</th><th className={table.head}>From</th><th className={table.head}>Subject</th></tr></thead>
              <tbody>
                {rows.map((e) => (
                  <tr key={e.id} className={`${table.row} cursor-pointer`} onClick={() => setOpen(e.id)} data-testid="email-row">
                    <td className={`${table.cell} w-36 whitespace-nowrap text-muted-foreground tabular-nums`}>{when(e.at)}</td>
                    <td className={`${table.cell} w-[32%] max-w-0`}><Sender {...e} /></td>
                    <td className={`${table.cell} max-w-0`}>
                      <div className="truncate font-medium" title={e.subject}>{e.subject}</div>
                      {e.attachments.length > 0 && <div className="mt-0.5 flex items-center gap-1 text-xs text-muted-foreground"><Paperclip className="size-3 shrink-0" /><span className="truncate">{e.attachments.map((a) => a.name).join(', ')}</span></div>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            {hasNextPage && <div className="mt-4 flex justify-center"><Button variant="outline" size="sm" disabled={isFetchingNextPage} onClick={() => fetchNextPage()}>Show older emails</Button></div>}
          </>
        )}
      </div>
      <Sheet open={open !== null} onOpenChange={(o) => { if (!o) setOpen(null); }}>
        <SheetContent className="gap-0 overflow-y-auto p-6 shadow-[0_0_0_1px_rgb(15_15_15/0.04),-8px_0_32px_rgb(15_15_15/0.08)] data-[side=right]:w-[680px] data-[side=right]:max-w-[94vw] data-[side=right]:border-l-0 data-[side=right]:sm:max-w-[680px]">
          {open !== null && <Detail id={open} />}
        </SheetContent>
      </Sheet>
    </Page>
  );
}
