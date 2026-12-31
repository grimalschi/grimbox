// What boxes say of a call that waits for approval, for whoever decides (AP-12). All of it was written by a box, so what nobody
// would see in it is written out.
import { cn } from '@/lib/utils.ts';
import { plain } from '@/components/json.tsx';
import { Tag, type TagColor } from '@/components/tag.tsx';

type Said = { verdict?: 'approve' | 'reject' | 'unsure'; why?: string; details?: string };
export type Advice = Said & { box: string; title: string; failed?: string };

const VERDICT: Record<NonNullable<Said['verdict']>, [TagColor, string]> = { approve: ['green', 'Would approve'], reject: ['red', 'Would reject'], unsure: ['orange', 'Not sure'] };

export function Verdict({ verdict, failed }: { verdict?: Said['verdict']; failed?: boolean }) {
  const [color, label] = verdict ? VERDICT[verdict] : failed ? ['gray', 'No advice'] as const : ['blue', 'Looking into it…'] as const;
  return <Tag color={color}>{label}</Tag>;
}

// The reason, and the details for whoever opens them.
export function Reasons({ why, details }: Said) {
  return (
    <>
      {why && <div className="mt-0.5 text-[13px] leading-snug wrap-anywhere">{plain(why)}</div>}
      {details && (
        <details className="mt-0.5" data-testid="advice-details">
          <summary className="cursor-pointer text-xs text-muted-foreground select-none hover:text-foreground">Details</summary>
          <div className="mt-1 max-h-[30vh] overflow-auto rounded-lg bg-muted px-2.5 py-2 text-[12.5px] leading-relaxed whitespace-pre-wrap wrap-anywhere">{plain(details)}</div>
        </details>
      )}
    </>
  );
}

export function AdviceGiven({ advice, className }: { advice: Advice[]; className?: string }) {
  if (!advice.length) return null;
  return (
    <ul className={cn('flex flex-col gap-2', className)} aria-label="Advice" data-testid="advice">
      {advice.map(({ box, title, verdict, why, details, failed }, i) => (
        <li key={i} className="min-w-0">
          <div className="flex min-w-0 items-center gap-1.5">
            <Verdict verdict={verdict} failed={failed !== undefined} />
            <span className="truncate text-xs text-muted-foreground" title={`${title}, of ${box}`}>{title}, of {box}</span>
          </div>
          <Reasons why={why} details={details} />
          {failed !== undefined && <div className="mt-0.5 line-clamp-3 text-xs text-muted-foreground wrap-anywhere" title={failed}>{plain(failed)}</div>}
        </li>
      ))}
    </ul>
  );
}
