// The journal: everything that was done for somebody, of all boxes or of one. A row opens its details beside the list.
import { useEffect, useState } from 'react';
import { useParams, useSearchParams } from 'react-router';
import { keepPreviousData, useInfiniteQuery } from '@tanstack/react-query';
import { Clock, Search, ShieldCheck, User, Wrench } from 'lucide-react';
import { op, useOp } from '@/lib/api.ts';
import { duration, plural, when } from '@/lib/format.ts';
import { Reasons, Verdict, type Advice } from '@/components/advice.tsx';
import { Choice } from '@/components/fields.tsx';
import { Empty, Loading, Note, Page, PartOfBox, Properties, Property, table } from '@/components/page.tsx';
import { Tag, type TagColor } from '@/components/tag.tsx';
import { Button } from '@/components/ui/button.tsx';
import { Input } from '@/components/ui/input.tsx';
import { Sheet, SheetContent, SheetDescription, SheetTitle } from '@/components/ui/sheet.tsx';

type Entry = {
  id: number; at: number; caller: string; called: string; tool: string; arguments: any; approval: string | null; outcome: string; reason: string | null; duration_ms: number | null;
};

const OUTCOMES: [string, string][] = [
  ['', 'All outcomes'], ['ok', 'Succeeded'], ['not ok', 'Not succeeded'], ['refused', 'Refused'], ['tool error', 'Tool error'],
  ['failed', 'Failed'], ['rejected', 'Rejected'], ['timed out', 'Timed out'], ['cancelled', 'Cancelled'], ['running', 'In progress'], ['approval', 'Needed approval'],
];
const OUTCOME: Record<string, TagColor> = { ok: 'green', running: 'blue', refused: 'red', rejected: 'red', failed: 'red', 'tool error': 'orange', 'timed out': 'orange', cancelled: 'gray' };
const APPROVAL: Record<string, TagColor> = { approved: 'green', rejected: 'red', 'timed out': 'orange', cancelled: 'gray', waiting: 'blue' };
const capital = (s: string) => s[0].toUpperCase() + s.slice(1);

function Outcome({ e }: { e: Entry }) {
  const label = e.outcome === 'ok' ? 'Succeeded' : e.outcome === 'running' ? (e.approval === 'waiting' ? 'Waiting' : 'In progress') : capital(e.outcome);
  return <Tag color={OUTCOME[e.outcome] ?? 'gray'}>{label}</Tag>;
}
const Approval = ({ e }: { e: Entry }) => e.approval && <Tag color={APPROVAL[e.approval] ?? 'gray'}>{e.approval === 'waiting' ? 'Waits for approval' : e.approval === 'approved' ? 'Approved' : `Approval: ${e.approval}`}</Tag>;

// What a box did and printed while it was called.
function Work({ text }: { text: string | null }) {
  if (!text) return null;
  return (
    <details className="mt-1.5" data-testid="work">
      <summary className="cursor-pointer text-xs text-muted-foreground select-none hover:text-foreground">What it did</summary>
      <pre className="mt-1.5 max-h-96 overflow-auto rounded-lg bg-muted p-3 text-xs leading-relaxed whitespace-pre-wrap wrap-anywhere">{text}</pre>
    </details>
  );
}

// What was said of a call while it waited for approval, and what was done for that.
type Given = Entry & { work: string | null; said: Pick<Advice, 'verdict' | 'why' | 'details'> };
const AdviceOf = ({ advice }: { advice: Given[] }) => advice.map(({ id, called, outcome, reason, work, said }) => (
  <div key={id} className="mt-1.5" data-testid="journal-advice">
    <div className="flex flex-wrap items-center gap-1.5">
      <Verdict verdict={said.verdict} failed={outcome !== 'running'} />
      <span className="text-xs text-muted-foreground">{called}</span>
    </div>
    <Reasons {...said} />
    {reason && <div className="mt-0.5 text-xs text-muted-foreground">{reason}</div>}
    <Work text={work} />
  </div>
));

