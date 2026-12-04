import { getTask, listCalendars, listEvents, TASKS, type Ev } from "./calendar";
import { sql } from "./db";
import { gcal } from "./google";
import { aiRatings, type RateItem, type Rating } from "./ai-priority";
import { byPriority, effective, isTracked, NEAR_DAYS, suggest, timeLeft, titleKey, WINDOW_DAYS, type Category, type Severity, type Status } from "./priority";
import { midnightIn } from "./reminders";

export type Priority = {
  key: string; // calendarId:eventId
  calendarId: string;
  eventId: string;
  title: string;
  due: string; // ISO instant
  allDay: boolean;
  category: Category;
  suggested: Severity;
  reason: string;
  ai: boolean; // suggested by the AI (otherwise by the rules)
  prepMinutes?: number; // on deadlines the AI rated: preparation it's worth, in all, and in how many sittings
  prepSessions?: number;
  severity: Severity; // what's shown: your choice, or the suggestion raised by repeated "Later"s
  chosen: Severity | null; // your choice for every event with this name
  manual: boolean | null; // "Show in priorities" / "Hide from priorities"; null = automatic
  status: Status;
  nextCheck: string | null;
  laterCount: number;
  from?: string; // a to-do from an email: who asked, and the email in Gmail
  link?: string;
  rank?: number; // where you dragged it (users.priority_order); none: by date
};

// The calendarId of a to-do from an email in Priorities (its eventId is the to-do's id).
export const TODO = "todo";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
type MailTodo = { id: string; title: string; due_at: Date; sender: string | null; mail_link: string; task_id: string | null; calendar_id: string | null; event_id: string | null };

// The to-do a Priorities item is (a "where" condition): the email to-do itself, or the to-do booked as that event.
export const todoOf = (calendarId: string, eventId: string) =>
  calendarId === TODO ? (UUID.test(eventId) ? sql`id = ${eventId}` : sql`false`) : sql`calendar_id = ${calendarId} and event_id = ${eventId}`;

// A request from an email: high within a day, critical within SOON hours or once overdue (it stays until done).
function mailSeverity(due: Date, now: Date): Severity {
  const hours = (+due - +now) / 3_600_000;
  return hours <= 3 ? "critical" : hours <= 24 ? "high" : "medium";
}

type State = {
  calendar_id: string;
  event_id: string;
  is_deadline: boolean | null;
  status: Status;
  next_check_at: Date | null;
  later_count: number;
};

// The words of a check-in, shared by the notification and the in-app alert.
export function checkinText(title: string, status: string, due: Date, timeZone: string) {
  const when = due.toLocaleString("en-IN", { timeZone, weekday: "short", hour: "numeric", minute: "2-digit" });
  return {
    ask: (status === "later" ? "start" : "finished") as "start" | "finished",
    title: status === "later" ? `Time to start “${title}”` : `Finished “${title}”?`,
    body: `Due ${when}${status === "stuck" ? " · still stuck? Open Almanac to replan" : ""}`,
  };
}

// All-day items count from the start of that day in the user's time zone, to be safe.
export const dueAt = (e: Pick<Ev, "start" | "allDay">, timeZone: string) => (e.allDay ? midnightIn(e.start, timeZone) : new Date(e.start));

