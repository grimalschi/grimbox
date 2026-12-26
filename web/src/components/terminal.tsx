// A terminal into a container: the sign-in of a connection, or the terminal of a box.
import { Suspense, lazy } from 'react';

type TerminalStatus = { state: 'starting' | 'open' | 'lost' | 'ended'; message: string };
export const STARTING: TerminalStatus = { state: 'starting', message: 'Starting…' };

// `operations` is how the names of its operations begin, `owner` the input that says whose container it is.
export type TerminalProps = { operations: 'signin' | 'box_terminal'; owner: Record<string, number>; onStatus: (status: TerminalStatus) => void; light?: boolean; className?: string };

const Terminal = lazy(() => import('@/components/xterm.tsx'));
export const ContainerTerminal = (props: TerminalProps) => <Suspense><Terminal {...props} /></Suspense>;
