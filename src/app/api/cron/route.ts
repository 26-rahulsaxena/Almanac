import { healthCheck, sql } from "@/lib/db";
import type { Ev } from "@/lib/calendar";
import { cachedCalendars, cachedEvents } from "@/lib/cal-cache";
import { ReauthError } from "@/lib/google";
import { scanAll } from "@/lib/mail";
import { doneKeys, morningCheck, replan, type User } from "@/lib/planner";
import type { Hours } from "@/lib/profile";
import { dayPlanText, riskText, workloadText } from "@/lib/coach";
import { coachToday, coachWeek } from "@/lib/coach-data";
import { checkinText, loadPriorities, TODO } from "@/lib/priorities";
import { doNowText, splitNow } from "@/lib/priority";
import { followUps } from "@/lib/follow-up";
import { watchInboxes } from "@/lib/gmail-push";
import latest from "@/lib/android-build.json";
import { appOrigin, FCM_PREFIX, sendHeld, sendPush } from "@/lib/push";
import { dueReminders } from "@/lib/reminders";

const DIGEST_HOUR = 8;
const ROLLOVER_HOUR = 21; // from 9 pm, to-dos whose time has passed unfinished move on
const REVIEW_HOUR = 18; // Sunday from 6 pm: the week-in-review notification

// GET /api/cron — called every minute by the scheduler (Supabase pg_cron in production) with the shared secret.
// Sends due reminders and deadline check-ins, re-sends snoozed reminders, sends the 8 am priorities summary,
// runs the auto-planner, reads new email for meetings, calls and deadlines (if switched on), and deletes old records.
export async function GET(req: Request) {
  const secret = process.env.CRON_SECRET;
  if (!secret || req.headers.get("authorization") !== `Bearer ${secret}`) return new Response("Unauthorized", { status: 401 });

  await healthCheck();
  const now = new Date();
  // Every signed-in user, with or without a notification device: due reminders are also shown full screen
  // inside the open app, which reads them from reminder_deliveries.
  // shortcut: checks every user one after another, each minute; fine for a handful of users, batch or queue it for hundreds.
  // signed_out: Google stopped accepting their main login; nothing to ask Google until they sign in again.
  const users = await sql<{ id: string; timezone: string; hidden_calendars: string[]; remind_popup: boolean; snooze_minutes: number; alarm_at_start: boolean; signed_out: boolean }[]>`
    select u.id, u.timezone, u.hidden_calendars, u.remind_popup, u.snooze_minutes, u.alarm_at_start,
      exists (select 1 from google_accounts t where t.user_id = u.id and t.is_main and t.broken_at is not null) as signed_out
    from users u
    where exists (select 1 from google_accounts t where t.user_id = u.id)`;

  let sent = 0;
  for (const u of users) {
    if (u.signed_out) {
      await warnSignedOut(u.id, u.timezone).catch(() => {});
      continue;
    }
    try {
      sent += await remindUser(u, now);
    } catch (err) {
      console.error(`Reminders for user ${u.id} failed:`, err); // e.g. Google login expired; others still get theirs
      if (err instanceof ReauthError) await warnSignedOut(u.id, u.timezone).catch(() => {});
    }
  }

  // Ticked Done (in Priorities, a check-in or the to-do list): its reminders still showing or snoozed are closed.
  await sql`
    update reminder_deliveries r set status = 'done', snooze_until = null
    from deadline_states d
    where d.user_id = r.user_id and d.calendar_id = r.calendar_id and d.event_id = r.event_id
      and d.status = 'done' and r.status <> 'done'`;

  // Stage 2: whatever is left unanswered comes back after each snooze time, as if Snooze was pressed, until it's
  // answered (so one the phone missed, or that was silenced, isn't lost). A reminder stops when its event starts
  // (the start alarm takes over); the start alarm stops an hour after the start.
  await sql`
    update reminder_deliveries r set status = 'snoozed', snooze_until = now(), repeated = true
    from users u
    where u.id = r.user_id and r.status = 'sent'
      -- 30 s slack: runs are a minute apart and land on the same second the reminder was sent, so it would miss by a hair
      and r.sent_at <= now() - make_interval(mins => u.snooze_minutes) + interval '30 seconds'
      and case when r.alarm then r.fire_at > now() - interval '1 hour' else r.fire_at + make_interval(mins => r.minutes) > now() end`;
  const snoozed = await sql<{ id: string; user_id: string; title: string; body: string; alarm: boolean; snooze_minutes: number }[]>`
    update reminder_deliveries r set status = 'sent', snooze_until = null, sent_at = now(),
      body = 'Again · ' || regexp_replace(r.body, '^(In [^·]+|Now|Snoozed|Again) · ', '') -- "In 9 min" would be stale by now
    from users u
    where u.id = r.user_id and r.status = 'snoozed' and r.snooze_until <= now()
    returning r.id, r.user_id, r.title, r.body, r.alarm, u.snooze_minutes`;
  // A start alarm rings as an alarm again, also when it comes back from Snooze.
  for (const d of snoozed) await sendPush(d.user_id, { id: d.id, title: d.title, body: d.body, snooze: d.snooze_minutes, alarm: d.alarm });

  const held = await sendHeld().catch((err) => (console.error("Held notifications failed:", err), 0));
  const checkins = await sendCheckins();
  const emailTasks = await emailTaskReminders().catch((err) => (console.error("Email to-do reminders failed:", err), 0));
  let digests = 0;
  for (const u of users) {
    try {
      digests += await morningDigest(u.id, u.timezone, u.hidden_calendars, now);
    } catch (err) {
      console.error(`Morning summary for user ${u.id} failed:`, err);
    }
  }

  const planned = await autoPlanUsers();
  const updates = await announceAppUpdate();
  await watchInboxes().catch((err) => console.error("Gmail watch failed:", err));
  const mail = await scanAll(now).catch((err) => (console.error("Reading mail failed:", err), 0));
  const followed = await followUps().catch((err) => (console.error("Follow-ups failed:", err), 0));

  await sql`delete from reminder_deliveries where fire_at < now() - interval '2 days'`;
  await sql`delete from deadline_states where due_at < now() - interval '7 days'`;
  return Response.json({ users: users.length, sent, snoozed: snoozed.length, checkins, emailTasks, digests, planned, updates, mail, followed, held });
}

