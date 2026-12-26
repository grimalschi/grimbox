// What waits for the decision of the admin: it shows itself in the corner of whatever page is open.
import { useState, type MouseEvent, type ReactNode } from 'react';
import { Link } from 'react-router';
import { X } from 'lucide-react';
import { toast } from 'sonner';
import { run } from '@/lib/api.ts';
import { plural } from '@/lib/format.ts';
import { Calls, FormOfCalls, Json, plain, type Form } from '@/components/json.tsx';
import { Button } from '@/components/ui/button.tsx';

// A call of a tool of a slot, of a session also one of its steps; more calls of a tool than its limit lets through; calls of
// one form, about which nobody is asked any more; or sites that a box wants to reach.
type OfTool = { who: string; slot: string; tool: string };
type Call = OfTool & { arguments: Record<string, unknown>; beyond?: string; step?: string; before?: { step: string; arguments: object }[]; said?: unknown };
type More = OfTool & { limit: string; always: string; made?: number; calls?: string[]; why?: string };
type Alike = OfTool & Form & { why: string };
type Sites = { who: string; sites: string[]; why?: string; time?: string };
export type Waiting = { id: number; created_at: number; request: Call | More | Alike | Sites };
const sitesOf = ({ request }: Waiting) => ('sites' in request ? request.sites : undefined);

type Decision = 'approve' | 'always' | 'reject';
// Decides requests that stand together. The sites that were taken out are rejected.
async function decide(group: Waiting[], decision: Decision, out: string[]): Promise<void> {
  const ended = await Promise.all(group.map(async (asked) => {
    const { id } = asked;
    const sites = sitesOf(asked)?.filter((site) => !out.includes(site));
    const it = await run<{ status: string }>('approval_decide', { id, decision, ...(decision !== 'reject' && sites && { sites }) });
    const isRejected = decision === 'reject' || sites?.length === 0;
    return it && (it.status === (isRejected ? 'rejected' : 'approved') ? '' : it.status);
  }));
  if (ended.includes(undefined)) return;
  // It may have ended a moment before.
  const before = ended.find(Boolean);
  if (before) return void toast.error(`The request had ended before: ${before}.`);
  toast.success(decision === 'reject' ? 'Rejected' : decision === 'always' ? 'Allowed always' : 'arguments' in group[0].request ? 'Approved' : 'Allowed');
}

// What was taken out of the sites that stand together, and what decides about them.
export function useDecision(group: Waiting[]) {
  const [out, setOut] = useState<string[]>([]);
  const sites = [...new Set(group.flatMap((it) => sitesOf(it) ?? []))];
  const isLast = sites.filter((site) => !out.includes(site)).length === 1;
  const turn = (site: string) => setOut(out.includes(site) ? out.filter((it) => it !== site) : [...out, site]);
  // For how long they are asked for, if that is the same for all.
  const times = new Set(group.map(({ request }) => ('sites' in request ? request.time : undefined)));
  const time = times.size === 1 ? [...times][0] : undefined;
  const { request } = group[0];
  // A call is approved this one time, and calls of one form for good.
  const choices: Decision[] = 'arguments' in request ? ['approve'] : 'form' in request ? ['always'] : ['approve', 'always'];
  return { sites, time, out, turn, isLast, choices, decide: (decision: Decision) => decide(group, decision, out) };
}
type Deciding = ReturnType<typeof useDecision>;

// The sites that stand together. Each of several can be taken out, but not all.
function SitesAsked({ sites, time, out, turn, isLast }: Deciding) {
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
        Allow holds {time ? `for ${time}` : 'until the container is stopped'}, Allow always puts the {many ? 'sites' : 'site'} on the list.{many && ' A click on a site takes it out.'}
      </div>
    </>
  );
}

// What a box says that it needs something for: its own words, which prove nothing.
export function Reasons({ group }: { group: Waiting[] }) {
  const reasons = new Set(group.map(({ request }) => ('why' in request ? request.why : undefined)).filter((why) => why !== undefined));
  return [...reasons].map((why) => <div key={why} className="text-[13px] leading-snug text-muted-foreground wrap-anywhere">“{why}”</div>);
}

// The buttons that decide.
export function Decisions({ choices, decide, size }: Deciding & { size?: 'sm' }) {
  return (
    <>
      <Button size={size} variant="destructive" onClick={() => decide('reject')}>Reject</Button>
      {choices.map((choice, i) => (
        <Button key={choice} size={size} variant={i ? 'outline' : 'default'} onClick={() => decide(choice)}>{choice === 'always' ? 'Allow always' : choices.length > 1 ? 'Allow' : 'Approve'}</Button>
      ))}
    </>
  );
}

// A text in quotes, and what is no text as JSON.
const textOf = (value: unknown) => plain(typeof value === 'string' ? `“${value}”` : JSON.stringify(value));

