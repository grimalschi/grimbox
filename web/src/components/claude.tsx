// The sign-in to Claude that all hosted agents share. The hub makes it, so a person makes it here and not
// in an agent.
import { useEffect, useState, type FormEvent } from 'react';
import { ExternalLink } from 'lucide-react';
import { run, useOp } from '@/lib/api.ts';
import { cn } from '@/lib/utils.ts';
import { Button, buttonVariants } from '@/components/ui/button.tsx';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog.tsx';
import { Input } from '@/components/ui/input.tsx';
import { useConfirm } from '@/components/confirm.tsx';
import { Field } from '@/components/fields.tsx';
import { Loading } from '@/components/page.tsx';

type SignIn = { signed_in: boolean; refused: boolean; since: string | null };
const REFUSED = 'Claude does not accept the sign-in of the agents any more.';

function SignInDialog({ onClose }: { onClose: () => void }) {
  const [address, setAddress] = useState<string>();
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(true);
  const start = async () => {
    setBusy(true);
    setAddress(undefined);
    setAddress((await run<{ address: string }>('claude_signin_start'))?.address);
    setBusy(false);
  };
  useEffect(() => { void start(); }, []);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    if (await run('claude_signin_finish', { code }, 'Signed in to Claude')) return onClose();
    setBusy(false);
  };
  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent>
        <form onSubmit={submit} className="flex flex-col gap-4">
          <DialogHeader>
            <DialogTitle>Sign in to Claude</DialogTitle>
            <DialogDescription>Once for all agents, with your plan of Claude. It lasts for a year.</DialogDescription>
          </DialogHeader>
          {address ? (
            <>
              <a href={address} target="_blank" rel="noreferrer" className={cn(buttonVariants({ variant: 'outline' }))}>Open Claude<ExternalLink /></a>
              <Field label="Code" hint="Claude shows it when you have agreed.">
                <Input name="claude-code" autoComplete="off" required value={code} onChange={(e) => setCode(e.target.value)} />
              </Field>
            </>
          ) : busy ? <p className="text-[13px] text-muted-foreground">One moment. The first time it takes a little longer.</p> : null}
          <DialogFooter>
            {!busy && <Button type="button" variant="ghost" className="sm:mr-auto" onClick={start}>Start again</Button>}
            <Button type="button" variant="outline" onClick={onClose}>Cancel</Button>
            <Button type="submit" disabled={!address || busy}>{address && busy ? 'Signing in…' : 'Sign in'}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

// Above an agent that cannot do anything without it.
export function SignInBar() {
  const [open, setOpen] = useState(false);
  const { data } = useOp<SignIn>('claude_signin_get');
  if (!data) return null;
  return (
    <div className="flex shrink-0 items-center justify-between gap-3 border-b border-[#f5dfc4] bg-[#fdf6ec] py-2 pr-3 pl-4 text-[13px] text-[#8a5a16]" role="status">
      {data.refused ? REFUSED : 'The agents are not signed in to Claude yet.'}
      <Button size="sm" onClick={() => setOpen(true)}>Sign in</Button>
      {open && <SignInDialog onClose={() => setOpen(false)} />}
    </div>
  );
}

export function SignInState() {
  const [open, setOpen] = useState(false);
  const { data } = useOp<SignIn>('claude_signin_get');
  const confirm = useConfirm();
  if (!data) return <Loading />;
  const signOut = async () => {
    if (await confirm({ title: 'Sign out of Claude?', description: 'The agents cannot do anything until somebody signs in again.', action: 'Sign out' })) await run('claude_signin_remove', {}, 'Signed out of Claude');
  };
  return (
    <div className="flex flex-col gap-3 text-[13px]">
      <p>{data.refused ? REFUSED : data.since ? `Signed in on ${new Date(data.since).toLocaleDateString([], { day: 'numeric', month: 'long', year: 'numeric' })}. It lasts for a year.` : 'Not signed in.'}</p>
      <div className="flex gap-2">
        <Button variant="outline" onClick={() => setOpen(true)}>{data.since ? 'Sign in again' : 'Sign in'}</Button>
        {data.since && <Button variant="ghost" onClick={signOut}>Sign out</Button>}
      </div>
      {open && <SignInDialog onClose={() => setOpen(false)} />}
    </div>
  );
}
