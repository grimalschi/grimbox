// A hosted agent: its own interface, in a frame that keeps it apart from the pages of the hub.
import { useEffect } from 'react';
import { Link, Navigate, useLocation, useParams } from 'react-router';
import { knowOp, useOp } from '@/lib/api.ts';
import { SignInBar } from '@/components/claude.tsx';
import { Empty, Note, Page } from '@/components/page.tsx';

const LAST = 'last-agent';
const addressOf = (id: number) => ({ kind: 'agent_address', id });

// A page that is loaded at an agent has the address of the agent with it (`sendPage` of the hub).
const { openAgent } = window as { openAgent?: { id: number; address: string } };
if (openAgent) knowOp('secret_show', addressOf(openAgent.id), { value: openAgent.address });

const SANDBOX = 'allow-scripts allow-forms allow-popups allow-popups-to-escape-sandbox allow-modals allow-downloads';

// The side of the agents opens with the one that was open last.
export function LastAgent() {
  const { data, error } = useOp<any[]>('agent_list');
  if (!data && !error) return null;
  const last = data?.find((a) => String(a.id) === localStorage.getItem(LAST)) ?? data?.[0];
  if (last) return <Navigate to={`/agents/${last.id}`} replace />;
  return (
    <Page crumbs={[{ label: 'Agents' }]} title="Agents">
      <Empty title="No agents yet">Create one under <Link to="/manage/agents" className="underline underline-offset-4">Manage</Link>.</Empty>
    </Page>
  );
}

export function AgentPage() {
  const id = Number(useParams().id);
  // The sidebar keeps the list fresh. The frame does not wait for it.
  const agent = useOp<any[]>('agent_list').data?.find((a) => a.id === id);
  const { data: address, error } = useOp<{ value: string }>('secret_show', addressOf(id), { every: 10_000 });
  const { state } = useLocation();
  useEffect(() => localStorage.setItem(LAST, String(id)), [id]);
  if (error) return <div className="p-4"><Note kind="bad">{error.message}</Note></div>;
  if (!address) return null;
  return (
    <div className="flex size-full flex-col">
      {agent?.needs_signin && <SignInBar />}
      <iframe
        // The interface is opened anew after a restart.
        key={state?.restarted}
        title={agent?.name ?? 'Agent'}
        src={address.value}
        className="block min-h-0 w-full flex-1"
        // At a name of its own the interface is a stranger to the hub anyway, and may use the browser's storage.
        sandbox={new URL(address.value).origin === location.origin ? SANDBOX : `${SANDBOX} allow-same-origin`}
        allow="clipboard-write"
        // What is typed goes to the interface without a click on it first, unless the hub needs the keyboard just then:
        // an agent that is starting is loaded again and again.
        onLoad={(e) => { if (!document.querySelector('[data-dragging], input:focus, [role=menu], [role=alertdialog]')) e.currentTarget.focus(); }}
      />
    </div>
  );
}