// The next `days` from the user's visible calendars (deadlines, tasks and email to-dos; plain events only for the
// next NEAR_DAYS), ranked by kind of task and time left. The suggested level comes from the AI's ratings when it
// has rated the item (rate: may ask it now, else only saved ratings are used), otherwise from the rules.
export async function loadPriorities(userId: string, timeZone: string, hidden: string[], now = new Date(), rate = false, days = WINDOW_DAYS): Promise<Priority[]> {
  const until = new Date(+now + days * 86_400_000);
  const near = +now + NEAR_DAYS * 86_400_000;
  const calendars = (await listCalendars(userId)).filter((c) => !hidden.includes(c.id));
  const calendarName = new Map(calendars.map((c) => [c.id, c.name]));
  const [events, states, rules, todos, mailTodos, [mine]] = await Promise.all([
    listEvents(userId, calendars.map((c) => c.id), now.toISOString(), until.toISOString()),
    sql<State[]>`select calendar_id, event_id, is_deadline, status, next_check_at, later_count from deadline_states where user_id = ${userId}`,
    sql<{ title_key: string; severity: Severity }[]>`select title_key, severity from severity_rules where user_id = ${userId}`,
    // Unbooked to-dos are rated in the same AI request, for What now? and Today (they aren't listed here).
    sql<{ id: string; title: string; minutes: number; due_at: Date | null }[]>`
      select id, title, minutes, due_at from todos where user_id = ${userId} and not done and event_id is null`,
    // To-dos from email are listed, overdue ones too, until done.
    sql<MailTodo[]>`
      select id, title, due_at, sender, mail_link, task_id, calendar_id, event_id from todos
      where user_id = ${userId} and not done and mail_link is not null and due_at < ${until}`,
    sql<{ priority_order: string[] }[]>`select priority_order from users where id = ${userId}`,
  ]);
  const rankOf = new Map((mine?.priority_order ?? []).map((k, i) => [k, i]));
  const stateOf = new Map(states.map((s) => [`${s.calendar_id}:${s.event_id}`, s]));
  const ruleOf = new Map(rules.map((r) => [r.title_key, r.severity]));
  // An email to-do's calendar block and its Google Task would be the same thing twice.
  const blocks = new Set(mailTodos.map((t) => `${t.calendar_id}:${t.event_id}`));
  const taskIds = new Set(mailTodos.map((t) => t.task_id));

  const toRate: RateItem[] = [];
  const list = events.flatMap((e): Priority[] => {
      const key = `${e.calendarId}:${e.id}`;
      if (blocks.has(key) || (e.calendarId.startsWith(TASKS) && taskIds.has(e.id))) return [];
      const s = stateOf.get(key);
      const item = { ...e, calendarName: calendarName.get(e.calendarId), guests: e.attendees?.filter((a) => !a.self).length };
      const declined = e.attendees?.find((a) => a.self)?.responseStatus === "declined";
      const due = dueAt(e, timeZone);
      // Out of office and focus time are about your availability, not tasks to rank; a completed Google Task is done.
      if (declined || e.away || e.done || due <= now || !isTracked(item, s?.is_deadline ?? null)) return [];
      const { severity, reason, category } = suggest(item, due, now);
      if (+due > near && category !== "deadline" && !e.calendarId.startsWith(TASKS) && s?.is_deadline !== true) return [];
      const chosen = ruleOf.get(titleKey(e.title)) ?? null;
      const status = s?.status ?? "open";
      const cal = item.calendarName;
      if (status !== "done") {
        toRate.push({ key, title: e.title, due: due.toISOString(), end: e.allDay ? null : e.end, allDay: e.allDay, deadline: category === "deadline", guests: item.guests ?? 0, calendar: cal && !cal.includes("@") ? cal : undefined });
      }
      return [
        {
          key,
          calendarId: e.calendarId,
          eventId: e.id,
          title: e.title,
          due: due.toISOString(),
          allDay: e.allDay,
          category,
          suggested: severity,
          reason,
          ai: false,
          severity: effective(severity, chosen, s?.later_count ?? 0),
          chosen,
          manual: s?.is_deadline ?? null,
          status,
          nextCheck: s?.next_check_at?.toISOString() ?? null,
          laterCount: s?.later_count ?? 0,
        },
      ];
    });

  for (const t of mailTodos) {
    const key = `${TODO}:${t.id}`;
    const s = stateOf.get(key);
    if (s?.is_deadline === false) continue; // hidden from Priorities
    const chosen = ruleOf.get(titleKey(t.title)) ?? null;
    const suggested = mailSeverity(t.due_at, now);
    const from = "From your email"; // the card shows who sent it
    list.push({
      key,
      calendarId: TODO,
      eventId: t.id,
      title: t.title,
      due: t.due_at.toISOString(),
      allDay: false,
      category: "deadline",
      suggested,
      reason: t.due_at > now ? `${from} · in ${timeLeft(t.due_at, now)}` : `${from} · overdue`,
      ai: false,
      severity: effective(suggested, chosen, s?.later_count ?? 0),
      chosen,
      manual: s?.is_deadline ?? null,
      status: s?.status === "done" ? "open" : (s?.status ?? "open"), // done in Priorities but un-ticked in the to-do list
      nextCheck: s?.next_check_at?.toISOString() ?? null,
      laterCount: s?.later_count ?? 0,
      from: t.sender ?? undefined,
      link: t.mail_link,
    });
  }
  for (const t of todos) {
    toRate.push({ key: `todo:${t.id}`, title: t.title, due: t.due_at?.toISOString() ?? "", end: null, allDay: false, deadline: false, guests: 0, todo: { minutes: t.minutes } });
  }
  const rated = await aiRatings(userId, timeZone, toRate, now, rate).catch((err) => {
    console.error("AI priority ratings:", err);
    return new Map<string, Rating>();
  });
  return list
    .map((p): Priority => (rankOf.has(p.key) ? { ...p, rank: rankOf.get(p.key) } : p))
    .map((p) => {
      const r = rated.get(`${p.key}|${p.due}`);
      if (!r || +new Date(p.due) <= +now) return p; // an overdue email to-do keeps "overdue"
      const prep = r.prep !== undefined ? { prepMinutes: r.prep, prepSessions: r.sessions } : {};
      return { ...p, ...prep, ai: true, suggested: r.severity, reason: `${r.reason} · in ${timeLeft(new Date(p.due), now)}`, severity: effective(r.severity, p.chosen, p.laterCount) };
    })
    .sort(byPriority);
}