function Detail({ id }: { id: number }) {
  const { data: d, error } = useOp<Entry & { work: string | null; advice: Given[]; steps: (Entry & { work: string | null; advice: Given[] })[] }>('journal_get', { id }, { every: 3000 });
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
      </div>
      <Properties>
        <Property icon={User} label="Who came">{d.caller}</Property>
        <Property icon={Wrench} label="To">{d.called}</Property>
        {d.approval && <Property icon={ShieldCheck} label="Approval"><Approval e={d} /></Property>}
        {d.reason && <Property icon={Clock} label="Reason"><span className="whitespace-pre-wrap">{d.reason}</span></Property>}
      </Properties>
      <div>
        <h3 className="mb-2 text-[13px] font-semibold">Arguments</h3>
        <pre className="max-h-96 overflow-auto rounded-lg bg-muted p-3 text-[12.5px] leading-relaxed whitespace-pre-wrap">{JSON.stringify(d.arguments, null, 2)}</pre>
        <Work text={d.work} />
      </div>
      {d.advice.length > 0 && <div><h3 className="text-[13px] font-semibold">Advice</h3><AdviceOf advice={d.advice} /></div>}
      {d.steps.length > 0 && (
        <div>
          <h3 className="mb-2 text-[13px] font-semibold">Steps</h3>
          <div className="divide-y rounded-lg border">
            {d.steps.map((step) => (
              <div key={step.id} className="px-3 py-2">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-mono text-[13px] font-medium">{step.tool}</span>
                  <Outcome e={step} />
                  <Approval e={step} />
                  <span className="ml-auto text-xs text-muted-foreground tabular-nums">{duration(step.duration_ms)}</span>
                </div>
                <div className="mt-1 truncate font-mono text-xs text-muted-foreground" title={JSON.stringify(step.arguments)}>{JSON.stringify(step.arguments)}</div>
                {step.reason && <div className="mt-1 text-xs text-muted-foreground">{step.reason}</div>}
                <AdviceOf advice={step.advice} />
                <Work text={step.work} />
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

const PAGE = 50;

// `box` is the one of which the entries are; without it one can be chosen.
function Journal({ box }: { box?: string }) {
  const [text, setText] = useState('');
  const [q, setQ] = useState('');
  const [params, setParams] = useSearchParams();
  const [open, setOpen] = useState<number>();
  const { data: boxes } = useOp<{ id: number; name: string }[]>('box_list', undefined, { enabled: !box });
  const of = box ?? params.get('box') ?? '';
  const outcome = params.get('outcome') ?? '';
  const choose = (what: string) => (value: string) => setParams((now) => { if (value) now.set(what, value); else now.delete(what); return now; }, { replace: true });
  // What is typed is searched for once the typing pauses.
  useEffect(() => { const t = setTimeout(() => setQ(text), 250); return () => clearTimeout(t); }, [text]);
  const filter = { ...(q && { q }), ...(of && { box_id: Number(of) }), ...(outcome && { outcome }) };
  // Entries come a page at a time; older pages are asked for by the last entry already shown.
  const { data, error, hasNextPage, fetchNextPage, isFetchingNextPage } = useInfiniteQuery<(Entry & { steps: number })[], Error>({
    queryKey: ['journal_read', filter],
    queryFn: ({ pageParam }) => op('journal_read', { ...filter, limit: PAGE, ...(pageParam ? { before: pageParam } : {}) }),
    initialPageParam: 0,
    getNextPageParam: (last) => (last.length === PAGE ? last[last.length - 1].id : undefined),
    placeholderData: keepPreviousData,
    refetchInterval: 5000,
  });
  const rows = data?.pages.flat();
  return (
    <>
      <div className="mb-4 flex flex-wrap gap-2">
        <div className="relative min-w-52 flex-1">
          <Search className="absolute top-2 left-2.5 size-4 text-faint" />
          <Input name="search" className="pl-8" placeholder="Search" value={text} onChange={(e) => setText(e.target.value)} />
        </div>
        {!box && <Choice name="box" className="w-44" value={of} onChange={choose('box')} options={[{ value: '', label: 'All boxes' }, ...(boxes ?? []).map((b) => ({ value: String(b.id), label: b.name }))]} />}
        <Choice name="outcome" className="w-44" value={outcome} onChange={choose('outcome')} options={OUTCOMES.map(([value, label]) => ({ value, label }))} />
      </div>
      {error && <Note kind="bad">{error.message}</Note>}
      {!rows ? !error && <Loading /> : !rows.length ? (
        <Empty title={q || outcome || of !== (box ?? '') ? 'No entries match the filter' : 'No entries yet'}>What is done for others appears here.</Empty>
      ) : (
        <div className="overflow-x-auto">
          <table className={table.wrap}>
            <thead><tr>{['Time', 'Who came', 'Tool', 'Arguments', 'Outcome', 'Duration'].map((head) => <th key={head} className={table.head}>{head}</th>)}</tr></thead>
            <tbody>
              {rows.map((e) => (
                <tr key={e.id} className={`${table.row} cursor-pointer`} onClick={() => setOpen(e.id)} data-testid="journal-row">
                  <td className={`${table.cell} whitespace-nowrap text-muted-foreground tabular-nums`}>{when(e.at)}</td>
                  <td className={`${table.cell} max-w-[200px]`}><div className="truncate">{e.caller}</div></td>
                  <td className={table.cell}>
                    <span className="font-mono text-[13px] font-medium">{e.tool}</span>
                    <div className="text-xs text-muted-foreground">{e.called}{e.steps > 0 && `, ${plural(e.steps, 'step')}`}</div>
                  </td>
                  <td className={`${table.cell} max-w-[280px]`}><div className="truncate font-mono text-xs text-muted-foreground">{JSON.stringify(e.arguments)}</div></td>
                  <td className={table.cell}>
                    <span className="flex flex-wrap gap-1"><Outcome e={e} />{e.approval !== 'waiting' && <Approval e={e} />}</span>
                    {e.reason && e.outcome !== 'ok' && <div className="mt-1 max-w-[260px] truncate text-xs text-muted-foreground">{e.reason.split('\n')[0]}</div>}
                  </td>
                  <td className={`${table.cell} whitespace-nowrap text-muted-foreground tabular-nums`}>{duration(e.duration_ms)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {hasNextPage && <div className="mt-4 flex justify-center"><Button variant="outline" size="sm" disabled={isFetchingNextPage} onClick={() => fetchNextPage()}>Show older entries</Button></div>}
        </div>
      )}
      <Sheet open={open !== undefined} onOpenChange={(o) => { if (!o) setOpen(undefined); }}>
        <SheetContent className="gap-0 overflow-y-auto p-6 shadow-[0_0_0_1px_rgb(15_15_15/0.04),-8px_0_32px_rgb(15_15_15/0.08)] data-[side=right]:w-[680px] data-[side=right]:max-w-[94vw] data-[side=right]:border-l-0 data-[side=right]:sm:max-w-[680px]">
          {open !== undefined && <Detail id={open} />}
        </SheetContent>
      </Sheet>
    </>
  );
}

export const JournalPage = () => <Page title="Journal" description="Every call of a tool, of a webhook and of a task, every request for sites, and what boxes have published, with how it went." wide><Journal /></Page>;
export const BoxJournalPage = () => <PartOfBox title="Journal" wide><Journal box={useParams().id} /></PartOfBox>;
