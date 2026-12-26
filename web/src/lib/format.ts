// How times, durations and counts are written.

export function ago(ms: number): string {
  const s = Math.round((Date.now() - ms) / 1000);
  if (s < 10) return 'just now';
  if (s < 60) return `${s} s ago`;
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  return `${Math.round(s / 86400)} days ago`;
}

export function when(ms: number): string {
  const d = new Date(ms);
  const time = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false });
  if (d.toDateString() === new Date().toDateString()) return time;
  return `${d.toLocaleDateString([], { day: 'numeric', month: 'short' })} ${time}`;
}

export function duration(ms: number | null | undefined): string {
  if (ms === null || ms === undefined) return '';
  if (ms < 1000) return `${ms} ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)} s`;
  return `${Math.round(ms / 60_000)} min`;
}

export const clock = (at: number) => new Date(at).toLocaleTimeString('en', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
const midnight = (at: number) => new Date(at).setHours(0, 0, 0, 0);
const daysTo = (at: number) => Math.round((midnight(at) - midnight(Date.now())) / 86_400_000);
export function dayOf(at: number): string {
  const days = daysTo(at);
  return ({ '-1': 'Yesterday', 0: 'Today', 1: 'Tomorrow' } as Record<number, string>)[days] ?? new Date(at).toLocaleDateString('en', { weekday: 'long', day: 'numeric', month: 'long', ...(Math.abs(days) > 300 && { year: 'numeric' }) });
}
// When something was, the more roughly the longer it is ago.
export function spanOf(at: number): string {
  const days = -daysTo(at);
  if (days < 2) return days < 1 ? 'Today' : 'Yesterday';
  return days < 7 ? 'This week' : new Date(at).toLocaleDateString('en', { month: 'long', year: 'numeric' });
}
export const moment = (at: number) => `${dayOf(at).replace(/^(Yesterday|Today|Tomorrow)$/, (day) => day.toLowerCase())} at ${clock(at)}`;

export function plural(n: number, word: string, many = `${word}s`): string {
  return `${n} ${n === 1 ? word : many}`;
}
