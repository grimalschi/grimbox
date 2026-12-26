// The two windows into a box, which open from its settings: its browser (BR-2) and its terminal (BX-10).
import { useEffect, useRef, useState } from 'react';
import { useNavigate, useParams } from 'react-router';
import { toast } from 'sonner';
import { op } from '@/lib/api.ts';
import { Button } from '@/components/ui/button.tsx';
import { useConfirm } from '@/components/confirm.tsx';
import { WindowPage } from '@/components/page.tsx';
import { Screen } from '@/components/screen.tsx';
import { ContainerTerminal, STARTING } from '@/components/terminal.tsx';
import { useBox } from '@/pages/box.tsx';

function useWindow() {
  const id = Number(useParams().id);
  const navigate = useNavigate();
  // Whoever goes back afterwards does not open it again.
  return { id, leave: () => navigate(`/boxes/${id}/settings`, { replace: true }) };
}

const Again = ({ onClick }: { onClick: () => void }) => <Button size="sm" variant="outline" onClick={onClick}>Open it again</Button>;

export function BoxBrowserPage() {
  const { id, leave } = useWindow();
  const name = useBox().data?.name;
  const [session, setSession] = useState<number>();
  const [why, setWhy] = useState<string>();
  const [doing, setDoing] = useState<'save' | 'reset'>();
  const confirm = useConfirm();
  // The browser closes with this page, also when that is left before it is open.
  const open = useRef<number>(undefined);
  const isLeft = useRef(false);
  const end = () => { if (open.current !== undefined) op('box_browser_end', { id, session: open.current }).catch(() => {}); };
  const start = async () => {
    setWhy(undefined);
    try {
      open.current = (await op<{ session: number }>('box_browser_start', { id })).session;
      if (isLeft.current) end(); else setSession(open.current);
    } catch (e) { setWhy((e as Error).message); }
  };
  useEffect(() => {
    void start();
    return () => { isLeft.current = true; end(); };
  }, []);
  // The last thing that is done with the session; then the browser closes.
  const finish = async (what: 'save' | 'reset', input: object, done: string) => {
    setDoing(what);
    try {
      await op(`box_browser_${what}`, { id, ...input });
      toast.success(done);
      leave();
    } catch (e) {
      toast.error((e as Error).message);
      setDoing(undefined);
    }
  };
  const save = () => finish('save', { session }, 'Session saved');
  const reset = async () => {
    const description = `The browser of ${name} forgets all cookies and everything that sites have stored in it. The box is signed out everywhere.`;
    if (await confirm({ title: 'Reset the session?', description, action: 'Reset' })) await finish('reset', {}, 'Session reset');
  };
  return (
    <WindowPage
      title="Browser"
      note="The box does not see what you do here."
      isStarting={session === undefined}
      over={why === undefined ? undefined : { why, again: <Again onClick={start} /> }}
      actions={(
        <>
          <Button size="sm" variant="outline" onClick={leave}>Cancel</Button>
          <Button size="sm" variant="outline" onClick={reset} disabled={!!doing}>{doing === 'reset' ? 'Resetting…' : 'Reset session and close'}</Button>
          <Button size="sm" onClick={save} disabled={session === undefined || !!doing}>{doing === 'save' ? 'Saving…' : 'Save session and close'}</Button>
        </>
      )}
    >
      {session !== undefined && (
        <Screen path={`/api/box_browser_screen/${id}/${session}`} onClosed={() => { open.current = undefined; setSession(undefined); setDoing(undefined); setWhy('The browser was closed.'); }} />
      )}
    </WindowPage>
  );
}

export function BoxTerminalPage() {
  const { id, leave } = useWindow();
  const [status, setStatus] = useState(STARTING);
  const [run, setRun] = useState(1);
  const again = () => { setStatus(STARTING); setRun(run + 1); };
  return (
    <WindowPage
      title="Terminal"
      note={status.state === 'lost' ? status.message : 'Everything else in the box goes on meanwhile.'}
      isStarting={status.state === 'starting'}
      over={status.state === 'ended' ? { why: status.message, again: <Again onClick={again} /> } : undefined}
      actions={<Button size="sm" variant="outline" onClick={leave}>Close</Button>}
    >
      {/* Claude Code has light colours in a new box. */}
      <ContainerTerminal key={run} operations="box_terminal" owner={{ id }} light className="min-h-0 flex-1" onStatus={setStatus} />
    </WindowPage>
  );
}
