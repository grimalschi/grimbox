// The side of the agents. The interface of the one that is open is in a frame of the shell, see AgentFrames.
import { useEffect } from 'react';
import { Link, Navigate, useParams } from 'react-router';
import { useOp } from '@/lib/api.ts';
import { Empty, Page } from '@/components/page.tsx';

const LAST = 'last-agent';

// It opens with the agent that was open last.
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
  const { id } = useParams();
  useEffect(() => localStorage.setItem(LAST, id!), [id]);
  return null;
}
