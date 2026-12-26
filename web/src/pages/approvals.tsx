// What waits for the decision of the admin. How others ended is in the journal.
import { Link } from 'react-router';
import { useOp } from '@/lib/api.ts';
import { ago } from '@/lib/format.ts';
import { Before, Decisions, Reasons, SitesAsked, useDecision, type Waiting } from '@/components/approval.tsx';
import { Empty, Loading, Note, Page } from '@/components/page.tsx';

function Request({ it }: { it: Waiting }) {
  const deciding = useDecision([it]);
  const { request, created_at } = it;
  const count = deciding.sites.length;
  return (
    <div className="rounded-xl border p-4" data-testid="approval">
      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
        <div className="min-w-0">
          <span className="font-mono text-[15px] font-semibold wrap-anywhere">{!request.sites ? request.step ?? request.tool : count > 1 ? `${count} sites` : 'A site'}</span>
          <div className="mt-1 text-[13px] text-muted-foreground">{!request.sites && <>of {request.step && `${request.tool} of `}{request.slot}, </>}for {request.who}, {ago(created_at)}</div>
        </div>
        <div className="flex shrink-0 gap-1.5"><Decisions {...deciding} /></div>
      </div>
      <div className="mt-3 flex flex-col gap-2">
        <Reasons group={[it]} />
        {request.sites ? <SitesAsked {...deciding} /> : (
          <>
            <Before request={request} />
            <pre className="max-h-72 overflow-auto rounded-lg bg-muted p-3 text-[12.5px] leading-relaxed whitespace-pre-wrap wrap-anywhere">{JSON.stringify(request.arguments, null, 2)}</pre>
          </>
        )}
      </div>
    </div>
  );
}

export function ApprovalsPage() {
  const { data, error } = useOp<Waiting[]>('approval_list', undefined, { every: 3000 });
  return (
    <Page title="Approvals" description={<>Calls that a slot lets through only when you approve them, and sites that a box wants to reach. How others ended is in the <Link to="/journal?outcome=approval" className="underline underline-offset-4">journal</Link>.</>}>
      {error && <Note kind="bad">{error.message}</Note>}
      {!data ? !error && <Loading /> : !data.length ? <Empty title="Nothing is waiting">What needs your approval appears here until you decide, or nobody waits for it any more.</Empty>
        : <div className="flex flex-col gap-3">{data.map((it) => <Request key={it.id} it={it} />)}</div>}
    </Page>
  );
}
