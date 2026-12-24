// Access to the hub. Everything the interface does is an operation, called by its name.
import { QueryClient, useQuery } from '@tanstack/react-query';
import { toast } from 'sonner';

// What the hub returns in place of a secret value or a key.
export const MASK = '********';

export const queryClient = new QueryClient({
  defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false, staleTime: 1000 } },
});

const SESSION = ['session'];
const exceptSession = { predicate: (q: { queryKey: readonly unknown[] }) => q.queryKey[0] !== 'session' };

async function post(path: string, body?: unknown): Promise<any> {
  const res = await fetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body ?? {}) });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && path !== '/api/login') queryClient.setQueryData(SESSION, { signed_in: false });
  if (!res.ok) throw Object.assign(new Error(data.error || `The request failed (${res.status}).`), { status: res.status });
  return data;
}

// Calls one operation of the hub.
export function op<T = any>(name: string, input?: unknown): Promise<T> {
  return post(`/api/${name}`, input);
}

// What an operation returns, kept fresh: read again after every change and, if asked, every few seconds.
// What is shown stays while the hub cannot be reached for a moment, and goes when it is gone there.
export function useOp<T = any>(name: string, input?: unknown, options: { every?: number; enabled?: boolean } = {}) {
  const { data, error } = useQuery<T, Error & { status?: number }>({
    queryKey: [name, input ?? {}],
    queryFn: () => op<T>(name, input),
    refetchInterval: options.every,
    enabled: options.enabled,
  });
  return { data, error: data === undefined || error?.status === 404 ? error : null };
}

// Takes down what an operation would return and is known already. Whoever knows it is signed in.
export function knowOp(name: string, input: unknown, result: unknown): void {
  queryClient.setQueryData(SESSION, { signed_in: true });
  queryClient.setQueryData([name, input], result);
}

// Runs an operation that changes something: says how it went, and has everything shown read again, or only
// what the operation `read` returns, where nothing else can have changed.
export async function run<T = any>(name: string, input?: unknown, done?: string, read?: string): Promise<T | undefined> {
  const again = () => queryClient.invalidateQueries(read ? { queryKey: [read] } : exceptSession);
  try {
    const result = await op<T>(name, input);
    if (done) toast.success(done);
    await again();
    return result ?? ({} as T);
  } catch (e) {
    toast.error((e as Error).message);
    await again();
    return undefined;
  }
}

// ---------- the admin's session ----------

export function useSession() {
  return useQuery<{ signed_in: boolean }>({ queryKey: SESSION, queryFn: () => fetch('/api/session').then((r) => r.json()) });
}

export async function signIn(password: string): Promise<void> {
  await post('/api/login', { password });
  queryClient.setQueryData(SESSION, { signed_in: true });
}

export async function signOut(): Promise<void> {
  await post('/api/logout').catch(() => {});
  queryClient.setQueryData(SESSION, { signed_in: false });
  // What the admin was shown does not stay for whoever comes next.
  queryClient.removeQueries(exceptSession);
}

export async function copy(text: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    const t = document.createElement('textarea');
    t.value = text;
    document.body.appendChild(t);
    t.select();
    document.execCommand('copy');
    t.remove();
  }
  toast.success('Copied');
}