// Google no longer accepts the saved sign-in (in Google's testing mode it expires every 7 days), so the calendar
// can't be read and reminders stop. Say so once a day, from 8 am, until they sign in again.
async function warnSignedOut(userId: string, timeZone: string) {
  const [claim] = await sql<{ id: string }[]>`
    update users set reauth_warned_on = (now() at time zone ${timeZone})::date
    where id = ${userId}
      and extract(hour from now() at time zone ${timeZone}) >= ${DIGEST_HOUR}
      and (reauth_warned_on is null or reauth_warned_on < (now() at time zone ${timeZone})::date)
    returning id`;
  if (claim) await sendPush(userId, { title: "Sign in to Almanac again", body: "Google signed Almanac out, so your reminders have stopped. Open Almanac and sign in to get them back." });
}

// A new Android app build is live (the build writes src/lib/android-build.json, and the site redeploys with it):
// tell every phone with the app, once per build. Returns how many phones were reached.
async function announceAppUpdate() {
  const [fresh] = await sql`
    insert into app_meta (key, value) values ('announced_build', ${String(latest.build)})
    on conflict (key) do update set value = excluded.value where app_meta.value::int < ${latest.build}
    returning value`;
  if (!fresh) return 0;
  const owners = await sql<{ user_id: string }[]>`
    select distinct user_id from push_subscriptions where endpoint like ${FCM_PREFIX + "%"} and origin = ${appOrigin()}`;
  let reached = 0;
  for (const o of owners) {
    reached += await sendPush(
      o.user_id,
      { kind: "update", title: "New version of Almanac", body: "Install it from Settings → App. It updates in place and you stay signed in." },
      (endpoint) => endpoint.startsWith(FCM_PREFIX),
    ).catch(() => 0);
  }
  return reached;
}

