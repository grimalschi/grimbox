// All code runs as Python in Monty (CODE-1, CODE-2).
import { Monty, CollectString, MontyError } from '@pydantic/monty';

// The two uses of code (CODE-1). Each has its own workers: a run of eval_code keeps its worker
// while it waits for a tool or an approval, and must not be able to hold up the restrictions.
type Use = 'restriction' | 'eval';
const WORKERS: Record<Use, number> = { restriction: 4, eval: 8 };
// How long a run waits for a free worker before it is refused, in seconds.
const WORKER_WAIT_S = 30;
const pools = new Map<Use, Promise<Monty>>();

function poolOf(use: Use): Promise<Monty> {
  let pool = pools.get(use);
  if (!pool) {
    pool = Monty.create({ maxProcesses: WORKERS[use], checkoutTimeout: WORKER_WAIT_S });
    pools.set(use, pool);
    // A sandbox that could not start is tried again by the next run.
    pool.catch(() => pools.delete(use));
  }
  return pool;
}

export async function closeSandbox(): Promise<void> {
  for (const pool of pools.values()) await (await pool).close();
  pools.clear();
}

export const LIMITS = {
  restriction: { seconds: 2, memory: 32 * 1024 * 1024 },
  eval: { seconds: 30, memory: 128 * 1024 * 1024 },
};

export type CodeResult = { ok: true; value: unknown; output: string } | { ok: false; error: string; output: string };

// An exception raised inside the sandbox by a host function, named after a Python exception type.
export function pythonError(type: 'PermissionError' | 'TimeoutError' | 'RuntimeError' | 'TypeError', message: string): Error {
  const e = new Error(message);
  e.name = type;
  return e;
}

// Runs code with the given limits. Time spent inside host functions does not count (CODE-2);
// time the code sleeps does.
export async function runCode(
  use: Use,
  code: string,
  limits: { seconds: number; memory: number },
  inputs: Record<string, unknown>,
  functions: Record<string, (...args: any[]) => unknown> = {},
): Promise<CodeResult> {
  let session;
  try {
    const pool = await poolOf(use);
    session = await pool.checkout({ limits: { maxFeedDurationSecs: limits.seconds, maxTotalSleepSecs: limits.seconds, maxMemory: limits.memory } });
  } catch (e: any) {
    return { ok: false, error: `The sandbox is not available: ${e?.message ?? e}`, output: '' };
  }
  const out = new CollectString(1024 * 1024);
  try {
    const value = await session.feedRun(code, { inputs, externalLookup: functions, printCallback: out });
    return { ok: true, value, output: out.output };
  } catch (e: any) {
    const error = e instanceof MontyError ? e.display('type-msg') : String(e?.message ?? e);
    return { ok: false, error, output: out.output };
  } finally {
    await session.close().catch(() => {});
  }
}

// Converts a sandbox value into something JSON can carry.
export function toJson(v: unknown): unknown {
  if (v === undefined) return null;
  if (typeof v === 'bigint') return Number.isSafeInteger(Number(v)) ? Number(v) : v.toString();
  if (v instanceof Map) return Object.fromEntries([...v].map(([k, x]) => [String(k), toJson(x)]));
  if (v instanceof Set) return [...v].map(toJson);
  if (Array.isArray(v)) return v.map(toJson);
  if (v instanceof Uint8Array) return Buffer.from(v).toString('base64');
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, toJson(x)]));
  if (typeof v === 'number' && !Number.isFinite(v)) return String(v);
  return v;
}

// Splits what Monty passes to a host function into positional and keyword arguments.
export function kwargsOf(args: unknown[]): [unknown[], Record<string, unknown>] {
  const last = args[args.length - 1];
  if (last && typeof last === 'object' && !(last instanceof Map) && Object.getPrototypeOf(last) === null) {
    return [args.slice(0, -1), last as Record<string, unknown>];
  }
  return [args, {}];
}
