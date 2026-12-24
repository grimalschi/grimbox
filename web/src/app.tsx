// The web interface: the sign-in page, then the sections inside the shell.
import type { ComponentType } from 'react';
import { Navigate, Route, Routes, useParams } from 'react-router';
import { useOp, useSession } from '@/lib/api.ts';
import { Shell } from '@/components/shell.tsx';
import { SignInPage } from '@/pages/sign-in.tsx';
import { EndpointsPage } from '@/pages/endpoints.tsx';
import { EndpointPage } from '@/pages/endpoint.tsx';
import { ConnectionsPage } from '@/pages/connections.tsx';
import { ConnectionPage } from '@/pages/connection.tsx';
import { NewConnectionPage } from '@/pages/connection-new.tsx';
import { ServersPage } from '@/pages/servers.tsx';
import { ServerPage } from '@/pages/server.tsx';
import { AgentsPage } from '@/pages/agents.tsx';
import { AgentPage, LastAgent } from '@/pages/agent.tsx';
import { AgentSettingsPage } from '@/pages/agent-settings.tsx';
import { AgentBrowserPage, AgentTerminalPage } from '@/pages/agent-window.tsx';
import { FunctionsPage } from '@/pages/functions.tsx';
import { FunctionPage } from '@/pages/function.tsx';
import { MailboxesPage } from '@/pages/mailboxes.tsx';
import { MailboxPage } from '@/pages/mailbox.tsx';
import { SchedulePage } from '@/pages/schedule.tsx';
import { ApprovalsPage } from '@/pages/approvals.tsx';
import { JournalPage } from '@/pages/journal.tsx';
import { SettingsPage } from '@/pages/settings.tsx';
import { Empty, Page } from '@/components/page.tsx';

// The page of one thing starts afresh when it is opened for another.
function ById({ page: PageOf }: { page: ComponentType }) {
  const { id } = useParams();
  return <PageOf key={id ?? 'new'} />;
}

// The hub opens with its agents, if it has any.
function Home() {
  const { data, error } = useOp<any[]>('agent_list');
  if (!data && !error) return null;
  return <Navigate to={data?.length ? '/agents' : '/endpoints'} replace />;
}

export function App() {
  const session = useSession();
  if (!session.data) return null;
  if (!session.data.signed_in) return <SignInPage />;
  return (
    <Routes>
      <Route index element={<Home />} />
      <Route element={<Shell />}>
        {/* An agent has two pages: its interface, and its settings among everything that is managed. From
            these its browser and its terminal open. */}
        <Route path="agents" element={<LastAgent />} />
        <Route path="agents/:id" element={<ById page={AgentPage} />} />
        <Route path="manage/agents" element={<AgentsPage />} />
        <Route path="manage/agents/:id" element={<ById page={AgentSettingsPage} />} />
        <Route path="manage/agents/:id/browser" element={<ById page={AgentBrowserPage} />} />
        <Route path="manage/agents/:id/terminal" element={<ById page={AgentTerminalPage} />} />
        <Route path="endpoints" element={<EndpointsPage />} />
        <Route path="endpoints/:id" element={<ById page={EndpointPage} />} />
        <Route path="connections" element={<ConnectionsPage />} />
        <Route path="connections/new" element={<NewConnectionPage />} />
        <Route path="connections/:id" element={<ById page={ConnectionPage} />} />
        <Route path="servers" element={<ServersPage />} />
        <Route path="servers/new" element={<ServerPage />} />
        <Route path="servers/:id" element={<ById page={ServerPage} />} />
        <Route path="functions" element={<FunctionsPage />} />
        <Route path="functions/new" element={<FunctionPage />} />
        <Route path="functions/:id" element={<ById page={FunctionPage} />} />
        <Route path="mailboxes" element={<MailboxesPage />} />
        <Route path="mailboxes/:id" element={<ById page={MailboxPage} />} />
        <Route path="schedule" element={<SchedulePage />} />
        <Route path="approvals" element={<ApprovalsPage />} />
        <Route path="journal" element={<JournalPage />} />
        <Route path="settings" element={<SettingsPage />} />
        <Route path="*" element={<Page crumbs={[{ label: 'Not found' }]} title="Page not found"><Empty title="There is nothing at this address" /></Page>} />
      </Route>
    </Routes>
  );
}
