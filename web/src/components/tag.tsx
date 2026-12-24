// Small coloured labels: what kind of thing something is and what state it is in.
import type { ReactNode } from 'react';
import { cn } from '@/lib/utils.ts';

const COLORS = {
  gray: 'bg-[#f1f1ef] text-[#6b6a66]',
  brown: 'bg-[#f4eeee] text-[#976d57]',
  orange: 'bg-[#fbecdd] text-[#c4680f]',
  yellow: 'bg-[#fbf3db] text-[#a67a23]',
  green: 'bg-[#edf3ec] text-[#3d7858]',
  blue: 'bg-[#e7f3f8] text-[#2f7299]',
  purple: 'bg-[#f6f3f9] text-[#8259a3]',
  red: 'bg-[#fdebec] text-[#c8423d]',
};
const DOTS: Record<keyof typeof COLORS, string> = {
  gray: 'bg-[#a4a39f]', brown: 'bg-[#b38871]', orange: 'bg-[#d9730d]', yellow: 'bg-[#cb912f]', green: 'bg-[#4f9872]',
  blue: 'bg-[#3d8cb8]', purple: 'bg-[#9a6dd7]', red: 'bg-[#d44c47]',
};

export type TagColor = keyof typeof COLORS;

export function Tag({ color = 'gray', mono, className, title, children }: { color?: TagColor; mono?: boolean; className?: string; title?: string; children: ReactNode }) {
  return (
    <span title={title} className={cn('inline-flex h-5 shrink-0 items-center gap-1 rounded-[4px] px-1.5 text-xs whitespace-nowrap', mono && 'font-mono text-[11.5px]', COLORS[color], className)}>
      {children}
    </span>
  );
}

// A state: a dot and a word.
export function Status({ color = 'gray', pulse, title, children }: { color?: TagColor; pulse?: boolean; title?: string; children: ReactNode }) {
  return (
    <span title={title} className={cn('inline-flex h-5 shrink-0 items-center gap-1.5 rounded-full pr-2 pl-1.5 text-xs whitespace-nowrap', COLORS[color])}>
      <span className={cn('size-1.5 rounded-full', DOTS[color], pulse && 'animate-pulse')} />
      {children}
    </span>
  );
}

const RUN: Record<string, [TagColor, string, boolean?]> = {
  asleep: ['gray', 'Asleep'],
  starting: ['blue', 'Starting', true],
  running: ['green', 'Running'],
  stopping: ['gray', 'Stopping', true],
  'signing in': ['purple', 'Signing in', true],
  terminal: ['purple', 'Terminal open', true],
};

const failed = (state: string, error?: string | null) => !!error && state === 'asleep';

// The state of the container of a connection, a function or an agent.
export function RunState({ state, error, signinNeeded }: { state: string; error?: string | null; signinNeeded?: boolean }) {
  if (signinNeeded) return <Status color="orange">Sign-in needed</Status>;
  if (failed(state, error)) return <Status color="red" title={error!}>Failed</Status>;
  const [color, label, pulse] = RUN[state] ?? ['gray', state];
  return <Status color={color} pulse={pulse}>{label}</Status>;
}

// The same where there is room for a dot only.
export function RunDot({ state, error }: { state: string; error?: string | null }) {
  const [color, label, pulse] = failed(state, error) ? ['red', 'Failed'] as const : RUN[state] ?? ['gray', state];
  return <span role="img" aria-label={label} title={label} className={cn('size-[7px] shrink-0 rounded-full', DOTS[color], pulse && 'animate-pulse')} />;
}

const KIND: Record<string, string> = { image: 'Image', files: 'Files', remote: 'Remote', hub: 'The hub itself', agent: 'Agent' };

export function KindTag({ kind }: { kind: string }) {
  return <Tag>{KIND[kind] ?? kind}</Tag>;
}