// Makes sure a state row exists for this event, with its current title and due time read from Google (or, for a
// to-do from an email, from the to-do).
export async function ensureState(userId: string, timeZone: string, calendarId: string, eventId: string) {
  if (calendarId === TODO) {
    const [t] = UUID.test(eventId) ? await sql<{ title: string; due_at: Date }[]>`select title, due_at from todos where id = ${eventId} and user_id = ${userId} and due_at is not null` : [];
    if (!t) throw new Error("No such to-do");
    const [row] = await sql<{ id: string; due_at: Date; title: string }[]>`
      insert into deadline_states (user_id, calendar_id, event_id, title, due_at)
      values (${userId}, ${TODO}, ${eventId}, ${t.title}, ${t.due_at})
      on conflict (user_id, calendar_id, event_id) do update set title = excluded.title, due_at = excluded.due_at, updated_at = now()
      returning id, due_at, title`;
    return row;
  }
  const e = calendarId.startsWith(TASKS)
    ? await getTask(userId, calendarId, eventId)
    : await gcal<{ summary?: string; start: { date?: string; dateTime?: string } }>(
        userId,
        `/calendars/${encodeURIComponent(calendarId)}/events/${encodeURIComponent(eventId)}?fields=summary,start`,
      );
  const due = dueAt({ start: e.start.dateTime ?? e.start.date!, allDay: !e.start.dateTime }, timeZone);
  const [row] = await sql<{ id: string; due_at: Date; title: string }[]>`
    insert into deadline_states (user_id, calendar_id, event_id, title, due_at)
    values (${userId}, ${calendarId}, ${eventId}, ${e.summary ?? "(No title)"}, ${due})
    on conflict (user_id, calendar_id, event_id) do update set title = excluded.title, due_at = excluded.due_at, updated_at = now()
    returning id, due_at, title`;
  return row;
}
