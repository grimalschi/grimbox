// The frame around every page: the sidebar with the sections, and the page beside it.
import type { ComponentType } from 'react';
import { NavLink, Outlet } from 'react-router';
import { Cable, LogOut, ScrollText, Server, Settings, ShieldCheck, SquareFunction, Waypoints } from 'lucide-react';
import { signOut, useOp } from '@/lib/api.ts';
import { cn } from '@/lib/utils.ts';

type Summary = { approvals_waiting: number; tools_to_review: number };

function Item({ to, icon: Icon, label, count, urgent }: { to: string; icon: ComponentType<{ className?: string }>; label: string; count?: number; urgent?: boolean }) {
  return (
    <NavLink
      to={to}
      className={({ isActive }) => cn(
        'group flex h-[30px] items-center gap-2 rounded-md px-2 text-[13.5px] font-medium text-sidebar-foreground transition-colors hover:bg-sidebar-accent',
        isActive && 'bg-sidebar-accent text-foreground',
      )}
    >
      <Icon className="size-4 shrink-0 opacity-70 group-aria-[current=page]:opacity-100" />
      <span className="truncate">{label}</span>
      {!!count && (
        <span data-testid="count" className={cn('ml-auto rounded-[4px] px-1.5 text-[11px] leading-[18px] tabular-nums', urgent ? 'bg-primary text-primary-foreground' : 'bg-foreground/8 text-muted-foreground')}>
          {count}
        </span>
      )}
    </NavLink>
  );
}

function Group({ label }: { label: string }) {
  return <div className="px-2 pt-4 pb-1 text-[11.5px] font-medium text-faint">{label}</div>;
}

export function Shell() {
  const { data: summary } = useOp<Summary>('summary_get', undefined, { every: 4000 });
  return (
    <div className="flex h-screen overflow-hidden">
      <aside className="flex w-60 shrink-0 flex-col border-r bg-sidebar">
        <div className="flex h-12 items-center gap-2 px-4">
          <span className="grid size-[22px] place-items-center rounded-[5px] bg-foreground text-xs font-semibold text-background">g</span>
          <span className="text-sm font-semibold">grimbox</span>
        </div>
        <nav className="flex flex-1 flex-col gap-px overflow-y-auto px-2 pb-2">
          <Group label="MCP" />
          <Item to="/endpoints" icon={Waypoints} label="Endpoints" />
          <Item to="/connections" icon={Cable} label="Connections" count={summary?.tools_to_review} />
          <Item to="/servers" icon={Server} label="Servers" />
          <div className="h-4" />
          <Item to="/functions" icon={SquareFunction} label="Functions" />
          <div className="h-4" />
          <Item to="/approvals" icon={ShieldCheck} label="Approvals" count={summary?.approvals_waiting} urgent />
          <Item to="/journal" icon={ScrollText} label="Journal" />
          <div className="mt-auto flex flex-col gap-px pt-4">
            <Item to="/settings" icon={Settings} label="Settings" />
            <button
              type="button"
              onClick={() => signOut()}
              className="flex h-[30px] items-center gap-2 rounded-md px-2 text-left text-[13.5px] font-medium text-sidebar-foreground transition-colors hover:bg-sidebar-accent"
            >
              <LogOut className="size-4 opacity-70" />
              Sign out
            </button>
          </div>
        </nav>
      </aside>
      <main className="min-w-0 flex-1 overflow-y-auto" id="main">
        <Outlet />
      </main>
    </div>
  );
}
