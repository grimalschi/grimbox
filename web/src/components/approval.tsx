// An approval request that has come: it shows itself in the corner of whatever page is open.
import { useState, type MouseEvent } from 'react';
import { Link } from 'react-router';
import { X } from 'lucide-react';
import { toast } from 'sonner';
import { run } from '@/lib/api.ts';
import { Button } from '@/components/ui/button.tsx';

export async function decide(id: number, decision: 'approve' | 'reject'): Promise<void> {
  const request = await run<{ status: string }>('approval_decide', { id, decision });
  if (!request) return;
  // It may have ended a moment before.
  if (request.status === (decision === 'approve' ? 'approved' : 'rejected')) toast.success(decision === 'approve' ? 'Approved' : 'Rejected');
  else toast.error(`The request had ended before: ${request.status}.`);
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

// One request at a time, the one that has waited longest first. It does not take the keyboard from
// whoever is typing. One that is put off stays in the section Approvals.
export function WaitingApproval({ waiting }: { waiting: any[] }) {
  const [later, setLater] = useState<number[]>([]);
  const a = waiting.findLast((r) => !later.includes(r.id));
  return (
    <div aria-live="polite">
      {a && (
        <section
          key={a.id}
          aria-label="Approval request"
          className="absolute bottom-full left-2 z-20 mb-1 flex w-[340px] animate-in flex-col gap-2.5 rounded-xl border bg-popover p-3 shadow-[0_10px_32px_rgb(15_15_15/0.16)] duration-200 fade-in-0 slide-in-from-bottom-2"
        >
          <div className="flex items-start gap-2 pl-0.5">
            <div className="min-w-0 flex-1 leading-snug wrap-anywhere">
              <span className="font-semibold">{a.request.key.replace(/^Agent: /, '')}</span> wants to call
              <div className="font-mono text-[13px] font-semibold">{a.request.step ?? a.request.tool}</div>
              <div className="mt-0.5 text-xs text-muted-foreground">of {a.request.step && `${a.request.tool} of `}{a.request.connection}{a.function && `, sent to the function ${a.function}`}</div>
            </div>
            <Button size="icon-xs" variant="ghost" aria-label="Later" title="Later" {...keepFocus} onClick={() => setLater([...later, a.id])}><X /></Button>
          </div>
          <Before request={a.request} />
          <pre className="max-h-[45vh] overflow-auto rounded-lg bg-muted px-2.5 py-2 text-xs leading-relaxed whitespace-pre-wrap wrap-anywhere">{JSON.stringify(a.request.arguments, null, 2)}</pre>
          <FunctionSays a={a} />
          {a.function_error && <div className="line-clamp-2 text-xs text-destructive" title={a.function_error}>The approval function failed: {a.function_error}</div>}
          <div className="flex animate-[settle_600ms] items-center gap-1.5" {...keepFocus}>
            {waiting.length > 1 && <Link to="/approvals" className="rounded px-0.5 text-xs text-muted-foreground hover:text-foreground">{waiting.length - 1} more</Link>}
            <Button size="sm" variant="destructive" className="ml-auto" onClick={() => decide(a.id, 'reject')}>Reject</Button>
            <Button size="sm" onClick={() => decide(a.id, 'approve')}>Approve</Button>
          </div>
        </section>
      )}
    </div>
  );
}
