// An approval request that has come: it shows itself in the corner of whatever page is open.
import { useState, type MouseEvent } from 'react';
import { Link } from 'react-router';
import { X } from 'lucide-react';
import { toast } from 'sonner';
import { run } from '@/lib/api.ts';
import { Button } from '@/components/ui/button.tsx';

// The sites that a request is for, unless it is for a call: then it is of a connection.
export const sitesOf = (request: any): string[] | undefined => (request.connection ? undefined : request.arguments.sites);
// How a request ended, in the word of the button.
export const endOf = (a: any): string => (a.status === 'approved' && sitesOf(a.request) ? 'allowed' : a.status);

type Decision = 'approve' | 'always' | 'reject';
// Decides requests that stand together. The sites that were taken out are rejected.
async function decide(group: any[], decision: Decision, out: string[]): Promise<void> {
  const ended = await Promise.all(group.map(async ({ id, request }) => {
    const sites = sitesOf(request)?.filter((site) => !out.includes(site));
    const it = await run<{ status: string }>('approval_decide', { id, decision, ...(decision !== 'reject' && sites && { sites }) });
    const isRejected = decision === 'reject' || sites?.length === 0;
    return it && (it.status === (isRejected ? 'rejected' : 'approved') ? '' : it.status);
  }));
  if (ended.includes(undefined)) return;
  // It may have ended a moment before.
  const before = ended.find(Boolean);
  if (before) return void toast.error(`The request had ended before: ${before}.`);
  toast.success(decision === 'reject' ? 'Rejected' : decision === 'always' ? 'Allowed always, on the list now' : sitesOf(group[0].request) ? 'Allowed' : 'Approved');
}

// Decides a call.
export const decideCall = (a: any, decision: 'approve' | 'reject') => decide([a], decision, []);

// What was taken out of the sites that stand together, and what decides about them.
export function useDecision(group: any[]) {
  const [out, setOut] = useState<string[]>([]);
  const sites = [...new Set(group.flatMap((a) => sitesOf(a.request) ?? []))];
  const isLast = sites.filter((site) => !out.includes(site)).length === 1;
  const turn = (site: string) => setOut(out.includes(site) ? out.filter((it) => it !== site) : [...out, site]);
  return { sites, out, turn, isLast, decide: (decision: Decision) => decide(group, decision, out) };
}
type Deciding = ReturnType<typeof useDecision>;

// The sites that stand together. Each of several can be taken out, but not all.
export function SitesAsked({ sites, out, turn, isLast }: Deciding) {
  const many = sites.length > 1;
  return (
    <>
      <div className="flex max-h-[45vh] flex-wrap gap-1 overflow-auto">
        {sites.map((site) => (
          <button
            key={site}
            type="button"
            aria-pressed={!out.includes(site)}
            title={!many ? undefined : out.includes(site) ? 'Allow it with the others' : 'Reject it when the others are allowed'}
            disabled={!many || (isLast && !out.includes(site))}
            className="rounded-md bg-muted px-1.5 py-0.5 text-left font-mono text-[12.5px] leading-snug wrap-anywhere enabled:cursor-pointer enabled:hover:bg-accent aria-[pressed=false]:text-muted-foreground aria-[pressed=false]:line-through"
            onClick={() => turn(site)}
          >
            {site}
          </button>
        ))}
      </div>
      <div className="text-xs text-muted-foreground">
        Allow holds until the container is stopped, Allow always puts the {many ? 'sites' : 'site'} on the list.{many && ' A click on a site takes it out.'}
      </div>
    </>
  );
}

// What an agent says that it needs the sites for: its own words, which prove nothing.
export function Reasons({ group }: { group: any[] }) {
  const reasons = new Set<string>(group.map((a) => sitesOf(a.request) && a.request.arguments.why).filter(Boolean));
  return [...reasons].map((why) => <div key={why} className="text-[13px] leading-snug text-muted-foreground wrap-anywhere">“{why}”</div>);
}

// The buttons that decide.
export function Decisions({ sites, decide, size }: Deciding & { size?: 'sm' }) {
  return (
    <>
      <Button size={size} variant="destructive" onClick={() => decide('reject')}>Reject</Button>
      <Button size={size} onClick={() => decide('approve')}>{sites.length ? 'Allow' : 'Approve'}</Button>
      {sites.length > 0 && <Button size={size} variant="outline" onClick={() => decide('always')}>Allow always</Button>}
    </>
  );
}

// What the approval function thinks of a request, or that it is still thinking.
export function FunctionSays({ a }: { a: any }) {
  if (!a.message && !a.asking) return null;
  return (
    <div className="border-l-2 border-primary/50 pl-2.5 text-[13px] leading-snug wrap-anywhere" data-testid="function-says">
      <div className="text-xs text-muted-foreground">{a.function}</div>
      {a.message ? <div className="max-h-40 overflow-auto whitespace-pre-wrap">{a.message}</div> : <div className="animate-pulse text-muted-foreground">is looking at it…</div>}
    </div>
  );
}

