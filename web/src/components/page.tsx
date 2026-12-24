// The parts every page is made of: the bar with where you are, the title, sections and a list of properties.
import type { ComponentType, ReactNode } from 'react';
import { Link } from 'react-router';
import { cn } from '@/lib/utils.ts';

export type Crumb = { label: string; to?: string };

// The bar at the top of a page: where you are, what there is to know about it, and what can be done here.
function Bar({ crumbs, note, actions }: { crumbs: Crumb[]; note?: ReactNode; actions?: ReactNode }) {
  return (
    <header className="sticky top-0 z-10 flex h-11 shrink-0 items-center gap-4 bg-background/85 px-3 backdrop-blur-sm">
      <nav className="flex min-w-0 items-center text-[13px] text-muted-foreground" aria-label="Where you are">
        {crumbs.map((c, i) => (
          <span key={i} className="flex min-w-0 items-center">
            {i > 0 && <span className="px-0.5 text-faint">/</span>}
            {c.to
              ? <Link to={c.to} className="truncate rounded px-1.5 py-0.5 transition-colors hover:bg-accent hover:text-foreground">{c.label}</Link>
              : <span className="truncate px-1.5 py-0.5 text-foreground">{c.label}</span>}
          </span>
        ))}
      </nav>
      {note && <span className="min-w-0 shrink-99 truncate text-[13px] text-faint" data-testid="note">{note}</span>}
      {actions && <div className="ml-auto flex shrink-0 items-center gap-1.5">{actions}</div>}
    </header>
  );
}

export function Page({ crumbs, title, badge, description, actions, wide, children }: {
  crumbs: Crumb[];
  title: ReactNode;
  badge?: ReactNode;
  description?: ReactNode;
  actions?: ReactNode;
  wide?: boolean;
  children: ReactNode;
}) {
  return (
    <>
      <Bar crumbs={crumbs} actions={actions} />
      <div className={cn('mx-auto w-full px-12 pt-7 pb-28', wide ? 'max-w-[1280px]' : 'max-w-[1040px]')}>
        <div className="flex flex-wrap items-center gap-3">
          <h1 className="min-w-0 text-[28px] leading-9 font-bold wrap-anywhere">{title}</h1>
          {badge}
        </div>
        {description && <p className="mt-2 max-w-[720px] leading-relaxed text-muted-foreground">{description}</p>}
        <div className="mt-7">{children}</div>
      </div>
    </>
  );
}

// A page that is a window into an agent, from the bar to the edges: its browser or its terminal. When
// there is nothing to see any more, it says why in `over`.
export function WindowPage({ crumbs, note, actions, isStarting, over, children }: {
  crumbs: Crumb[];
  note?: ReactNode;
  actions: ReactNode;
  isStarting: boolean;
  over?: { why: string; again: ReactNode };
  children: ReactNode;
}) {
  return (
    <div className="flex h-full flex-col">
      <Bar crumbs={crumbs} note={note} actions={actions} />
      <div className="relative flex min-h-0 flex-1 flex-col border-t">
        {over ? (
          <div className="mx-auto mt-16 w-full max-w-[560px] px-6" data-testid="over">
            <Note action={over.again}><div className="max-h-80 overflow-auto whitespace-pre-wrap">{over.why}</div></Note>
          </div>
        ) : children}
        {isStarting && !over && <div className="absolute inset-0 grid place-items-center bg-background text-[13px] text-muted-foreground">Starting…</div>}
      </div>
    </div>
  );
}

export function Section({ title, description, actions, className, children }: { title: ReactNode; description?: ReactNode; actions?: ReactNode; className?: string; children: ReactNode }) {
  return (
    <section className={cn('mt-11 first:mt-0', className)}>
      <div className="mb-3 flex items-end justify-between gap-4">
        <div className="min-w-0">
          <h2 className="text-[15px] font-semibold">{title}</h2>
          {description && <p className="mt-1 max-w-[720px] text-[13px] leading-relaxed text-muted-foreground">{description}</p>}
        </div>
        {actions && <div className="flex shrink-0 items-center gap-1.5">{actions}</div>}
      </div>
      {children}
    </section>
  );
}

// What a thing is made of, one row each: a name on the left, its value on the right.
export function Properties({ children }: { children: ReactNode }) {
  return <dl className="grid grid-cols-[168px_minmax(0,1fr)] gap-x-3 gap-y-0.5">{children}</dl>;
}

export function Property({ icon: Icon, label, children }: { icon: ComponentType<{ className?: string }>; label: string; children: ReactNode }) {
  return (
    <>
      <dt className="flex h-8 items-center gap-2 text-muted-foreground">
        <Icon className="size-4 shrink-0 opacity-80" />
        <span className="truncate">{label}</span>
      </dt>
      <dd className="flex min-h-8 min-w-0 flex-wrap items-center gap-1.5 py-1">{children}</dd>
    </>
  );
}

export function Empty({ title, children, action }: { title: string; children?: ReactNode; action?: ReactNode }) {
  return (
    <div className="flex flex-col items-start gap-1 rounded-lg border border-dashed px-5 py-6">
      <div className="font-medium">{title}</div>
      {children && <p className="max-w-[560px] text-[13px] text-muted-foreground">{children}</p>}
      {action && <div className="mt-3">{action}</div>}
    </div>
  );
}

// A note inside a page: something went wrong, or something needs attention.
const NOTE = {
  info: 'border-[#d3e5ef] bg-[#f3f9fc] text-[#2f5d79]',
  warn: 'border-[#f5dfc4] bg-[#fdf6ec] text-[#8a5a16]',
  bad: 'border-[#f7d4d3] bg-[#fef5f5] text-[#a83a36]',
};

export function Note({ kind = 'info', title, children, action }: { kind?: keyof typeof NOTE; title?: ReactNode; children?: ReactNode; action?: ReactNode }) {
  return (
    <div className={cn('rounded-lg border px-4 py-3 text-[13px] leading-relaxed', NOTE[kind])}>
      {title && <div className="font-medium">{title}</div>}
      {children}
      {action && <div className="mt-2.5">{action}</div>}
    </div>
  );
}

export function Loading() {
  return <div className="h-24 animate-pulse rounded-lg bg-muted" />;
}

// The look of a list of things: thin lines, quiet headings, rows that can be opened.
export const table = {
  wrap: 'w-full border-collapse text-left',
  head: 'h-9 border-y px-2.5 text-[13px] font-normal whitespace-nowrap text-muted-foreground first:pl-1',
  row: 'group/row border-b transition-colors hover:bg-muted/70',
  cell: 'px-2.5 py-2.5 align-top first:pl-1',
};
