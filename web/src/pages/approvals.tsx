// Approvals: every request. The waiting ones can be decided here; the ended ones show how they ended.
import { Fragment } from 'react';
import { run, useOp } from '@/lib/api.ts';
import { ago, when } from '@/lib/format.ts';
import { Before, Decisions, endOf, FunctionSays, Reasons, SitesAsked, sitesOf, useDecision } from '@/components/approval.tsx';
import { CopyButton } from '@/components/fields.tsx';
import { Empty, Loading, Note, Page, Section, table } from '@/components/page.tsx';
import { Status, Tag, type TagColor } from '@/components/tag.tsx';

const ENDED: Record<string, TagColor> = { approved: 'green', allowed: 'green', rejected: 'red', 'timed out': 'orange', cancelled: 'gray' };

function Waiting({ a }: { a: any }) {
  const deciding = useDecision([a]);
  const count = deciding.sites.length;
  // An address decides the request, so the hub hands it out like a secret: only when asked.
  const address = (name: string) => async () => (await run<{ value: string }>('secret_show', { kind: 'approval_address', id: a.id, name }))?.value;
  return (
    <div className="rounded-xl border p-4" data-testid="approval">
      <div className="flex items-start justify-between gap-4">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-mono text-[15px] font-semibold wrap-anywhere">{!count ? a.request.step ?? a.request.tool : count > 1 ? `${count} sites` : 'Site'}</span>
            <Status color="orange" pulse>Waiting</Status>
          </div>
          <div className="mt-1 text-[13px] text-muted-foreground">
            {count ? a.request.key : <>of {a.request.step && `${a.request.tool} of `}{a.request.connection}{a.request.endpoint && <> · endpoint <code className="text-foreground">{a.request.endpoint}</code></>} · key {a.request.key}</>} · {ago(a.created_at)} · {a.function ? <>sent to the function <code className="text-foreground">{a.function}</code></> : 'waits for a person'}
          </div>
        </div>
        <div className="flex shrink-0 gap-1.5">
          <Decisions {...deciding} />
        </div>
      </div>
      <div className="mt-3 flex flex-col gap-2">
        <Reasons group={[a]} />
        {!count && <Before request={a.request} />}
        {count ? <SitesAsked {...deciding} /> : <pre className="max-h-72 overflow-auto rounded-lg bg-muted p-3 text-[12.5px] leading-relaxed whitespace-pre-wrap wrap-anywhere">{JSON.stringify(a.request.arguments, null, 2)}</pre>}
      </div>
      <div className="mt-3 empty:hidden"><FunctionSays a={a} /></div>
      {a.function_error && (
        <div className="mt-3">
          <Note kind="bad" title="The approval function failed, so the request waits for a person."><pre className="mt-1 text-xs whitespace-pre-wrap">{a.function_error}</pre></Note>
        </div>
      )}
      <div className="mt-3 flex items-center gap-3 text-[12.5px] text-muted-foreground">
        <span>To let someone else decide, give them an address:</span>
        <span className="flex items-center">{count ? 'Allow' : 'Approve'}<CopyButton text={address('approve')} label="Copy approve address" /></span>
        <span className="flex items-center">Reject<CopyButton text={address('reject')} label="Copy reject address" /></span>
      </div>
    </div>
  );
}

// What an ended request was for: the tool, or the sites, those struck out that were rejected.
function What({ a }: { a: any }) {
  const sites = sitesOf(a.request);
  return (
    <>
      <span className="font-mono text-[13px] wrap-anywhere">
        {sites?.join(', ') ?? a.request.step ?? a.request.tool}{sites && a.request.arguments.rejected?.map((site: string) => <Fragment key={site}>, <s className="text-muted-foreground">{site}</s></Fragment>)}
      </span>
      <div className="text-xs text-muted-foreground">{!sites ? `${a.request.step ? `${a.request.tool} of ` : ''}${a.request.connection}` : sites.length > 1 ? 'sites' : 'site'}</div>
    </>
  );
}

export function ApprovalsPage() {
  const { data, error } = useOp<{ waiting: any[]; ended: any[] }>('approval_list', undefined, { every: 3000 });
  return (
    <Page
      crumbs={[{ label: 'Approvals' }]}
      title="Approvals"
      description="Calls of tools that require approval, and sites that a container may reach only when somebody approves it. A request waits here until someone decides it, with the buttons or through one of its two addresses: whoever has an address can decide. If there is an approval function for it, the function is told about the request as well, and how it ended."
    >
      {error && <Note kind="bad">{error.message}</Note>}
      {!data ? !error && <Loading /> : (
        <>
          <Section title="Waiting">
            {!data.waiting.length ? (
              <Empty title="Nothing is waiting">A call or a site that needs approval appears here until it is decided, times out, or nobody waits for it any more.</Empty>
            ) : (
              <div className="flex flex-col gap-3">
                {data.waiting.map((a) => <Waiting key={a.id} a={a} />)}
              </div>
            )}
          </Section>
          {data.ended.length > 0 && (
            <Section title="Ended" description="The last requests that were decided, timed out or were cancelled.">
              <table className={table.wrap} data-testid="approvals-ended">
                <thead>
                  <tr>
                    <th className={table.head}>Ended</th>
                    <th className={table.head}>Tool or site</th>
                    <th className={table.head}>Endpoint</th>
                    <th className={table.head}>Key</th>
                    <th className={table.head}>Arguments</th>
                    <th className={table.head}>Asked</th>
                    <th className={table.head}>How it ended</th>
                  </tr>
                </thead>
                <tbody>
                  {data.ended.map((a) => (
                    <tr key={a.id} className={table.row}>
                      <td className={`${table.cell} whitespace-nowrap text-muted-foreground tabular-nums`}>{when(a.ended_at)}</td>
                      <td className={`${table.cell} max-w-[260px]`}><What a={a} /></td>
                      <td className={table.cell}>{a.request.endpoint ? <Tag mono>{a.request.endpoint}</Tag> : <span className="text-faint">—</span>}</td>
                      <td className={`${table.cell} whitespace-nowrap`}>{a.request.key}</td>
                      <td className={`${table.cell} max-w-[260px]`}><Reasons group={[a]} />{!sitesOf(a.request) && <div className="truncate font-mono text-xs text-muted-foreground" title={JSON.stringify(a.request.arguments)}>{JSON.stringify(a.request.arguments)}</div>}</td>
                      <td className={table.cell}>{a.function ? <Tag mono>{a.function}</Tag> : <span className="text-muted-foreground">A person</span>}
                        {a.message && <div className="mt-0.5 line-clamp-3 max-w-[220px] text-xs text-muted-foreground" title={a.message}>{a.message}</div>}
                        {a.function_error && <div className="mt-0.5 max-w-[220px] truncate text-xs text-destructive" title={a.function_error}>Failed: {a.function_error}</div>}
                      </td>
                      <td className={table.cell}><Tag color={ENDED[endOf(a)] ?? 'gray'}>{endOf(a)[0].toUpperCase() + endOf(a).slice(1)}</Tag></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </Section>
          )}
        </>
      )}
    </Page>
  );
}
