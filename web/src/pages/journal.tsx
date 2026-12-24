// The journal: every call, with filters. A row opens its details beside the list.
import { useEffect, useState } from 'react';
import { keepPreviousData, useInfiniteQuery } from '@tanstack/react-query';
import { Clock, KeyRound, Search, ShieldCheck, Waypoints, Wrench } from 'lucide-react';
import { op, run, useOp } from '@/lib/api.ts';
import { duration, plural, when } from '@/lib/format.ts';
import { Button } from '@/components/ui/button.tsx';
import { Input } from '@/components/ui/input.tsx';
import { Sheet, SheetContent, SheetDescription, SheetTitle } from '@/components/ui/sheet.tsx';
import { Choice } from '@/components/fields.tsx';
import { Empty, Loading, Note, Page, Properties, Property, table } from '@/components/page.tsx';
import { Tag, type TagColor } from '@/components/tag.tsx';

const OUTCOMES: [string, string][] = [
  ['', 'All outcomes'], ['ok', 'Succeeded'], ['not ok', 'Not succeeded'], ['refused', 'Refused'], ['tool error', 'Tool error'],
  ['failed', 'Failed'], ['rejected', 'Rejected'], ['timed out', 'Timed out'], ['cancelled', 'Cancelled'], ['code error', 'Code error'],
  ['running', 'In progress'], ['approval', 'Needed approval'],
];
const OUTCOME: Record<string, TagColor> = {
  ok: 'green', running: 'blue', refused: 'red', rejected: 'red', failed: 'red', 'tool error': 'orange', 'code error': 'orange', 'timed out': 'orange', cancelled: 'gray',
};
const APPROVAL: Record<string, TagColor> = { approved: 'green', rejected: 'red', 'timed out': 'orange', cancelled: 'gray', waiting: 'blue' };
const capital = (s: string) => s[0].toUpperCase() + s.slice(1);

function Outcome({ e }: { e: any }) {
  const label = e.outcome === 'ok' ? 'Succeeded' : e.outcome === 'running' ? (e.approval === 'waiting' ? 'Waiting' : 'In progress') : capital(e.outcome);
  return <Tag color={OUTCOME[e.outcome] ?? 'gray'}>{label}</Tag>;
}

function Approval({ e }: { e: any }) {
  if (!e.approval) return <span className="text-faint">—</span>;
  return <Tag color={APPROVAL[e.approval] ?? 'gray'}>{capital(e.approval)}</Tag>;
}

// What a hosted agent did and printed while it was called.
function Work({ text }: { text: string | null }) {
  if (!text) return null;
  return (
    <details className="mt-1.5" data-testid="work">
      <summary className="cursor-pointer text-xs text-muted-foreground select-none hover:text-foreground">What it did</summary>
      <pre className="mt-1.5 max-h-96 overflow-auto rounded-lg bg-muted p-3 text-xs leading-relaxed whitespace-pre-wrap wrap-anywhere">{text}</pre>
    </details>
  );
}