// A text in quotes, and what is no text as JSON.
const textOf = (value: unknown) => (typeof value === 'string' ? `“${value}”` : JSON.stringify(value));

// Of a step of a session: every step before it, since the first may matter most, and what the agent
// said last.
export function Before({ request }: { request: any }) {
  if (!request.step) return null;
  const { before, said } = request;
  return (
    <div className="border-l-2 border-border pl-2.5 text-[13px] leading-snug wrap-anywhere" data-testid="before">
      {before.length > 5 && <div className="mb-0.5 font-medium">After {before.length} steps:</div>}
      <div className="max-h-44 overflow-y-auto">
        {before.map(({ step, arguments: args }: any, i: number) => {
          // A text stands in quotes, so that it cannot pass for one more value.
          const values = Object.entries(args).map(([name, value]) => `${name} ${JSON.stringify(value)}`).join(', ');
          return (
            // A long value does not push the other steps out of sight.
            <div key={i} className="line-clamp-2" title={values}>
              {before.length > 1 && <span className="mr-1.5 text-xs text-muted-foreground tabular-nums">{i + 1}</span>}
              <span className="font-mono text-xs">{step}</span> <span className="text-muted-foreground">{values}</span>
            </div>
          );
        })}
      </div>
      {said !== undefined && <div className="mt-0.5 line-clamp-4 text-muted-foreground" title={textOf(said)}>{textOf(said)}</div>}
    </div>
  );
}

// A press on a button that leaves the keyboard where it is, with an agent for example.
const keepFocus = { onMouseDown: (e: MouseEvent) => e.preventDefault() };

// One thing to decide at a time, the one that has waited longest first: a call, or all the sites that one
// container waits for. One that is put off stays in the section Approvals.
export function WaitingApproval({ waiting }: { waiting: any[] }) {
  const [later, setLater] = useState<number[]>([]);
  const groups = new Map<unknown, any[]>();
  for (const a of waiting.toReversed()) {
    const together = sitesOf(a.request) ? a.request.key : a.id;
    groups.set(together, [...groups.get(together) ?? [], a]);
  }
  const group = [...groups.values()].find((of) => of.some(({ id }) => !later.includes(id)));
  return (
    <div aria-live="polite">
      {group && <Card key={group[0].id} group={group} others={groups.size - 1} putOff={() => setLater([...later, ...group.map(({ id }) => id)])} />}
    </div>
  );
}

// It does not take the keyboard from whoever is typing.
function Card({ group, others, putOff }: { group: any[]; others: number; putOff: () => void }) {
  const deciding = useDecision(group);
  const [a] = group;
  const count = deciding.sites.length;
  return (
    <section
      aria-label="Approval request"
      className="absolute bottom-full left-2 z-20 mb-1 flex w-[340px] animate-in flex-col gap-2.5 rounded-xl border bg-popover p-3 shadow-[0_10px_32px_rgb(15_15_15/0.16)] duration-200 fade-in-0 slide-in-from-bottom-2"
    >
      <div className="flex items-start gap-2 pl-0.5">
        <div className="min-w-0 flex-1 leading-snug wrap-anywhere">
          <span className="font-semibold">{a.request.key.replace(/^Agent: /, '')}</span> wants to {!count ? 'call' : count > 1 ? `reach ${count} sites` : 'reach'}
          {!count && <div className="font-mono text-[13px] font-semibold">{a.request.step ?? a.request.tool}</div>}
          <div className="mt-0.5 text-xs text-muted-foreground empty:hidden">{[!count && `of ${a.request.step ? `${a.request.tool} of ` : ''}${a.request.connection}`, a.function && `sent to the function ${a.function}`].filter(Boolean).join(', ')}</div>
          <Reasons group={group} />
        </div>
        <Button size="icon-xs" variant="ghost" aria-label="Later" title="Later" {...keepFocus} onClick={putOff}><X /></Button>
      </div>
      {!count && <Before request={a.request} />}
      {count ? <SitesAsked {...deciding} /> : <pre className="max-h-[45vh] overflow-auto rounded-lg bg-muted px-2.5 py-2 text-xs leading-relaxed whitespace-pre-wrap wrap-anywhere">{JSON.stringify(a.request.arguments, null, 2)}</pre>}
      {group.map((it) => <FunctionSays key={it.id} a={it} />)}
      {a.function_error && <div className="line-clamp-2 text-xs text-destructive" title={a.function_error}>The approval function failed: {a.function_error}</div>}
      {/* A site that has just come is not decided by a click that was meant for the others. */}
      <div key={count} className="flex animate-[settle_600ms] items-center gap-1.5" {...keepFocus}>
        {others > 0 && <Link to="/approvals" className="rounded px-0.5 text-xs text-muted-foreground hover:text-foreground">{others} more</Link>}
        <span className="ml-auto" />
        <Decisions {...deciding} size="sm" />
      </div>
    </section>
  );
}
