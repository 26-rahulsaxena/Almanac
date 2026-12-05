import { Suspense } from "react";
import { connection } from "next/server";
import { auth, MAIL_READ } from "@/auth";
import { sql } from "@/lib/db";
import { listCalendars } from "@/lib/calendar";
import { listAccounts } from "@/lib/accounts";
import { ReauthError } from "@/lib/google";
import { Landing } from "@/components/landing";
import { CalendarApp } from "@/components/calendar-app";
import { cleanProfile, EMPTY_PROFILE, type Profile } from "@/lib/profile";
import { cleanTiles, DEFAULT_TILES } from "@/lib/tiles";
import { DEFAULT_REMIND, type RemindMode } from "@/lib/task-remind";

// Who's signed in is only known per request, so it streams in behind Suspense (Next 16 cache components).
export default function Page(props: PageProps<"/">) {
  return (
    <Suspense>
      <Content {...props} />
    </Suspense>
  );
}

async function Content({ searchParams }: PageProps<"/">) {
  await connection(); // auth() uses crypto randomness, which must not run during prerender
  const session = await auth();
  if (!session?.user?.id) {
    const { error } = await searchParams;
    return <Landing error={typeof error === "string" ? error : undefined} />;
  }

  const calendars = await listCalendars(session.user.id).catch((err) => {
    if (err instanceof ReauthError) return null;
    throw err;
  });
  if (!calendars) return <Landing error="Reauth" />;

  const [user] = await sql<{ hidden_calendars: string[]; calendar_colors: Record<string, string>; removed_calendars: string[]; remind_popup: boolean; snooze_minutes: number; alarm_at_start: boolean; quiet_in_events: boolean; home_tiles: string[] | null; plan_mode: "ask" | "auto"; profile: Profile | null; mail_on: boolean; task_remind: RemindMode; task_list_hours: number[]; task_nudge_hours: number; task_day_from: number; task_day_to: number; default_calendar: string | null; gmail: boolean }[]>`
    select hidden_calendars, calendar_colors, removed_calendars, remind_popup, snooze_minutes, alarm_at_start, quiet_in_events, home_tiles, plan_mode, profile, mail_on, task_remind, task_list_hours, task_nudge_hours, task_day_from, task_day_to, default_calendar,
      exists (select 1 from google_accounts t where t.user_id = users.id and t.broken_at is null and t.scope like ${MAIL_READ}) as gmail
    from users where id = ${session.user.id}`;
  const accounts = await listAccounts(session.user.id);
  // Only the calendars of accounts switched on in the ☰ menu.
  const on = new Set(accounts.filter((a) => a.active).map((a) => a.id));
  const shownCalendars = calendars.filter((c) => on.has(c.accountId));
  const remind = user ? { mode: user.task_remind, lists: user.task_list_hours, every: user.task_nudge_hours, from: user.task_day_from, to: user.task_day_to } : DEFAULT_REMIND;
  const stages = { remind: user?.remind_popup ?? true, snooze: user?.snooze_minutes ?? 5, alarm: user?.alarm_at_start ?? true, quiet: user?.quiet_in_events ?? true };
  return (
    <CalendarApp name={session.user.name ?? ""} email={session.user.email ?? ""} accounts={accounts} calendars={shownCalendars} defaultCalendar={user?.default_calendar ?? null} hidden={user?.hidden_calendars ?? []} colors={user?.calendar_colors ?? {}} removed={user?.removed_calendars ?? []} stages={stages} planMode={user?.plan_mode ?? "ask"} tiles={cleanTiles(user?.home_tiles) ?? DEFAULT_TILES} mail={{ gmail: !!user?.gmail, on: !!user?.mail_on, remind }} profile={!user ? EMPTY_PROFILE : user.profile && cleanProfile(user.profile)} />
  );
}
