// The frame around every page: the sidebar, and the page beside it. The interface has two sides: on
// one the admin works with the agents and decides what they may do, on the other everything is managed.
import { useState, type ComponentType } from 'react';
import { Link, NavLink, Outlet, useLocation, useNavigate } from 'react-router';
import { Bot, Cable, CalendarClock, Ellipsis, LogOut, Mail, RotateCw, ScrollText, Server, Settings, ShieldCheck, SlidersHorizontal, SquareFunction, Waypoints } from 'lucide-react';
import { run, signOut, useOp } from '@/lib/api.ts';
import { plural } from '@/lib/format.ts';
import { cn } from '@/lib/utils.ts';
import { WaitingApproval } from '@/components/approval.tsx';
import { RunDot } from '@/components/tag.tsx';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu.tsx';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip.tsx';

type Icon = ComponentType<{ className?: string }>;

const LIST = 'flex min-h-0 flex-1 flex-col gap-px overflow-y-auto px-2 pt-1.5 pb-2';
const ROW = 'group flex h-[30px] shrink-0 items-center gap-2 rounded-md px-2 text-left text-[13.5px] font-medium text-sidebar-foreground transition-colors hover:bg-sidebar-accent aria-[current=page]:bg-sidebar-accent aria-[current=page]:text-foreground';

// One half of the switch between the sides. `waiting` is how many approval requests wait there.
function Side({ to, icon: Icon, label, open, waiting = 0 }: { to: string; icon: Icon; label: string; open: boolean; waiting?: number }) {
  const name = waiting ? `${label}: ${plural(waiting, 'approval')} waiting` : label;
  return (
    <Tooltip>
      <TooltipTrigger
        render={(
          <Link
            to={to}
            aria-label={name}
            aria-current={open || undefined}
            className="relative grid h-7 w-[34px] place-items-center rounded-lg text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring aria-current:bg-background aria-current:text-foreground aria-current:shadow-[0_0_0_1px_rgb(15_15_15/0.05),0_1px_2px_rgb(15_15_15/0.12)]"
          />
        )}
      >
        <Icon className="size-4" />
        {waiting > 0 && <span className="absolute -top-1 -right-1 z-10 grid h-[15px] min-w-[15px] place-items-center rounded-full bg-primary px-1 text-[10px] leading-none text-primary-foreground tabular-nums">{waiting}</span>}
      </TooltipTrigger>
      <TooltipContent side="bottom">{name}</TooltipContent>
    </Tooltip>
  );
}

