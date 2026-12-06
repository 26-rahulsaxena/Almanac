// The numbers at the top of Home (tiles.ts lists them): events today, time booked and free, what was found in your
// email, to-dos due by tonight, emails waiting for a reply / for your reply, what you finished, how often on time,
// the next deadline, meetings ahead, important people's asks and your streak. Counted from what Almanac already
// keeps (the calendar, email finds, the to-do list, mail_waiting from follow-up.ts, deadline_states); the slow ones
// only when their tile is shown.

import type { Ev } from "./calendar";
import { sql } from "./db";
import { dropAutomated } from "./follow-up";
import { waitingFinds } from "./mail";
import { midnightIn } from "./reminders";
import { dayPlan, isAppointment } from "./coach";
import { ymdIn } from "./plan";
import { listTodos, upcoming, type User } from "./planner";
import { loadPriorities } from "./priorities";
import { DEFAULT_HOURS } from "./profile";
import { doneStats, DEFAULT_TILES, type TileKey } from "./tiles";

export type TodayCounts = {
  events: number; minutes: number; found: number; todos: number; overdue: number; waiting: number; owed: number;
  free?: number; done?: number; lastWeek?: number; streak?: number; met?: number; due?: number;
  next?: { title: string; mins: number } | null; meetings?: number; meetingMins?: number; vip?: number; vipRoles?: string[];
  busy?: [number, number][]; nowMin?: number; week7?: number[]; // the day bar (minutes after midnight), the last 7 days' done
  day?: [number, number]; // your day's hours, as minutes after midnight (up to midnight), the day bar's ends
};
type Base = Omit<TodayCounts, "found" | "waiting" | "owed" | "free" | "done" | "lastWeek" | "streak" | "met" | "due" | "next" | "meetings" | "meetingMins" | "vip" | "vipRoles" | "busy" | "nowMin" | "week7" | "day">;

// Pure: what's counted. Almanac's own to-do and routine blocks are tasks, not events, and all-day ones ("Project
// week") are no appointment, so both are left out, as in the Today card under the tiles; minutes
// is the time the rest take up today (overlaps once, all-day and "free" events not at all). day: today as
// "YYYY-MM-DD", from / to: its midnights (all-day events go by date, as Google gives them).
export function count(events: Ev[], todos: { due_at: Date | null; done: boolean }[], day: string, from: Date, to: Date): Base {
  const today = events.filter((e) => !e.plan && (e.allDay ? e.start <= day && e.end > day : +new Date(e.start) < +to && +new Date(e.end) > +from));
  const spans = today
    .filter((e) => !e.allDay && e.busy && !e.away)
    .map((e) => [Math.max(+new Date(e.start), +from), Math.min(+new Date(e.end), +to)] as const)
    .sort((a, b) => a[0] - b[0]);
  let ms = 0;
  let reach = -Infinity;
  for (const [s, e] of spans) {
    if (e > reach) ms += e - Math.max(s, reach);
    reach = Math.max(reach, e);
  }
  const open = todos.filter((t) => !t.done && t.due_at && +t.due_at < +to);
  return { events: today.filter(isAppointment).length, minutes: Math.round(ms / 60_000), todos: open.length, overdue: open.filter((t) => +t.due_at! < +from).length };
}

// Meetings: timed, busy events with someone else or a video link (not your own blocks, focus or out of office).
export const isMeeting = (e: Ev) => !e.allDay && e.busy && !e.plan && !e.away && !!(e.meetLink || e.attendees?.some((a) => !a.self));

