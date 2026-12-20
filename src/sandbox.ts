// All code runs as Python in Monty (CODE-1, CODE-2).
import { Monty, CollectString, MontyError } from '@pydantic/monty';

let pool: Monty | undefined;

async function getPool(): Promise<Monty> {
  pool ??= await Monty.create({ maxProcesses: 8 });
  return pool;
}

export async function closeSandbox(): Promise<void> {
  await pool?.close();
  pool = undefined;
}

export const LIMITS = {
  restriction: { seconds: 2, memory: 32 * 1024 * 1024 },
  approval: { seconds: 30, memory: 64 * 1024 * 1024 },
  eval: { seconds: 30, memory: 128 * 1024 * 1024 },
};

export type CodeResult = { ok: true; value: unknown; output: string } | { ok: false; error: string; output: string };

// An exception raised inside the sandbox by a host function, named after a Python exception type.
export function pythonError(type: 'PermissionError' | 'TimeoutError' | 'RuntimeError' | 'TypeError', message: string): Error {
  const e = new Error(message);
  e.name = type;
  return e;
}

// Runs code with the given limits. Time spent inside host functions does not count (CODE-2).
export async function runCode(
  code: string,
  limits: { seconds: number; memory: number },
  inputs: Record<string, unknown>,
  functions: Record<string, (...args: any[]) => unknown> = {},
): Promise<CodeResult> {
  const p = await getPool();
  const session = await p.checkout({ limits: { maxFeedDurationSecs: limits.seconds, maxMemory: limits.memory } });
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
