// What waits for the decision of the admin: it shows itself in the corner of whatever page is open.
import { useState, type MouseEvent, type ReactNode } from 'react';
import { Link } from 'react-router';
import { X } from 'lucide-react';
import { toast } from 'sonner';
import { run } from '@/lib/api.ts';
import { plural } from '@/lib/format.ts';
import { AdviceGiven, type Advice } from '@/components/advice.tsx';
import { Calls, FormOfCalls, Json, plain, type Form } from '@/components/json.tsx';
import { Button } from '@/components/ui/button.tsx';

// A call of a tool of a slot, of a session also one of its steps; more calls of a tool than its limit lets through; calls of
// one form, about which nobody is asked any more; or sites that a box wants to reach.
type OfTool = { who: string; slot: string; tool: string };
type Call = OfTool & { arguments: Record<string, unknown>; beyond?: string; step?: string; before?: { step: string; arguments: object }[]; said?: unknown };
type More = OfTool & { limit: string; always: string; made?: number; calls?: string[]; why?: string };
type Alike = OfTool & Form & { why: string };
type Sites = { who: string; sites: string[]; why: string; time?: string };
export type Waiting = { id: number; created_at: number; request: Call | More | Alike | Sites; advice: Advice[] };

type Decision = 'approve' | 'always' | 'reject';
// Decides a request. The sites that were taken out are rejected.
async function decide({ id, request }: Waiting, decision: Decision, out: string[]): Promise<void> {
  const sites = 'sites' in request && decision !== 'reject' ? request.sites.filter((site) => !out.includes(site)) : undefined;
  const ended = await run<{ status: string }>('approval_decide', { id, decision, ...(sites && { sites }) });
  if (!ended) return;
  // It may have ended a moment before.
  if (ended.status !== (decision === 'reject' ? 'rejected' : 'approved')) return void toast.error(`The request had ended before: ${ended.status}.`);
  toast.success(decision === 'reject' ? 'Rejected' : decision === 'always' ? 'Allowed always' : 'arguments' in request ? 'Approved' : 'Allowed');
}

// Which of the sites that were asked for are taken out, and what decides about the others.
export function useDecision(waiting: Waiting) {
  const { request } = waiting;
  const [out, setOut] = useState<string[]>([]);
  const turn = (site: string) => setOut(out.includes(site) ? out.filter((it) => it !== site) : [...out, site]);
  // A call is approved this one time, and calls of one form for good.
  const choices: Decision[] = 'arguments' in request ? ['approve'] : 'form' in request ? ['always'] : ['approve', 'always'];
  return { out, turn, choices, decide: (decision: Decision) => decide(waiting, decision, out) };
}
type Deciding = ReturnType<typeof useDecision>;

// The sites that are asked for. Each of several can be taken out, but not all.
function SitesAsked({ request: { sites, time }, deciding: { out, turn } }: { request: Sites; deciding: Deciding }) {
  const many = sites.length > 1;
  const isLast = sites.length - out.length === 1;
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
export const Reason = ({ request }: { request: Waiting['request'] }) => 'why' in request && request.why && <div className="text-[13px] leading-snug text-muted-foreground wrap-anywhere">“{request.why}”</div>;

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
  if ('sites' in request) return <SitesAsked request={request} deciding={deciding} />;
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

// One thing to decide at a time, the one that has waited longest first. One that is put off stays in the section
// Approvals.
export function WaitingApproval({ waiting }: { waiting: Waiting[] }) {
  const [later, setLater] = useState<number[]>([]);
  const next = waiting.findLast(({ id }) => !later.includes(id));
  return (
    <div aria-live="polite">
      {next && <Card key={next.id} waiting={next} others={waiting.length - 1} putOff={() => setLater([...later, next.id])} />}
    </div>
  );
}

// It does not take the keyboard from whoever is typing.
function Card({ waiting, others, putOff }: { waiting: Waiting; others: number; putOff: () => void }) {
  const deciding = useDecision(waiting);
  const { request } = waiting;
  return (
    <section
      aria-label="Approval request"
      className="fixed right-3 bottom-3 z-50 flex max-h-[calc(100dvh-24px)] w-[min(360px,calc(100vw-24px))] animate-in flex-col gap-2.5 rounded-xl border bg-popover p-3 shadow-[0_10px_32px_rgb(15_15_15/0.16)] duration-200 fade-in-0 slide-in-from-bottom-2"
    >
      <div className="flex shrink-0 items-start gap-2 pl-0.5">
        <div className="min-w-0 flex-1 leading-snug wrap-anywhere">
          <span className="font-semibold">{request.who}</span> {'sites' in request ? `wants to reach${request.sites.length > 1 ? ` ${request.sites.length} sites` : ''}` : wish(request)}
          {!('sites' in request) && (
            <>
              <div className="font-mono text-[13px] font-semibold">{('step' in request && request.step) || request.tool}</div>
              <div className="mt-0.5 text-xs text-muted-foreground">of {'step' in request && request.step && `${request.tool} of `}{request.slot}</div>
            </>
          )}
          <Reason request={request} />
        </div>
        <Button size="icon-xs" variant="ghost" aria-label="Later" title="Later" {...keepFocus} onClick={putOff}><X /></Button>
      </div>
      <Asked request={request} deciding={deciding} className={waiting.advice.length ? 'max-h-[30vh]' : 'max-h-[45vh]'} />
      <AdviceGiven advice={waiting.advice} className="max-h-[38vh] min-h-0 overflow-y-auto" />
      {/* What has just come is not decided by a click that was meant for the one before it. */}
      <div className="flex shrink-0 animate-[settle_600ms] items-center gap-1.5" {...keepFocus}>
        {others > 0 && <Link to="/approvals" className="rounded px-0.5 text-xs text-muted-foreground hover:text-foreground">{others} more</Link>}
        <span className="ml-auto" />
        <Decisions {...deciding} size="sm" />
      </div>
    </section>
  );
}
