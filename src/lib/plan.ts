// Planning in the user's own time zone (not the server's): free time per day and the first slot that fits a task.
// Pure, so it runs anywhere and is tested.

import type { Ev } from "./calendar";
import type { Hours } from "./profile";
import { shiftDate } from "./recurrence";
import { midnightIn } from "./reminders";
import { freeSlots, FREE_FROM_HOUR, FREE_TO_HOUR, type Interval } from "./time";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
type Busy = Pick<Ev, "start" | "end" | "allDay" | "busy">;

// The calendar date of an instant in a time zone: "2026-11-04".
export const ymdIn = (d: Date, timeZone: string) =>
  new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(d);

// An instant as wall-clock time in a time zone: "2026-11-04T15:30".
export const toLocal = (d: Date, timeZone: string) =>
  `${ymdIn(d, timeZone)}T${new Intl.DateTimeFormat("en-GB", { timeZone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(d)}`;

// "2026-11-04T15:30" in a time zone → the instant, or null if it isn't a valid time.
// shortcut: counts hours from local midnight, so times on a daylight-saving changeover day are an hour off; fine for India (no DST).
export function fromLocal(s: string, timeZone: string) {
  const m = /^(\d{4}-\d{2}-\d{2})T(\d{2}):(\d{2})$/.exec(s);
  if (!m || +m[2] > 23 || +m[3] > 59) return null;
  const d = new Date(+midnightIn(m[1], timeZone) + +m[2] * HOUR + +m[3] * 60_000);
  return isNaN(+d) ? null : d;
}

// All-day events become real instants in the user's zone, so the free-time maths doesn't depend on the server's clock.
const instants = (events: Busy[], timeZone: string) =>
  events.map((e) =>
    e.allDay ? { ...e, allDay: false, start: midnightIn(e.start, timeZone).toISOString(), end: midnightIn(e.end, timeZone).toISOString() } : e,
  );

// Free slots of at least minMinutes in your day's hours (About you; 8 am–10 pm when not set), for today and the
// following days, never before now.
export function freeByDay(events: Busy[], now: Date, timeZone: string, days: number, minMinutes = 30, hours?: Hours | null): { day: string; slots: Interval[] }[] {
  const evs = instants(events, timeZone);
  const q = 15 * 60_000;
  const nowUp = Math.ceil(+now / q) * q;
  const [h0, h1] = hours ?? [FREE_FROM_HOUR, FREE_TO_HOUR];
  const free = (day: string) => {
    const midnight = +midnightIn(day, timeZone);
    const from = new Date(Math.max(midnight + h0 * HOUR, nowUp));
    const to = new Date(midnight + h1 * HOUR);
    return from < to ? freeSlots(evs, from, to, minMinutes) : [];
  };
  return Array.from({ length: days }, (_, i) => {
    const day = ymdIn(new Date(+now + i * DAY), timeZone);
    // Today also gets what's left of last night's stretch, when your day runs past midnight.
    return { day, slots: [...(i === 0 && h1 > 24 ? free(shiftDate(day, -1)) : []), ...free(day)] };
  });
}

// The stretch of your day that `at` falls in (last night's, when it runs past midnight), or null outside it.
export function dayWindow(at: Date, timeZone: string, [h0, h1]: Hours): Interval | null {
  const today = ymdIn(at, timeZone);
  for (const day of [today, shiftDate(today, -1)]) {
    const m = +midnightIn(day, timeZone);
    if (+at >= m + h0 * HOUR && +at < m + h1 * HOUR) return { start: new Date(m + h0 * HOUR), end: new Date(m + h1 * HOUR) };
  }
  return null;
}

// The earliest free stretch that fits a task of `minutes`, ending by `before` when given; null if there's none.
export function pickSlot(events: Busy[], now: Date, timeZone: string, minutes: number, before?: Date | null, hours?: Hours | null, days = 7): Interval | null {
  for (const { slots } of freeByDay(events, now, timeZone, days, minutes, hours)) {
    if (!slots.length) continue;
    const start = slots[0].start;
    const end = new Date(+start + minutes * 60_000);
    return before && end > before ? null : { start, end };
  }
  return null;
}

// Free minutes from freeByDay's slots that end before `before` (a slot running past it counts up to it).
export const freeMinutesBefore = (days: { slots: Interval[] }[], before: Date) =>
  days.reduce((m, d) => m + d.slots.reduce((n, s) => n + Math.max(0, Math.min(+s.end, +before) - +s.start) / 60_000, 0), 0);
