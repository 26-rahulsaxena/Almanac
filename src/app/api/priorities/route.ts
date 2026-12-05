import { auth } from "@/auth";
import { sql } from "@/lib/db";
import { setTaskDone } from "@/lib/calendar";
import { ReauthError } from "@/lib/google";
import { tickStep } from "@/lib/mail";
import { ensureState, loadPriorities, TODO, todoOf } from "@/lib/priorities";
import { InvalidInput } from "@/lib/validate";
import { SAFETY_MS, SEVERITIES, titleKey } from "@/lib/priority";
import { syncTasks } from "@/lib/task-sync";

const ACTIONS = ["severity", "deadline", "doing", "later", "done", "stuck", "open"];

async function me() {
  const id = (await auth())?.user?.id;
  if (!id) return null;
  const [u] = await sql<{ timezone: string; hidden_calendars: string[] }[]>`select timezone, hidden_calendars from users where id = ${id}`;
  return u ? { id, ...u } : null;
}

const fail = (error: string, status = 400) => Response.json({ error }, { status });

// GET /api/priorities → deadlines and tasks in the next 30 days (other events in the next 5).
export async function GET() {
  const u = await me();
  if (!u) return fail("signin", 401);
  try {
    return Response.json(await loadPriorities(u.id, u.timezone, u.hidden_calendars, new Date(), true));
  } catch (err) {
    if (err instanceof ReauthError) return fail("reauth", 401);
    throw err;
  }
}

// POST /api/priorities {calendarId, eventId, action, ...} → change one item, returns the updated list.
//   severity {severity | null}: remembered for every event with the same name (null = back to the suggestion)
//   deadline {deadline: true | false | null}: show in / hide from Priorities      doing {minutes}
//   later {until: ISO}           done, stuck, open (undo)
// POST /api/priorities {calendarId: "todo", eventId, action: "step", step, done} → ticks one step of an email to-do
// alike requests joined (or back on), returns the updated list.
// POST /api/priorities {action: "order", keys} → your own order (dragged cards), keys in order; [] = by date. {ok}.
export async function POST(req: Request) {
  const u = await me();
  if (!u) return fail("signin", 401);
  const b = await req.json().catch(() => null);
  if (b?.action === "order") {
    const keys = b.keys;
    if (!Array.isArray(keys) || keys.length > 300 || !keys.every((k) => typeof k === "string" && k.length <= 1400)) return fail("Invalid order");
    await sql`update users set priority_order = ${keys} where id = ${u.id}`;
    return Response.json({ ok: true });
  }
  const { calendarId, eventId, action } = b ?? {};
  if (action === "step") {
    if (calendarId !== TODO || typeof eventId !== "string" || !Number.isInteger(b.step) || b.step < 0 || typeof b.done !== "boolean") return fail("Invalid request");
    try {
      if (!/^[0-9a-f-]{36}$/.test(eventId)) return fail("Invalid request");
      await tickStep(u.id, eventId, b.step, b.done);
      return Response.json(await loadPriorities(u.id, u.timezone, u.hidden_calendars));
    } catch (err) {
      if (err instanceof InvalidInput) return fail(err.message);
      if (err instanceof ReauthError) return fail("reauth", 401);
      console.error(err);
      return fail("Couldn't tick that. Try again.", 502);
    }
  }
  if (typeof calendarId !== "string" || calendarId.length > 300 || typeof eventId !== "string" || eventId.length > 1024 || !ACTIONS.includes(action)) {
    return fail("Invalid request");
  }

  try {
    const row = await ensureState(u.id, u.timezone, calendarId, eventId);
    const where = sql`where id = ${row.id}`;
    switch (action) {
      case "severity": {
        if (b.severity !== null && !SEVERITIES.includes(b.severity)) return fail("Invalid severity");
        const key = titleKey(row.title);
        if (b.severity === null) await sql`delete from severity_rules where user_id = ${u.id} and title_key = ${key}`;
        else {
          await sql`
            insert into severity_rules (user_id, title_key, severity) values (${u.id}, ${key}, ${b.severity})
            on conflict (user_id, title_key) do update set severity = excluded.severity`;
        }
        break;
      }
      case "deadline":
        if (![true, false, null].includes(b.deadline)) return fail("Invalid choice");
        await sql`update deadline_states set is_deadline = ${b.deadline} ${where}`;
        break;
      case "doing":
        if (!Number.isInteger(b.minutes) || b.minutes < 5 || b.minutes > 480) return fail("Pick between 5 minutes and 8 hours");
        await sql`update deadline_states set status = 'doing', next_check_at = now() + make_interval(mins => ${b.minutes}) ${where}`;
        break;
      case "later": {
        const until = new Date(b.until);
        // Never later than 2 hours before the deadline.
        if (isNaN(+until) || +until < Date.now() + 5 * 60_000 || +until > +row.due_at - SAFETY_MS + 60_000) return fail("That's too close to the deadline");
        await sql`update deadline_states set status = 'later', next_check_at = ${until}, later_count = later_count + 1 ${where}`;
        break;
      }
      case "done":
        await setTaskDone(u.id, calendarId, eventId, true);
        await sql`update deadline_states set status = 'done', next_check_at = null ${where}`;
        await tellGoogle(u, await sql`update todos set done = true, done_at = now() where user_id = ${u.id} and ${todoOf(calendarId, eventId)}`);
        break;
      case "stuck":
        await sql`update deadline_states set status = 'stuck', next_check_at = now() + interval '1 hour' ${where}`;
        break;
      case "open":
        await setTaskDone(u.id, calendarId, eventId, false);
        await sql`update deadline_states set status = 'open', next_check_at = null ${where}`;
        await tellGoogle(u, await sql`update todos set done = false, done_at = null where user_id = ${u.id} and ${todoOf(calendarId, eventId)}`);
        break;
    }
    // Any answer here also settles a check-in that was waiting.
    if (action !== "severity") await sql`update deadline_states set checkin_sent_at = null ${where}`;
    return Response.json(await loadPriorities(u.id, u.timezone, u.hidden_calendars));
  } catch (err) {
    if (err instanceof ReauthError) return fail("reauth", 401);
    console.error(err);
    return fail("Couldn't update that deadline. Try again.", 502);
  }
}

// A to-do ticked here is also a Google Task: sync before the list is read again, or the still-open task would show
// up as a card of its own.
async function tellGoogle(u: { id: string; timezone: string }, changed: { count: number }) {
  if (changed.count) await syncTasks(u).catch((err) => console.error("Google Tasks sync:", err));
}
