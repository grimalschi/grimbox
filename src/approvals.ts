// Approvals (section 18): calls and sites about which the admin decides. What waits is only here, and goes when nobody
// waits for it any more. How it ended is in the journal.
import { get, getSettings, run } from './db.ts';

export type Ending = 'approved' | 'rejected' | 'timed out' | 'cancelled';
// Of sites there is one more choice: they come on the list for good (AP-6).
export type Decision = 'approve' | 'always' | 'reject';

// What is decided about (AP-1): a call as the server will receive it, or sites that a box wants to reach. Of a step
// of a session also the steps before it, and what came of the last one.
export type Request = { who: string } & (
  | { slot: string; tool: string; arguments: Record<string, unknown>; step?: string; before?: { step: string; arguments: object }[]; said?: unknown; sites?: undefined }
  | { sites: string[]; why?: string; time?: string }
);

// `boxId` is the box that asks, `signal` tells that nobody waits any more, and `putOnList` is for sites.
type Asked = { boxId?: number; signal?: AbortSignal; putOnList?: (sites: string[]) => void };
type Waiting = Asked & { request: Request; created_at: number; end: (how: Ending) => void };

// By the number of the entry in the journal that each belongs to.
const waiting = new Map<number, Waiting>();

export const isAskedBy = (id: number, boxId: number) => waiting.get(id)?.boxId === boxId;
export const listWaiting = () => [...waiting].map(([id, { request, created_at }]) => ({ id, request, created_at })).reverse();

// Asks the admin, and returns how that ended. When only some of the sites were approved, `request` names only these.
export function ask(id: number, request: Request, asked: Asked): Promise<Ending> {
  const { signal } = asked;
  run(`UPDATE journal SET approval = 'waiting' WHERE id = ?`, id);
  return new Promise((resolve) => {
    const end = (how: Ending) => {
      if (!waiting.delete(id)) return;
      clearTimeout(timer);
      signal?.removeEventListener('abort', leave);
      run('UPDATE journal SET approval = ? WHERE id = ?', how, id);
      resolve(how);
    };
    const leave = () => end('cancelled');
    const timer = setTimeout(() => end('timed out'), getSettings().approval_wait_s * 1000);
    waiting.set(id, { ...asked, request, created_at: Date.now(), end });
    if (signal?.aborted) leave(); else signal?.addEventListener('abort', leave);
  });
}

export const cancel = (id: number) => waiting.get(id)?.end('cancelled');

// Decides, and returns how the request stands afterwards: one that has ended stays as it is. With `chosen` only these
// of its sites are approved, and the others are rejected. Nothing is returned when there is nothing to decide so.
export function decide(id: number, decision: Decision, chosen?: string[]): { status: string } | undefined {
  const it = waiting.get(id);
  if (it) {
    const { request, putOnList } = it;
    if (!request.sites && (decision === 'always' || chosen)) return undefined;
    const approved = request.sites?.filter((site) => chosen?.includes(site) ?? true);
    if (decision === 'reject' || approved?.length === 0) it.end('rejected');
    else {
      if (request.sites) request.sites = approved!;
      if (decision === 'always') putOnList?.(approved!);
      it.end('approved');
    }
  }
  const row = get<{ approval: string }>('SELECT approval FROM journal WHERE id = ? AND approval IS NOT NULL', id);
  return row && { status: row.approval };
}
