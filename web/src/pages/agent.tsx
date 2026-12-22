// A hosted agent: its own interface, in a frame that keeps it apart from the pages of the hub.
import { useEffect } from 'react';
import { Link, Navigate, useLocation, useParams } from 'react-router';
import { useOp } from '@/lib/api.ts';
import { Empty, Note, Page } from '@/components/page.tsx';

const LAST = 'last-agent';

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
  // The sidebar keeps the list fresh.
  const agent = useOp<any[]>('agent_list').data?.find((a) => a.id === id);
  const { data: address, error } = useOp<{ value: string }>('secret_show', { kind: 'agent_address', id }, { every: 10_000 });
  const { state } = useLocation();
  useEffect(() => localStorage.setItem(LAST, String(id)), [id]);
  if (error) return <div className="p-4"><Note kind="bad">{error.message}</Note></div>;
  if (!agent || !address) return null;
  return (
    <iframe
      // The interface is opened anew after a restart.
      key={state?.restarted}
      title={agent.name}
      src={address.value}
      className="block size-full"
      sandbox="allow-scripts allow-forms allow-popups allow-popups-to-escape-sandbox allow-modals allow-downloads"
      allow="clipboard-write"
      // What is typed goes to the interface without a click on it first.
      onLoad={(e) => e.currentTarget.focus()}
    />
  );
}