// Auto-planner, every 15 minutes per user: Almanac's blocks out of the way of new events, and from 9 pm (your time)
// to-dos whose block has ended unfinished on to tomorrow or later. In Ask-first mode these are suggestions (with a
// notification when there's something new to approve); in Automatic mode they're done, and you're told after.
async function autoPlanUsers() {
  const due = await sql<{ id: string; timezone: string; hidden_calendars: string[]; rollover: boolean }[]>`
    update users u set planned_at = now()
    where (u.planned_at is null or u.planned_at < now() - interval '15 minutes')
      and not exists (select 1 from google_accounts t where t.user_id = u.id and t.is_main and t.broken_at is not null)
      and (exists (select 1 from routines r where r.user_id = u.id)
           or exists (select 1 from todos t where t.user_id = u.id and not t.done and (t.auto or t.event_id is not null)))
    returning u.id, u.timezone, u.hidden_calendars, extract(hour from now() at time zone u.timezone) >= ${ROLLOVER_HOUR} as rollover`;
  let changed = 0;
  for (const u of due) {
    try {
      const r = await replan(u, { rollover: u.rollover });
      if (!r) continue;
      if (r.suggested.length) {
        changed++;
        await sendPush(u.id, { kind: "digest", title: `Almanac suggests ${r.suggested.length} change${r.suggested.length === 1 ? "" : "s"}. Approve?`, body: r.suggested.join(" · ") });
      } else if (r.moved.length) {
        changed++;
        await sendPush(u.id, { kind: "digest", title: "Almanac moved things in your plan", body: r.moved.join(" · ") });
      }
    } catch (err) {
      console.error(`Auto-plan for user ${u.id} failed:`, err);
    }
  }
  return changed;
}

// Check-ins you asked for ("Later", "Doing it now", "Stuck"). Unanswered ones repeat every 30 minutes until
// you answer or the deadline passes.
async function sendCheckins() {
  const due = await sql<{ id: string; user_id: string; title: string; due_at: Date; status: string; timezone: string }[]>`
    update deadline_states d set next_check_at = now() + interval '30 minutes', checkin_sent_at = now()
    from users u
    where u.id = d.user_id and d.next_check_at <= now() and d.status in ('doing', 'later', 'stuck') and d.due_at > now()
    returning d.id, d.user_id, d.title, d.due_at, d.status, u.timezone`;
  for (const d of due) await sendPush(d.user_id, { kind: "checkin", id: d.id, ...checkinText(d.title, d.status, d.due_at, d.timezone) });
  return due.length;
}

// To-dos from email remind you at the times you chose (Settings → Read my email, src/lib/task-remind.ts): a list of
// what's still open at each of your list hours, and a "Finished?" check-in for each one every few hours (your
// choice) within your hours of the day, from its due day until it's done (not while a check-in you asked for is
// still to come).
async function emailTaskReminders() {
  // The latest of your list hours passed today, claimed once (only sent when something is open).
  const lists = await sql<{ id: string; timezone: string }[]>`
    with slot as (
      select u.id, (select max(h) from unnest(u.task_list_hours) h where h <= extract(hour from now() at time zone u.timezone)) as h
      from users u where cardinality(u.task_list_hours) > 0
    )
    update users u set tasks_listed_at = now() from slot
    where slot.id = u.id and slot.h is not null
      and (u.tasks_listed_at is null or u.tasks_listed_at < (date_trunc('day', now() at time zone u.timezone) + make_interval(hours => slot.h)) at time zone u.timezone)
    returning u.id, u.timezone`;
  let sent = 0;
  for (const u of lists) {
    const open = await sql<{ title: string; due_at: Date; sender: string | null }[]>`
      select title, due_at, sender from todos where user_id = ${u.id} and not done and mail_link is not null order by due_at`;
    if (!open.length) continue;
    const due = (d: Date) => (d <= new Date() ? "overdue" : `by ${d.toLocaleDateString("en-IN", { timeZone: u.timezone, weekday: "short", day: "numeric", month: "short" })}`);
    await sendPush(u.id, {
      kind: "digest",
      title: `${open.length} task${open.length === 1 ? "" : "s"} from your email to do`,
      body: open.slice(0, 6).map((t) => `${t.title}${t.sender ? ` (${t.sender})` : ""} · ${due(t.due_at)}`).join(" · "),
    });
    sent++;
  }

  const nudges = await sql<{ id: string; user_id: string; title: string; due_at: Date; timezone: string }[]>`
    with due as (
      select t.id from todos t join users u on u.id = t.user_id
      where u.task_nudge_hours > 0 and not t.done and t.mail_link is not null
        and (t.due_at at time zone u.timezone)::date <= (now() at time zone u.timezone)::date
        and extract(hour from now() at time zone u.timezone) >= u.task_day_from and extract(hour from now() at time zone u.timezone) < u.task_day_to
        -- 30 s slack: runs land a hair under a minute apart
        and (t.nudged_at is null or t.nudged_at < now() - make_interval(hours => u.task_nudge_hours) + interval '30 seconds')
        and not exists (select 1 from deadline_states d where d.user_id = t.user_id and d.calendar_id = ${TODO} and d.event_id = t.id::text
          and (d.status = 'done' or d.is_deadline = false or d.next_check_at > now()))
      for update of t skip locked
    )
    update todos t set nudged_at = now() from due, users u
    where t.id = due.id and u.id = t.user_id
    returning t.id, t.user_id, t.title, t.due_at, u.timezone`;
  for (const t of nudges) {
    // The check-in's buttons answer through its Priorities row, as for any deadline (works from the lock screen).
    const [s] = await sql<{ id: string }[]>`
      insert into deadline_states (user_id, calendar_id, event_id, title, due_at)
      values (${t.user_id}, ${TODO}, ${t.id}, ${t.title}, ${t.due_at})
      on conflict (user_id, calendar_id, event_id) do update set title = excluded.title, due_at = excluded.due_at, updated_at = now()
      returning id`;
    const text = checkinText(t.title, "doing", t.due_at, t.timezone);
    await sendPush(t.user_id, { kind: "checkin", id: s.id, ...text, body: t.due_at <= new Date() ? "Overdue · from your email" : `${text.body} · from your email` });
  }
  return sent + nudges.length;
}

