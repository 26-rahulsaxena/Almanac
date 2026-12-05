// Home's tiles ("Today at a glance"): every one there is, which show to start with, and the pure sums some need.
// Settings → General → Home screen picks which show (users.home_tiles; null = DEFAULT_TILES). Runs on the server
// and in the browser.

import { shiftDate } from "./recurrence";

// Most important first: what is due and who is waiting on you, then today's time, then what to chase, then how
// you're doing. Settings lists them in this order; Home shows yours (dragged on Home, saved in users.home_tiles).
export const TILES = [
  ["next", "Next deadline"],
  ["todos", "To-dos due today"],
  ["owed", "Waiting for your reply"],
  ["vip", "From important people"],
  ["events", "Events today"],
  ["free", "Free time left today"],
  ["booked", "Time booked today"],
  ["found", "Found in email"],
  ["waiting", "Waiting for a reply"],
  ["meetings", "Meetings, next 7 days"],
  ["done", "Done this week"],
  ["ontime", "On time, last 30 days"],
  ["streak", "Streak"],
] as const;
export type TileKey = (typeof TILES)[number][0];
export const DEFAULT_TILES: TileKey[] = ["todos", "owed", "events", "free", "booked", "found", "waiting", "done"];

// What was saved, in your order, kept to known tiles once each (it comes from the browser, so it's untrusted).
const KEYS: readonly string[] = TILES.map(([k]) => k);
export const cleanTiles = (v: unknown): TileKey[] | null =>
  Array.isArray(v) ? [...new Set(v)].filter((k): k is TileKey => KEYS.includes(k)) : null;

// Your order with one tile moved to another's place (dragging on Home, or the arrow keys).
export function moveTile(order: TileKey[], k: TileKey, to: number) {
  const next = order.filter((x) => x !== k);
  next.splice(Math.max(0, Math.min(to, next.length)), 0, k);
  return next;
}

// Finished things (to-dos ticked, deadlines marked done) by day "YYYY-MM-DD": this week's and last week's count,
// and the streak: days in a row with something finished, up to today (a today with nothing yet doesn't break it).
// week7: how many on each of the last 7 days, today last (Home's little bars and streak dots).
export function doneStats(days: string[], today: string) {
  const weekStart = shiftDate(today, -6);
  const lastStart = shiftDate(today, -13);
  const week = days.filter((d) => d >= weekStart && d <= today).length;
  const last = days.filter((d) => d >= lastStart && d < weekStart).length;
  const on = new Set(days);
  let day = on.has(today) ? today : shiftDate(today, -1);
  let streak = 0;
  while (on.has(day)) {
    streak++;
    day = shiftDate(day, -1);
  }
  const week7 = Array.from({ length: 7 }, (_, i) => days.filter((d) => d === shiftDate(today, i - 6)).length);
  return { week, last, streak, week7 };
}