// An agent: the state of its container, its name, and how many of its chats hold something new. The
// button of its menu takes the place of the number under the pointer; where there is none, the agent
// that is open has it all the time.
function Agent({ id, name, state, error, unread }: { id: number; name: string; state: string; error: string | null; unread: number }) {
  const navigate = useNavigate();
  const restart = async () => {
    await run('agent_restart', { id });
    // Its page opens the interface anew.
    if (location.pathname === `/agents/${id}`) navigate(location.pathname, { replace: true, state: { restarted: Date.now() } });
  };
  return (
    <div className="group/agent relative shrink-0">
      <NavLink to={`/agents/${id}`} className={cn(ROW, 'group-hover/agent:bg-sidebar-accent', unread > 9 ? 'pr-12' : 'pr-9')}>
        <RunDot state={state} error={error} />
        <span className="flex-1 truncate" title={name}>{name}</span>
        {unread > 0 && <span className="sr-only">{plural(unread, 'unread chat')}</span>}
      </NavLink>
      {unread > 0 && (
        <span aria-hidden data-testid="unread" className="pointer-events-none absolute top-1.5 right-2 rounded-[4px] bg-primary px-1.5 text-[11px] leading-[18px] text-primary-foreground tabular-nums group-hover/agent:invisible group-has-focus-visible/agent:invisible group-has-data-popup-open/agent:invisible pointer-coarse:group-has-aria-[current=page]/agent:invisible">
          {unread > 99 ? '99+' : unread}
        </span>
      )}
      <DropdownMenu>
        <DropdownMenuTrigger
          render={(
            <button
              type="button"
              aria-label={`More about ${name}`}
              className="absolute top-[3px] right-[3px] grid size-6 place-items-center rounded-[5px] text-muted-foreground opacity-0 outline-none hover:bg-foreground/8 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring group-hover/agent:opacity-100 group-has-focus-visible/agent:opacity-100 data-popup-open:opacity-100 pointer-coarse:group-has-aria-[current=page]/agent:opacity-100"
            />
          )}
        >
          <Ellipsis className="size-4" />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-40">
          <DropdownMenuItem onClick={() => navigate(`/manage/agents/${id}`)}><SlidersHorizontal />Settings</DropdownMenuItem>
          <DropdownMenuItem onClick={restart}><RotateCw />Restart</DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}

function Agents() {
  const { data } = useOp<any[]>('agent_list', undefined, { every: 4000 });
  return <nav className={LIST}>{data?.map((agent) => <Agent key={agent.id} {...agent} />)}</nav>;
}

// A section. `waiting` is how many of the things it lists wait for the admin; `attention` says in
// words what else in it needs a look, and shows as a dot.
function Section({ to, icon: Icon, label, waiting, attention }: { to: string; icon: Icon; label: string; waiting?: number; attention?: string }) {
  return (
    <NavLink to={to} className={ROW}>
      <Icon className="size-4 shrink-0 opacity-70 group-aria-[current=page]:opacity-100" />
      <span className="truncate">{label}</span>
      {!!waiting && (
        <span data-testid="count" className="ml-auto rounded-[4px] bg-primary px-1.5 text-[11px] leading-[18px] text-primary-foreground tabular-nums">{waiting}</span>
      )}
      {attention && (
        <Tooltip>
          <TooltipTrigger render={<span data-testid="attention" aria-label={attention} className="ml-auto grid size-5 place-items-center" />}>
            <span className="size-[7px] rounded-full bg-[#d9730d]" />
          </TooltipTrigger>
          <TooltipContent side="right">{attention}</TooltipContent>
        </Tooltip>
      )}
    </NavLink>
  );
}

function Sections() {
  const toReview = useOp<{ tools_to_review: number }>('summary_get', undefined, { every: 4000 }).data?.tools_to_review;
  return (
    <nav className={LIST}>
      <Section to="/manage/agents" icon={Bot} label="Agents" />
      <Section to="/functions" icon={SquareFunction} label="Functions" />
      <Section to="/mailboxes" icon={Mail} label="Mailboxes" />
      <div className="px-2 pt-4 pb-1 text-[11.5px] font-medium text-faint">MCP</div>
      <Section to="/endpoints" icon={Waypoints} label="Endpoints" />
      <Section to="/connections" icon={Cable} label="Connections" attention={toReview ? `${plural(toReview, 'tool')} to review` : undefined} />
      <Section to="/servers" icon={Server} label="Servers" />
      <Section to="/journal" icon={ScrollText} label="Journal" />
    </nav>
  );
}

export function Shell() {
  const { pathname } = useLocation();
  const waiting = useOp<{ waiting: any[] }>('approval_list', { ended: false }, { every: 3000 }).data?.waiting ?? [];
  const withAgents = /^\/(agents|schedule|approvals)/.test(pathname);
  // This side opens where it was left; the side of the agents opens with the last one, see LastAgent. The
  // browser and the terminal of an agent do not open again by themselves.
  const [managed, setManaged] = useState('/manage/agents');
  const here = pathname.replace(/\/(browser|terminal)$/, '');
  if (!withAgents && managed !== here) setManaged(here);
  return (
    <div className="flex h-screen overflow-hidden">
      <aside className="flex w-60 shrink-0 flex-col border-r bg-sidebar">
        <div className="flex h-11 shrink-0 items-center gap-2 pr-2 pl-3.5">
          <span className="grid size-[22px] place-items-center rounded-[5px] bg-foreground text-xs font-semibold text-background">_</span>
          <span className="text-sm font-semibold">grimbox</span>
          <div className="ml-auto flex rounded-lg bg-sidebar-accent">
            <Side to={pathname.startsWith('/agents') ? pathname : '/agents'} icon={Bot} label="Agents" open={withAgents} waiting={withAgents ? 0 : waiting.length} />
            <Side to={managed} icon={SlidersHorizontal} label="Manage" open={!withAgents} />
          </div>
        </div>
        {withAgents ? <Agents /> : <Sections />}
        <div className="relative">
          {/* The page that lists them all needs no other to show one. */}
          <WaitingApproval waiting={pathname === '/approvals' ? [] : waiting} />
          <nav className="flex flex-col gap-px px-2 pb-2">
            {withAgents ? (
              <>
                <Section to="/schedule" icon={CalendarClock} label="Schedule" />
                <Section to="/approvals" icon={ShieldCheck} label="Approvals" waiting={waiting.length} />
              </>
            ) : (
              <>
                <Section to="/settings" icon={Settings} label="Settings" />
                <button type="button" onClick={() => signOut()} className={ROW}>
                  <LogOut className="size-4 shrink-0 opacity-70" />
                  Sign out
                </button>
              </>
            )}
          </nav>
        </div>
      </aside>
      {/* `relative`: the hidden fields of checkboxes would make the whole page longer otherwise. */}
      <main className="relative min-w-0 flex-1 overflow-y-auto" id="main">
        <Outlet />
      </main>
    </div>
  );
}