// Once a day after 8 am (user's time), today's plan: "Today: 4 events, first 9:00 am · 3 h free" ·
// "2:40 pm → Finance assignment". On Sunday evenings, also a pointer to the week in review.
async function morningDigest(userId: string, timeZone: string, hidden: string[], now: Date) {
  const u: User = { id: userId, timezone: timeZone, hidden_calendars: hidden };
  let sent = 0;
  const [claim] = await sql<{ id: string; hours: Hours | null }[]>`
    update users set last_digest_on = (now() at time zone ${timeZone})::date
    where id = ${userId}
      and extract(hour from now() at time zone ${timeZone}) >= ${DIGEST_HOUR}
      and (last_digest_on is null or last_digest_on < (now() at time zone ${timeZone})::date)
    returning id, profile->'hours' as hours`;
  if (claim) {
    u.hours = claim.hours;
    const { today, risks, load } = await coachToday(u, now);
    if (today.count || today.blocks.length) {
      await sendPush(userId, { kind: "digest", ...dayPlanText(today, timeZone) });
      sent++;
    }
    // Priorities' Do now list, as the app shows it (the whole 30 days, since Critical/High a week out count).
    const [doNow] = splitNow((await loadPriorities(userId, timeZone, hidden, now, false)).filter((p) => p.status !== "done"), now);
    if (doNow.length) {
      await sendPush(userId, { kind: "digest", ...doNowText(doNow) });
      sent++;
    }
    // More work due in the next days than free time to do it.
    if (load) {
      await sendPush(userId, { kind: "digest", ...workloadText(load) });
      sent++;
    }
    // Once a day: deadlines whose prep won't fit in the free time left ("tight" ones only show in the app).
    const atRisk = risks.filter((r) => r.level === "risk");
    if (atRisk.length) {
      await sendPush(userId, { kind: "digest", ...riskText(atRisk, timeZone) });
      sent++;
    }
    const fixes = await morningCheck(u, now);
    if (fixes.length) {
      await sendPush(userId, { kind: "digest", title: `${fixes.length} clash${fixes.length === 1 ? "" : "es"} today. Approve the fix?`, body: fixes.join(" · ") });
      sent++;
    }
  }
  const [review] = await sql<{ id: string }[]>`
    update users set last_review_on = (now() at time zone ${timeZone})::date
    where id = ${userId}
      and extract(dow from now() at time zone ${timeZone}) = 0
      and extract(hour from now() at time zone ${timeZone}) >= ${REVIEW_HOUR}
      and (last_review_on is null or last_review_on < (now() at time zone ${timeZone})::date)
    returning id`;
  if (review) {
    const r = await coachWeek(u, now);
    const top = r.byCategory[0];
    await sendPush(userId, {
      kind: "review",
      title: "Your week in review",
      body:
        r.note ??
        ([
          top && `Most time on ${top.label.toLowerCase()} (${Math.round(top.minutes / 60)} h)`,
          r.deadlines.total && `${r.deadlines.met} of ${r.deadlines.total} deadlines marked done`,
          r.overdue.length && `${r.overdue.length} to-do${r.overdue.length === 1 ? "" : "s"} overdue`,
        ]
          .filter(Boolean)
          .join(" · ") ||
          "Open Almanac to see where your time went."),
    });
    sent++;
  }
  return sent;
}

