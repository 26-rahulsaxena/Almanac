// Find a time: the first stretches in the coming week when you and your guests are all free, in your day's hours.
// Google gives someone's free/busy only when their calendar is visible to one of your Google accounts (the same
// organisation, or shared with you); anyone else is marked unseen and left out. Guests still get the usual invite.

import { FREEBUSY_SCOPE } from "@/auth";
import { sql } from "./db";
import { googleAs, type GoogleAccount } from "./google";
import { freeByDay } from "./plan";
import { upcoming, type User } from "./planner";
import type { Ev } from "./calendar";
import type { Hours } from "./profile";
import { midnightIn } from "./reminders";

const DAYS = 7;
const SLOTS = 6;
type Span = { start: string; end: string };
type Busy = Pick<Ev, "start" | "end" | "allDay" | "busy">;
type FreeBusy = { calendars?: Record<string, { busy?: Span[]; errors?: unknown[] }> };

export type FoundTime = {
  people: { email: string; seen: boolean }[];
  slots: Span[];
  allow?: boolean; // your main account hasn't allowed free/busy yet: sign in again to allow it
};

// Compare: the people you picked in the Calendar drawer, with their busy times over the days on screen.
export type Compared = { people: { email: string; seen: boolean; busy: Span[] }[]; allow?: boolean };

export async function compare(userId: string, emails: string[], from: Date, to: Date): Promise<Compared> {
  const { seen, allow } = await theirBusy(userId, emails, from, to);
  return { people: emails.map((email, i) => ({ email, seen: !!seen[i], busy: seen[i] ?? [] })), ...(allow && { allow }) };
}

// Free stretches of at least `minutes` where nobody is busy, from `from` for a week; the first SLOTS of them.
export function commonSlots(mine: Busy[], theirs: Span[][], from: Date, timeZone: string, minutes: number, hours?: Hours | null): Span[] {
  const busy = [...mine, ...theirs.flat().map((s) => ({ ...s, allDay: false, busy: true }))];
  return freeByDay(busy, from, timeZone, DAYS, minutes, hours)
    .flatMap((d) => d.slots)
    .slice(0, SLOTS)
    .map((s) => ({ start: s.start.toISOString(), end: s.end.toISOString() }));
}

export async function findTime(u: User, emails: string[], day: string, minutes: number): Promise<FoundTime> {
  const from = new Date(Math.max(Date.now(), +midnightIn(day, u.timezone)));
  const to = new Date(+from + DAYS * 86_400_000);
  const [{ seen, allow }, { events }] = await Promise.all([theirBusy(u.id, emails, from, to), upcoming(u, from, DAYS + 1, true)]);
  return {
    people: emails.map((email, i) => ({ email, seen: !!seen[i] })),
    slots: commonSlots(events, seen.filter((s) => !!s), from, u.timezone, minutes, u.hours),
    ...(allow && { allow }),
  };
}

// Each person's busy times in [from, to), or undefined when none of your accounts can see their calendar.
// allow: your main account hasn't allowed free/busy yet.
export async function theirBusy(userId: string, emails: string[], from: Date, to: Date) {
  const accounts = await sql<(GoogleAccount & { scope: string | null })[]>`
    select id, is_main as main, scope from google_accounts where user_id = ${userId} and broken_at is null`;
  const allowed = accounts.filter((a) => a.scope?.includes(FREEBUSY_SCOPE));
  // Asked through each of your accounts: a colleague's calendar may be visible to your work account only.
  const answers = await Promise.all(
    allowed.map((a) =>
      googleAs<FreeBusy>(a, "https://www.googleapis.com/calendar/v3/freeBusy", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ timeMin: from.toISOString(), timeMax: to.toISOString(), items: emails.map((id) => ({ id })) }),
      }).catch((err) => (console.error("Find a time:", err), {} as FreeBusy)),
    ),
  );
  const seen = emails.map((email) => answers.map((r) => r.calendars?.[email]).find((c) => c?.busy && !c.errors?.length)?.busy);
  return { seen, allow: !allowed.some((a) => a.main) };
}
