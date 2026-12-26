// The frame around every page: the sidebar with the boxes, and beside it a box or another page.
import { useEffect, useState, type ComponentType } from 'react';
import { NavLink, useLocation, useMatch, useOutlet } from 'react-router';
import { CalendarClock, ScrollText, Settings, ShieldCheck } from 'lucide-react';
import { useOp } from '@/lib/api.ts';
import { cn } from '@/lib/utils.ts';
import { WaitingApproval, type Waiting } from '@/components/approval.tsx';
import { BoxList, ROW } from '@/components/box-list.tsx';
import { useSides, WithSides } from '@/components/sides.tsx';
import { BoxPage } from '@/pages/box.tsx';

function Section({ to, icon: Icon, label, waiting }: { to: string; icon: ComponentType<{ className?: string }>; label: string; waiting?: number }) {
  return (
    <NavLink to={to} className={ROW}>
      <Icon className="size-4 shrink-0 opacity-70 group-aria-[current=page]:opacity-100" />
      <span className="truncate">{label}</span>
      {!!waiting && <span data-testid="count" className="ml-auto rounded-[4px] bg-primary px-1.5 text-[11px] leading-[18px] text-primary-foreground tabular-nums">{waiting}</span>}
    </NavLink>
  );
}

// The boxes that are open, in the order in which they were opened. One that is left stays for a while, so that whoever
// is back soon finds it as it was (CH-13).
const KEPT_MS = 30_000;
function useOpenBoxes(shown?: number): number[] {
  const [open, setOpen] = useState<number[]>([]);
  if (shown && !open.includes(shown)) setOpen([...open, shown]);
  useEffect(() => {
    const others = open.filter((id) => id !== shown);
    const timer = others.length ? setTimeout(() => setOpen((now) => now.filter((id) => !others.includes(id))), KEPT_MS) : undefined;
    return () => clearTimeout(timer);
  }, [shown]);
  return open;
}

function Sidebar({ waiting }: { waiting: number }) {
  const { over, turn } = useSides();
  return (
    <>
      {over === 'sidebar' && <div className="fixed inset-0 z-30 bg-black/30 md:hidden" onClick={() => turn('sidebar')} />}
      <aside className={cn('flex w-60 shrink-0 flex-col border-r bg-sidebar max-md:fixed max-md:inset-y-0 max-md:left-0 max-md:z-40 max-md:w-[min(300px,84vw)]', over !== 'sidebar' && 'max-md:hidden')}>
        <div className="flex h-11 shrink-0 items-center gap-2 pl-3.5">
          <span className="grid size-[22px] place-items-center rounded-[5px] bg-foreground text-xs font-semibold text-background">_</span>
          <span className="text-sm font-semibold">grimbox</span>
        </div>
        <BoxList />
        <nav className="flex flex-col gap-px px-2 pt-1 pb-2">
          <Section to="/approvals" icon={ShieldCheck} label="Approvals" waiting={waiting} />
          <Section to="/schedule" icon={CalendarClock} label="Schedule" />
          <Section to="/journal" icon={ScrollText} label="Journal" />
          <Section to="/settings" icon={Settings} label="Settings" />
        </nav>
      </aside>
    </>
  );
}

export function Shell() {
  const { pathname } = useLocation();
  const outlet = useOutlet();
  const waiting = useOp<Waiting[]>('approval_list', undefined, { every: 3000 }).data ?? [];
  const { params: { id, part = 'chats' } = {} } = useMatch('/boxes/:id/:part?/*') ?? {};
  const shown = id ? Number(id) : undefined;
  const boxes = useOpenBoxes(shown);
  return (
    <WithSides>
      <div className="flex h-dvh overflow-hidden">
        <Sidebar waiting={waiting.length} />
        <main className="relative min-w-0 flex-1" id="main">
          {/* `relative`: the hidden fields of checkboxes would make the whole page longer otherwise. */}
          {!shown && <div className="relative size-full overflow-y-auto">{outlet}</div>}
          {boxes.map((box) => <BoxPage key={box} id={box} part={box === shown ? part : undefined}>{box === shown && outlet}</BoxPage>)}
          {/* The page that lists them all needs no other to show one. */}
          <WaitingApproval waiting={pathname === '/approvals' ? [] : waiting} />
        </main>
      </div>
    </WithSides>
  );
}