// Of a step of a session: every step before it, since the first may matter most, and what the box
// said last.
function Before({ request: { step, before = [], said } }: { request: Call }) {
  if (!step) return null;
  return (
    <div className="border-l-2 border-border pl-2.5 text-[13px] leading-snug wrap-anywhere" data-testid="before">
      {before.length > 5 && <div className="mb-0.5 font-medium">After {before.length} steps:</div>}
      <div className="max-h-44 overflow-y-auto">
        {before.map(({ step, arguments: args }, i) => {
          // A text stands in quotes, so that it cannot pass for one more value.
          const values = plain(Object.entries(args).map(([name, value]) => `${name} ${JSON.stringify(value)}`).join(', '));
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

const Hint = ({ children }: { children: ReactNode }) => <div className="text-xs text-muted-foreground">{children}</div>;

// What is decided about, as the server will receive it or as the box has asked for it.
export function Asked({ request, deciding, className }: { request: Waiting['request']; deciding: Deciding; className?: string }) {
  if ('sites' in request) return <SitesAsked {...deciding} />;
  if ('form' in request) return <FormOfCalls {...request} className={className} />;
  if ('limit' in request) {
    const { limit, always, made, calls } = request;
    const [count, period] = limit.split(' per ');
    const within = `within ${period === 'hour' ? 'an' : 'a'} ${period}`;
    return (
      <>
        {calls && <Calls calls={calls} about={`${plural(made!, 'call')} ${within}${made! > calls.length ? `, the last ${calls.length}` : ''}`} className={className} />}
        <Hint>The limit is {limit}. Allow lets {calls ? `${count} more` : always.split(' ')[0]} through {within} from now, Allow always raises the limit to {always}.</Hint>
      </>
    );
  }
  return (
    <>
      <Before request={request} />
      <Json value={request.arguments} className={className} />
      {request.beyond && <Hint>This goes beyond the limit of {request.beyond}.</Hint>}
    </>
  );
}

// What a box wants to do with a tool, whose name comes after it or is `its`.
export const wish = (request: Exclude<Waiting['request'], Sites>, its = ''): string =>
  ('form' in request ? `wants to call${its} without asking` : 'limit' in request ? `wants to make more calls of${its}` : `wants to call${its}`);

// A press on a button that leaves the keyboard where it is, with a chat for example.
const keepFocus = { onMouseDown: (e: MouseEvent) => e.preventDefault() };

// One thing to decide at a time, the one that has waited longest first: a call, or all the sites that one box waits
// for. One that is put off stays in the section Approvals.
export function WaitingApproval({ waiting }: { waiting: Waiting[] }) {
  const [later, setLater] = useState<number[]>([]);
  const groups = [...Map.groupBy(waiting.toReversed(), (it) => (sitesOf(it) ? it.request.who : it.id)).values()];
  const group = groups.find((of) => of.some(({ id }) => !later.includes(id)));
  return (
    <div aria-live="polite">
      {group && <Card key={group[0].id} group={group} others={groups.length - 1} putOff={() => setLater([...later, ...group.map(({ id }) => id)])} />}
    </div>
  );
}

// It does not take the keyboard from whoever is typing.
function Card({ group, others, putOff }: { group: Waiting[]; others: number; putOff: () => void }) {
  const deciding = useDecision(group);
  const { request } = group[0];
  const count = deciding.sites.length;
  return (
    <section
      aria-label="Approval request"
      className="fixed right-3 bottom-3 z-50 flex w-[min(360px,calc(100vw-24px))] animate-in flex-col gap-2.5 rounded-xl border bg-popover p-3 shadow-[0_10px_32px_rgb(15_15_15/0.16)] duration-200 fade-in-0 slide-in-from-bottom-2"
    >
      <div className="flex items-start gap-2 pl-0.5">
        <div className="min-w-0 flex-1 leading-snug wrap-anywhere">
          <span className="font-semibold">{request.who}</span> {'sites' in request ? `wants to reach${count > 1 ? ` ${count} sites` : ''}` : wish(request)}
          {!('sites' in request) && (
            <>
              <div className="font-mono text-[13px] font-semibold">{('step' in request && request.step) || request.tool}</div>
              <div className="mt-0.5 text-xs text-muted-foreground">of {'step' in request && request.step && `${request.tool} of `}{request.slot}</div>
            </>
          )}
          <Reasons group={group} />
        </div>
        <Button size="icon-xs" variant="ghost" aria-label="Later" title="Later" {...keepFocus} onClick={putOff}><X /></Button>
      </div>
      <Asked request={request} deciding={deciding} className="max-h-[45vh]" />
      {/* A site that has just come is not decided by a click that was meant for the others. */}
      <div key={count} className="flex animate-[settle_600ms] items-center gap-1.5" {...keepFocus}>
        {others > 0 && <Link to="/approvals" className="rounded px-0.5 text-xs text-muted-foreground hover:text-foreground">{others} more</Link>}
        <span className="ml-auto" />
        <Decisions {...deciding} size="sm" />
      </div>
    </section>
  );
}
