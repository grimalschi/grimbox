// Times: how they are shown, and when a task is due, as its box writes it (TK-2): a cron expression, or a point in time.
import { Cron } from 'croner';

const ONCE = /^(\d{4}-\d\d-\d\d)(?:[ T](\d\d?:\d\d)(:\d\d)?)?$/;

// A point in time as people read it there.
export const shown = (at: number, zone: string) => new Date(at).toLocaleString('en', { timeZone: zone, weekday: 'short', year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZoneName: 'short' });

export function isZone(zone: string): boolean {
  try { return !!new Intl.DateTimeFormat('en', { timeZone: zone }); } catch { return false; }
}

// Reads it, as it is meant in this time zone. Fails with why it cannot be understood.
export function readWhen(when: string, zone: string): { isOnce: boolean; clock: Cron } {
  const [, day, time = '0:00', seconds = ':00'] = ONCE.exec(when) ?? [];
  if (!day && when.split(/\s+/).length !== 5) throw new Error(`when is neither a time, such as 2026-12-25 09:00, nor a cron expression with five parts, such as 0 9 * * *: ${when}`);
  if (!isZone(zone)) throw new Error(`there is no time zone ${zone}`);
  try {
    return { isOnce: !!day, clock: new Cron(day ? `${day}T${time.padStart(5, '0')}${seconds}` : when, { timezone: zone, paused: true }) };
  } catch (e: any) { throw new Error(`when is not understood: ${String(e.message).replace(/\.$/, '')}`); }
}