function Detail({ id }: { id: number }) {
  const [isOpen, setIsOpen] = useState(true);
  const { data: d, error } = useOp<any>('journal_get', { id }, { every: isOpen ? 2000 : undefined });
  useEffect(() => { if (d) setIsOpen(d.is_open); }, [d]);
  if (error) return <Note kind="bad">{error.message}</Note>;
  if (!d) return <Loading />;
  return (
    <div className="flex flex-col gap-6" data-testid="journal-detail">
      <div>
        <div className="flex flex-wrap items-center gap-2 pr-10">
          <SheetTitle className="font-mono text-lg font-semibold">{d.tool}</SheetTitle>
          <Outcome e={d} />
        </div>
        <SheetDescription className="mt-1 text-[13px]">{new Date(d.at).toLocaleString()}{d.duration_ms !== null && ` · took ${duration(d.duration_ms)}`}</SheetDescription>
        {d.is_open && <Button size="sm" variant="outline" className="mt-3" onClick={() => run('session_end', { id }, 'Session ended')}>End the session</Button>}
      </div>
      <Properties>
        {d.endpoint && <Property icon={Waypoints} label="Endpoint"><Tag mono>{d.endpoint}</Tag></Property>}
        <Property icon={KeyRound} label="Key">{d.key_label}</Property>
        {d.connection && <Property icon={Wrench} label="Connection">{d.connection}</Property>}
        {d.approval && <Property icon={ShieldCheck} label="Approval"><Approval e={d} /></Property>}
        {d.reason && <Property icon={Clock} label="Reason"><span className="whitespace-pre-wrap">{d.reason}</span></Property>}
      </Properties>
      <div>
        <h3 className="mb-2 text-[13px] font-semibold">{d.code ? 'Code' : 'Arguments'}</h3>
        <pre className="max-h-96 overflow-auto rounded-lg bg-muted p-3 text-[12.5px] leading-relaxed whitespace-pre-wrap">{d.code ?? JSON.stringify(d.arguments, null, 2)}</pre>
        <Work text={d.work} />
      </div>
      {d.children.length > 0 && (
        <div>
          <h3 className="mb-2 text-[13px] font-semibold">{d.code ? 'Tool calls made by the code' : 'Steps'}</h3>
          <div className="divide-y rounded-lg border">
            {d.children.map((c: any) => (
              <div key={c.id} className="px-3 py-2">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-mono text-[13px] font-medium">{c.tool}</span>
                  {d.code && <span className="text-xs text-muted-foreground">{c.connection}</span>}
                  <Outcome e={c} />
                  {c.approval && <Approval e={c} />}
                  <span className="ml-auto text-xs text-muted-foreground tabular-nums">{duration(c.duration_ms)}</span>
                </div>
                <div className="mt-1 truncate font-mono text-xs text-muted-foreground" title={JSON.stringify(c.arguments)}>{JSON.stringify(c.arguments)}</div>
                {c.reason && <div className="mt-1 text-xs text-muted-foreground">{c.reason}</div>}
                <Work text={c.work} />
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

const PAGE = 50;

export function JournalPage() {
  const [text, setText] = useState('');
  const [q, setQ] = useState('');
  const [endpoint, setEndpoint] = useState('');
  const [outcome, setOutcome] = useState('');
  const [open, setOpen] = useState<number | null>(null);
  const { data: endpoints } = useOp<any[]>('endpoint_list');
  // What is typed is searched for once the typing pauses.
  useEffect(() => { const t = setTimeout(() => setQ(text), 250); return () => clearTimeout(t); }, [text]);
  const filter = { ...(q && { q }), ...(endpoint && { endpoint }), ...(outcome && { outcome }) };
  // Entries come a page at a time; older pages are asked for by the last entry already shown.
  const { data, error, hasNextPage, fetchNextPage, isFetchingNextPage } = useInfiniteQuery<any[], Error>({
    queryKey: ['journal_read', filter],
    queryFn: ({ pageParam }) => op('journal_read', { ...filter, limit: PAGE, ...(pageParam ? { before: pageParam } : {}) }),
    initialPageParam: 0,
    getNextPageParam: (last) => (last.length === PAGE ? last[last.length - 1].id : undefined),
    placeholderData: keepPreviousData,
    refetchInterval: 5000,
  });
  const rows = data?.pages.flat();
  const filtered = !!(q || endpoint || outcome);
  return (
    <Page crumbs={[{ label: 'Journal' }]} title="Journal" description="Every call an agent made, refused ones included, with how approvals ended. Results are not stored." wide>
      <div className="mb-4 flex max-w-[860px] gap-2">
        <div className="relative flex-1">
          <Search className="absolute top-2 left-2.5 size-4 text-faint" />
          <Input name="search" className="pl-8" placeholder="Search tool, connection, key, arguments, code" value={text} onChange={(e) => setText(e.target.value)} />
        </div>
        <Choice name="endpoint" className="w-44" value={endpoint} onChange={setEndpoint} options={[{ value: '', label: 'All endpoints' }, ...(endpoints ?? []).map((e) => ({ value: e.name, label: e.name }))]} />
        <Choice name="outcome" className="w-44" value={outcome} onChange={setOutcome} options={OUTCOMES.map(([value, label]) => ({ value, label }))} />
      </div>
      {error && <Note kind="bad">{error.message}</Note>}
      {!rows ? !error && <Loading /> : !rows.length ? (
        <Empty title={filtered ? 'No entries match the filter' : 'No entries yet'}>Calls of tools appear here as agents make them.</Empty>
      ) : (
        <>
          <table className={table.wrap}>
            <thead>
              <tr>
                <th className={table.head}>Time</th>
                <th className={table.head}>Endpoint</th>
                <th className={table.head}>Key</th>
                <th className={table.head}>Tool</th>
                <th className={table.head}>Arguments</th>
                <th className={table.head}>Approval</th>
                <th className={table.head}>Outcome</th>
                <th className={`${table.head} text-right`}>Duration</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((e) => (
                <tr key={e.id} className={`${table.row} cursor-pointer`} onClick={() => setOpen(e.id)} data-testid="journal-row">
                  <td className={`${table.cell} whitespace-nowrap text-muted-foreground tabular-nums`}>{when(e.at)}</td>
                  <td className={table.cell}>{e.endpoint ? <Tag mono>{e.endpoint}</Tag> : <span className="text-faint">—</span>}</td>
                  <td className={`${table.cell} whitespace-nowrap`}>{e.key_label}</td>
                  <td className={table.cell}>
                    <span className="font-mono text-[13px] font-medium">{e.tool}</span>
                    <div className="text-xs text-muted-foreground">{e.code ? `${e.calls} tool call${e.calls === 1 ? '' : 's'}` : e.calls ? `${e.connection}, ${plural(e.calls, 'step')}` : e.connection}</div>
                  </td>
                  <td className={`${table.cell} max-w-[280px]`}><div className="truncate font-mono text-xs text-muted-foreground">{e.code ? e.code.split('\n')[0] : JSON.stringify(e.arguments)}</div></td>
                  <td className={table.cell}><Approval e={e} /></td>
                  <td className={table.cell}>
                    <Outcome e={e} />
                    {e.reason && e.outcome !== 'ok' && <div className="mt-1 max-w-[260px] truncate text-xs text-muted-foreground">{e.reason.split('\n')[0]}</div>}
                  </td>
                  <td className={`${table.cell} text-right whitespace-nowrap text-muted-foreground tabular-nums`}>{duration(e.duration_ms)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {hasNextPage && (
            <div className="mt-4 flex justify-center"><Button variant="outline" size="sm" disabled={isFetchingNextPage} onClick={() => fetchNextPage()}>Show older entries</Button></div>
          )}
        </>
      )}
      <Sheet open={open !== null} onOpenChange={(o) => { if (!o) setOpen(null); }}>
        <SheetContent className="gap-0 overflow-y-auto p-6 shadow-[0_0_0_1px_rgb(15_15_15/0.04),-8px_0_32px_rgb(15_15_15/0.08)] data-[side=right]:w-[680px] data-[side=right]:max-w-[94vw] data-[side=right]:border-l-0 data-[side=right]:sm:max-w-[680px]">
          {open !== null && <Detail id={open} />}
        </SheetContent>
      </Sheet>
    </Page>
  );
}
