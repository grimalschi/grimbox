// The web interface: the sign-in page, then the boxes and what is about all of them.
import type { ComponentType } from 'react';
import { Route, Routes, useParams } from 'react-router';
import { useSession } from '@/lib/api.ts';
import { Empty, Page } from '@/components/page.tsx';
import { Shell } from '@/components/shell.tsx';
import { ApprovalsPage } from '@/pages/approvals.tsx';
import { LastBox } from '@/pages/box.tsx';
import { BoxConnectionsPage } from '@/pages/box-connections.tsx';
import { BoxSettingsPage } from '@/pages/box-settings.tsx';
import { BoxTasksPage } from '@/pages/box-tasks.tsx';
import { BoxBrowserPage, BoxTerminalPage } from '@/pages/box-window.tsx';
import { BoxPagePage } from '@/pages/box-page.tsx';
import { BoxJournalPage, JournalPage } from '@/pages/journal.tsx';
import { SchedulePage } from '@/pages/schedule.tsx';
import { SettingsPage } from '@/pages/settings.tsx';
import { SignInPage } from '@/pages/sign-in.tsx';

// What is about one box starts afresh when it is opened for another.
function OfBox({ page: PageOf }: { page: ComponentType }) {
  const { id, page } = useParams();
  return <PageOf key={`${id} ${page}`} />;
}

export function App() {
  const session = useSession();
  if (!session.data) return null;
  if (!session.data.signed_in) return <SignInPage />;
  return (
    <Routes>
      <Route element={<Shell />}>
        <Route index element={<LastBox />} />
        {/* The chats of a box stay where they are while something else of it is looked at, see BoxPage. */}
        <Route path="boxes/:id" />
        <Route path="boxes/:id/chats/:chat?" />
        <Route path="boxes/:id/pages/:page" element={<OfBox page={BoxPagePage} />} />
        <Route path="boxes/:id/tasks" element={<OfBox page={BoxTasksPage} />} />
        <Route path="boxes/:id/connections" element={<OfBox page={BoxConnectionsPage} />} />
        <Route path="boxes/:id/journal" element={<OfBox page={BoxJournalPage} />} />
        <Route path="boxes/:id/settings" element={<OfBox page={BoxSettingsPage} />} />
        <Route path="boxes/:id/browser" element={<OfBox page={BoxBrowserPage} />} />
        <Route path="boxes/:id/terminal" element={<OfBox page={BoxTerminalPage} />} />
        <Route path="schedule" element={<SchedulePage />} />
        <Route path="approvals" element={<ApprovalsPage />} />
        <Route path="journal" element={<JournalPage />} />
        <Route path="settings" element={<SettingsPage />} />
        <Route path="*" element={<Page title="Page not found"><Empty title="There is nothing at this address" /></Page>} />
      </Route>
    </Routes>
  );
}