type Settings = { id: string; timezone: string; hidden_calendars: string[]; remind_popup: boolean; snooze_minutes: number; alarm_at_start: boolean };

async function remindUser(u: Settings, now: Date) {
  const userId = u.id;
  const timeZone = u.timezone;
  // From the copies in the database; Google is asked only about calendars that changed (cal-cache.ts).
  const calendars = (await cachedCalendars(userId, now)).filter((c) => !u.hidden_calendars.includes(c.id));
  const defaults = new Map(calendars.map((c) => [c.id, c.defaultReminders]));
  const events = await cachedEvents(userId, calendars.map((c) => c.id), now);
  const stages = { remind: u.remind_popup, alarm: u.alarm_at_start };
  const done = await doneKeys(userId);
  // Quiet while busy (a class, meeting, appointment): the end of the busy timed event on now, if any (sendPush holds check-ins and summaries till then).
  const on = events.filter((e) => e.busy && !e.allDay && new Date(e.start) <= now && new Date(e.end) > now);
  const busyUntil = on.length ? new Date(Math.max(...on.map((e) => +new Date(e.end)))) : null;
  await sql`update users set busy_until = ${busyUntil} where id = ${userId}`;

  let sent = 0;
  for (const e of events) {
    if (e.attendees?.find((a) => a.self)?.responseStatus === "declined") continue;
    if (done.has(`${e.calendarId}:${e.id}`)) continue; // ticked Done: no reminders or start alarm
    if (e.away === "ooo") continue; // no reminders or start alarm for being out of office
    for (const due of dueReminders(e, defaults.get(e.calendarId) ?? [], now, timeZone, stages)) {
      const body = describe(e, now, timeZone);
      // The unique key makes each reminder fire once, even if two minute-jobs overlap.
      const [row] = await sql<{ id: string }[]>`
        insert into reminder_deliveries (user_id, calendar_id, event_id, minutes, fire_at, title, body, alarm)
        values (${userId}, ${e.calendarId}, ${e.id}, ${due.minutes}, ${due.fireAt}, ${e.title}, ${body}, ${due.alarm})
        on conflict do nothing
        returning id`;
      if (row) {
        // The start alarm stands alone: earlier pop-ups for this event, still showing or snoozed, are closed.
        if (due.alarm) await sql`
          update reminder_deliveries set status = 'done', snooze_until = null
          where user_id = ${userId} and calendar_id = ${e.calendarId} and event_id = ${e.id} and not alarm and status <> 'done'`;
        await sendPush(userId, { id: row.id, title: e.title, body, snooze: u.snooze_minutes, alarm: due.alarm });
        sent++;
      }
    }
  }
  return sent;
}

// "In 10 min · 10:00 am – 11:00 am · Room 4" in the user's own time zone.
function describe(e: Ev, now: Date, timeZone: string) {
  const time = (s: string) => new Date(s).toLocaleTimeString("en-IN", { timeZone, hour: "numeric", minute: "2-digit" });
  const mins = Math.round((+new Date(e.start) - +now) / 60_000);
  const when = e.allDay
    ? "All day"
    : mins <= 0
      ? `Now · ${time(e.start)} – ${time(e.end)}`
      : `In ${mins < 60 ? `${mins} min` : `${Math.round(mins / 60)} h`} · ${time(e.start)} – ${time(e.end)}`;
  return [when, e.location, e.meetLink && "Google Meet"].filter(Boolean).join(" · ");
}
