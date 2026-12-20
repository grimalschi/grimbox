// The page a visitor sees before signing in.
import { useState, type FormEvent } from 'react';
import { signIn } from '@/lib/api.ts';
import { Button } from '@/components/ui/button.tsx';
import { Input } from '@/components/ui/input.tsx';

export function SignInPage() {
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setError('');
    setBusy(true);
    try {
      await signIn(password);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="grid min-h-screen place-items-center bg-muted px-6">
      <form onSubmit={submit} className="w-full max-w-[340px]">
        <div className="mb-8 flex items-center justify-center gap-2.5">
          <span className="grid size-7 place-items-center rounded-md bg-foreground text-sm font-semibold text-background">g</span>
          <span className="text-lg font-semibold">grimbox</span>
        </div>
        <div className="rounded-xl border bg-background p-6 shadow-[0_1px_2px_rgb(15_15_15/0.04),0_8px_24px_rgb(15_15_15/0.06)]">
          <h1 className="text-lg font-semibold">Sign in</h1>
          <p className="mt-1 text-[13px] text-muted-foreground">Enter the admin password.</p>
          <label className="mt-5 flex flex-col gap-1.5">
            <span className="text-[13px] font-medium">Password</span>
            <Input type="password" name="password" autoFocus required value={password} onChange={(e) => setPassword(e.target.value)} aria-invalid={!!error} />
          </label>
          {error && <p className="mt-2 text-[13px] text-destructive" role="alert">{error}</p>}
          <Button type="submit" className="mt-5 w-full" disabled={busy}>Sign in</Button>
        </div>
      </form>
    </div>
  );
}
