import { sql } from "./db";
import { calendarEvents, listCalendars, oneEach, TASKS, type Cal, type Ev } from "./calendar";
import { gcal, ReauthError } from "./google";
import { appOrigin } from "./push";
import { LOOKAHEAD_MS } from "./reminders";

// The minute job's copy of each calendar (calendar_sync in db/schema.sql), so it asks Google only when something
// changed instead of every minute. Google pings /api/google-push when a watched calendar changes.
export const FULL_MS = 10 * 60_000; // read everything again at least this often, in case a ping was lost
export const TASKS_MS = 5 * 60_000; // Google Tasks can't be watched
const HOLIDAYS_MS = 30 * 60_000; // Google's holiday calendars can't be watched either, and hardly ever change
const SLACK_MS = 30_000; // runs are a minute apart and land on the same second, so "10 min old" would miss by a hair
const WINDOW_MS = LOOKAHEAD_MS + HOLIDAYS_MS + 5 * 60_000; // a copy still covers the lookahead when it is next read
const WATCH_S = 7 * 24 * 60 * 60; // Google's longest channel for calendars
const RENEW_MS = 24 * 60 * 60_000; // renew a channel this long before it ends
const RETRY_MS = 24 * 60 * 60_000; // Google refused to watch a calendar (some can't be): ask again after this

export type Sync = {
  calendar_id: string;
  events: [string | undefined, Ev][];
  fetched_at: Date;
  dirty_at: Date | null;
  channel_id: string | null;
  channel_token: string | null;
  channel_expires: Date | null;
  watch_failed_at: Date | null;
};

const holidays = (calendarId: string) => calendarId.endsWith("#holiday@group.v.calendar.google.com");

// Whether the copy has to be read from Google again on this run.
export function stale(s: Sync | undefined, calendarId: string, now: Date) {
  if (!s || (s.dirty_at && s.dirty_at >= s.fetched_at)) return true;
  const age = +now - +s.fetched_at + SLACK_MS;
  if (calendarId.startsWith(TASKS)) return age >= TASKS_MS;
  if (holidays(calendarId)) return age >= HOLIDAYS_MS;
  return age >= FULL_MS || !(s.channel_expires && s.channel_expires > now); // no live channel: read every minute
}

// The calendar list, from the copy unless it is 10 min old.
export async function cachedCalendars(userId: string, now: Date): Promise<Cal[]> {
  const [u] = await sql<{ cal_list: Cal[] | null; cal_list_at: Date | null }[]>`select cal_list, cal_list_at from users where id = ${userId}`;
  if (u?.cal_list && u.cal_list_at && +now - +u.cal_list_at + SLACK_MS < FULL_MS) return u.cal_list;
  const cals = await listCalendars(userId);
  await sql`update users set cal_list = ${sql.json(cals)}, cal_list_at = ${now} where id = ${userId}`;
  await sql`delete from calendar_sync where user_id = ${userId} and not (calendar_id = any(${cals.map((c) => c.id)}))`;
  return cals;
}

// Events on these calendars that haven't ended, from the copies, reading from Google only those that are stale.
export async function cachedEvents(userId: string, calendarIds: string[], now: Date): Promise<Ev[]> {
  const rows = await sql<Sync[]>`select * from calendar_sync where user_id = ${userId} and calendar_id = any(${calendarIds})`;
  const byId = new Map(rows.map((r) => [r.calendar_id, r]));
  const lists = await Promise.all(calendarIds.map((id) => (stale(byId.get(id), id, now) ? refresh(userId, id, byId.get(id), now) : byId.get(id)!.events)));
  return oneEach(lists.flat()).filter((e) => e.allDay || Date.parse(e.end) > +now);
}

async function refresh(userId: string, calendarId: string, s: Sync | undefined, now: Date) {
  let events: Sync["events"];
  try {
    events = await calendarEvents(userId, calendarId, now.toISOString(), new Date(+now + WINDOW_MS).toISOString());
  } catch (err) {
    if (err instanceof ReauthError) throw err;
    console.error(`Skipping calendar ${calendarId}:`, err);
    return s?.events ?? []; // the last copy is better than nothing
  }
  const w = await watch(userId, calendarId, s, now);
  await sql`
    insert into calendar_sync (user_id, calendar_id, events, fetched_at, channel_id, channel_token, channel_expires, watch_failed_at)
    values (${userId}, ${calendarId}, ${sql.json(events)}, ${now}, ${w.channel_id}, ${w.channel_token}, ${w.channel_expires}, ${w.watch_failed_at})
    on conflict (user_id, calendar_id) do update set events = excluded.events, fetched_at = excluded.fetched_at,
      channel_id = excluded.channel_id, channel_token = excluded.channel_token, channel_expires = excluded.channel_expires,
      watch_failed_at = excluded.watch_failed_at`;
  return events;
}

type Channel = Pick<Sync, "channel_id" | "channel_token" | "channel_expires" | "watch_failed_at">;

// Asks Google to ping /api/google-push when the calendar changes; keeps a channel that has more than a day left.
// Only from the live site (https): the app on this computer shares the database and Google can't reach it.
async function watch(userId: string, calendarId: string, s: Sync | undefined, now: Date): Promise<Channel> {
  const kept: Channel = {
    channel_id: s?.channel_id ?? null,
    channel_token: s?.channel_token ?? null,
    channel_expires: s?.channel_expires ?? null,
    watch_failed_at: s?.watch_failed_at ?? null,
  };
  const origin = appOrigin();
  if (calendarId.startsWith(TASKS) || holidays(calendarId) || !origin.startsWith("https://")) return kept;
  if (kept.channel_expires && +kept.channel_expires - +now > RENEW_MS) return kept;
  if (kept.watch_failed_at && +now - +kept.watch_failed_at < RETRY_MS) return kept;
  const id = crypto.randomUUID();
  const token = crypto.randomUUID();
  try {
    // shortcut: the channel replaced on renewal isn't stopped; its pings for its last day match no row and are ignored.
    const r = await gcal<{ expiration: string }>(userId, `/calendars/${encodeURIComponent(calendarId)}/events/watch`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id, type: "web_hook", address: `${origin}/api/google-push`, token, params: { ttl: String(WATCH_S) } }),
    });
    return { channel_id: id, channel_token: token, channel_expires: new Date(+r.expiration), watch_failed_at: null };
  } catch (err) {
    if (err instanceof ReauthError) throw err;
    console.error(`Can't watch calendar ${calendarId}:`, err);
    return { ...kept, watch_failed_at: now };
  }
}