export async function todayCounts(u: User, tiles: TileKey[] = DEFAULT_TILES, now = new Date()): Promise<TodayCounts> {
  const on = (k: TileKey) => tiles.includes(k);
  const day = ymdIn(now, u.timezone);
  const from = midnightIn(day, u.timezone);
  const to = midnightIn(ymdIn(new Date(+from + 36 * 3_600_000), u.timezone), u.timezone); // the next midnight, DST-safe
  // A to-do's own calendar block or Google Task is the same piece of work as the to-do: count it once.
  const notTodo = sql`not exists (select 1 from todos t where t.user_id = deadline_states.user_id and ((t.task_cal = deadline_states.calendar_id and t.task_id = deadline_states.event_id) or (t.calendar_id = deadline_states.calendar_id and t.event_id = deadline_states.event_id)))`;
  await dropAutomated(u.id);
  const [{ events }, todos, found, [replies], finished, [onTime], open, week] = await Promise.all([
    upcoming(u, from, 1, true),
    listTodos(u.id),
    waitingFinds(u.id),
    sql<{ waiting: number; owed: number }[]>`
      select count(*) filter (where not owed)::int as waiting, count(*) filter (where owed)::int as owed
      from mail_waiting where user_id = ${u.id} and status = 'waiting'`,
    // Finished in the last 60 days, a row each: to-dos ticked off, calendar deadlines marked done (email to-dos are
    // in todos already). shortcut: a streak stops at 60 days, read further back when someone gets there.
    on("done") || on("streak")
      ? sql<{ d: string }[]>`
          select to_char(done_at at time zone ${u.timezone}, 'YYYY-MM-DD') as d from todos
          where user_id = ${u.id} and done and done_at > now() - interval '60 days'
          union all
          select to_char(updated_at at time zone ${u.timezone}, 'YYYY-MM-DD') from deadline_states
          where user_id = ${u.id} and status = 'done' and calendar_id <> 'todo' and ${notTodo} and updated_at > now() - interval '60 days'`
      : [],
    // Due in the last 30 days: to-dos ticked off by their time, deadlines marked done. shortcut: deadline_states only
    // has deadlines you acted on (and not when you finished them), so untouched ones don't count; fine for a glance.
    on("ontime")
      ? sql<{ met: number; due: number }[]>`
          select count(*) filter (where met)::int as met, count(*)::int as due from (
            select coalesce(done and done_at <= due_at, false) as met from todos
            where user_id = ${u.id} and due_at > now() - interval '30 days' and due_at <= now()
            union all
            select status = 'done' from deadline_states
            where user_id = ${u.id} and calendar_id <> 'todo' and ${notTodo} and coalesce(is_deadline, true)
              and due_at > now() - interval '30 days' and due_at <= now()) x`
      : [{}],
    on("next") || on("vip") ? loadPriorities(u.id, u.timezone, u.hidden_calendars, now, false).then((l) => l.filter((p) => p.status !== "done")) : [],
    on("meetings") ? upcoming(u, now, 7).then((w) => w.events.filter(isMeeting)) : [],
  ]);
  const out: TodayCounts = { ...count(events, todos, day, from, to), found: found.length, ...replies };
  // The same count as the Today card under the tiles (and the morning notification), so the two never differ.
  if (on("free")) out.free = dayPlan(events, [], now, u.timezone, u.hours).freeMinutes;
  if (on("free") || on("booked")) {
    // Today's busy events as minutes after midnight, for the day bar (overlaps are just drawn over each other).
    const min = (t: number) => Math.round((Math.min(Math.max(t, +from), +to) - +from) / 60_000);
    out.busy = events.filter((e) => !e.plan && !e.allDay && e.busy && !e.away).map((e) => [min(+new Date(e.start)), min(+new Date(e.end))] as [number, number]).filter(([s, e]) => e > s);
    out.nowMin = min(+now);
    const [h0, h1] = u.hours ?? DEFAULT_HOURS;
    out.day = [h0 * 60, Math.min(h1, 24) * 60];
  }
  if (on("done") || on("streak")) {
    const s = doneStats(finished.map((r) => r.d), day);
    Object.assign(out, { done: s.week, lastWeek: s.last, streak: s.streak, week7: s.week7 });
  }
  if (on("ontime")) Object.assign(out, onTime);
  if (on("next")) {
    const p = open.filter((p) => +new Date(p.due) >= +now).sort((a, b) => +new Date(a.due) - +new Date(b.due))[0];
    out.next = p ? { title: p.title, mins: Math.round((+new Date(p.due) - +now) / 60_000) } : null;
  }
  if (on("vip")) {
    const vips = open.filter((p) => p.vip);
    out.vip = vips.length;
    out.vipRoles = [...new Set(vips.map((p) => p.vip!))];
  }
  if (on("meetings")) {
    out.meetings = week.length;
    out.meetingMins = Math.round(week.reduce((m, e) => m + (+new Date(e.end) - Math.max(+new Date(e.start), +now)), 0) / 60_000);
  }
  return out;
}
