-- Paste this whole file into Supabase > SQL Editor and click Run. Safe to run again after each stage.
-- Every table hangs off users(id), so the app is multi-user ready.

create table if not exists users (
  id uuid primary key default gen_random_uuid(),
  google_sub text unique not null,
  email text not null,
  name text,
  timezone text not null default 'Asia/Kolkata',
  created_at timestamptz not null default now()
);

-- Google tokens, AES-256-GCM encrypted by the app before they reach the database.
create table if not exists google_tokens (
  user_id uuid primary key references users(id) on delete cascade,
  refresh_token_enc text not null,
  access_token_enc text,
  access_expires_at timestamptz,
  scope text,
  updated_at timestamptz not null default now()
);

-- Stage 2: calendars the user switched off in the app (Google ids). Doesn't touch Google's own settings.
alter table users add column if not exists hidden_calendars text[] not null default '{}';

-- Stage 6: devices that receive push notifications (one row per browser/phone).
create table if not exists push_subscriptions (
  endpoint text primary key,
  user_id uuid not null references users(id) on delete cascade,
  p256dh text not null,
  auth text not null,
  created_at timestamptz not null default now()
);
create index if not exists push_subscriptions_user on push_subscriptions(user_id);

-- One row per reminder sent: so it fires once, can be snoozed, and can escalate if never acknowledged.
-- Holds only the title and a short line of text; rows are deleted 2 days after they fire.
create table if not exists reminder_deliveries (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references users(id) on delete cascade,
  calendar_id text not null,
  event_id text not null,
  minutes int not null,
  fire_at timestamptz not null,
  title text not null,
  body text not null,
  status text not null default 'sent' check (status in ('sent', 'snoozed', 'done')),
  snooze_until timestamptz,
  sent_at timestamptz not null default now(),
  acked_at timestamptz,
  unique (user_id, calendar_id, event_id, minutes, fire_at)
);
create index if not exists reminder_deliveries_snoozed on reminder_deliveries(snooze_until) where status = 'snoozed';
-- Alert stages: 1) pop-up at each reminder time, 2) again after the snooze time if not answered,
-- 3) full-screen alarm when the event starts. Each can be set in the menu.
alter table users add column if not exists remind_popup boolean not null default true;
alter table users add column if not exists snooze_minutes int not null default 5 check (snooze_minutes between 1 and 120);
alter table users add column if not exists alarm_at_start boolean not null default true;
alter table reminder_deliveries add column if not exists alarm boolean not null default false; -- stage 3
alter table reminder_deliveries add column if not exists repeated boolean not null default false; -- stage 2 already sent

-- Priorities: your choices and check-in progress per deadline. Title and due time are kept so
-- check-in notifications can name the task; rows are deleted a week after the deadline.
create table if not exists deadline_states (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references users(id) on delete cascade,
  calendar_id text not null,
  event_id text not null,
  title text not null,
  due_at timestamptz not null,
  is_deadline boolean, -- shown in Priorities? null = decide automatically
  status text not null default 'open' check (status in ('open', 'doing', 'later', 'stuck', 'done')),
  next_check_at timestamptz,
  later_count int not null default 0,
  updated_at timestamptz not null default now(),
  unique (user_id, calendar_id, event_id)
);
create index if not exists deadline_states_due_check on deadline_states(next_check_at) where next_check_at is not null;
alter table users add column if not exists last_digest_on date;
alter table deadline_states drop column if exists severity_override;
-- When the last check-in ("Finished X?", "Time to start X") was sent; cleared once answered. The open app
-- shows unanswered ones as alerts.
alter table deadline_states add column if not exists checkin_sent_at timestamptz;

-- Your severity choices, remembered per event name ("gym" → low), so repeating events keep them.
create table if not exists severity_rules (
  user_id uuid not null references users(id) on delete cascade,
  title_key text not null,
  severity text not null check (severity in ('low', 'medium', 'high', 'critical')),
  primary key (user_id, title_key)
);

-- To-do list. A to-do can be given a block of time on the calendar (calendar_id/event_id), which then
-- shows up in Priorities like any other event.
create table if not exists todos (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references users(id) on delete cascade,
  title text not null,
  due_at timestamptz,
  minutes int not null default 60 check (minutes between 5 and 720), -- how long it takes, used when booking time
  done boolean not null default false,
  calendar_id text,
  event_id text,
  scheduled_at timestamptz,
  created_at timestamptz not null default now()
);
create index if not exists todos_user on todos(user_id);

-- Auto-planner. auto = Almanac finds and keeps a time for this to-do; group_id ties together the parts of a task
-- that was split into sessions (kept on different days).
alter table todos add column if not exists auto boolean not null default false;
alter table todos add column if not exists group_id uuid;
alter table todos add column if not exists done_at timestamptz; -- when it was ticked off, for the week in review
alter table users add column if not exists last_review_on date; -- last Sunday the week-in-review notification went out
-- Focus time and habits ("Gym, 3 times a week, evenings"). Their blocks live only in Google Calendar, tagged
-- almanacPlan=routine:<id>, so no event data is stored here.
create table if not exists routines (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references users(id) on delete cascade,
  title text not null,
  minutes int not null check (minutes between 15 and 480),
  per_week int not null check (per_week between 1 and 7),
  time_of_day text not null default 'any' check (time_of_day in ('morning', 'afternoon', 'evening', 'any')),
  created_at timestamptz not null default now()
);
create index if not exists routines_user on routines(user_id);
alter table users add column if not exists planned_at timestamptz; -- last auto-plan run
-- Planning mode: 'ask' = the planner only suggests, and you approve each change; 'auto' = it books and moves by itself.
alter table users add column if not exists plan_mode text not null default 'ask' check (plan_mode in ('ask', 'auto'));
-- The planner's suggestions waiting for your OK. key = item + block + time, so the same suggestion keeps its id
-- across runs. "Not now" (dismissed_at) quiets suggestions for that item for 6 hours. Deleted once applied or stale.
create table if not exists plan_suggestions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references users(id) on delete cascade,
  key text not null,
  kind text not null check (kind in ('todo', 'routine', 'event')), -- event: one of your own, from the morning check
  item_id uuid, -- the to-do or habit (null for an event)
  title text not null,
  reason text not null check (reason in ('new', 'clash', 'rollover')),
  from_calendar_id text, -- the block to move (null = book a new one)
  from_event_id text,
  from_start timestamptz,
  to_start timestamptz not null,
  to_end timestamptz not null,
  dismissed_at timestamptz,
  created_at timestamptz not null default now(),
  unique (user_id, key)
);

-- Google Sheet sync was removed (Almanac only asks for Google Calendar access now).
alter table users drop column if exists sheet_id;
alter table users drop column if exists sheet_synced_at;
alter table users drop column if exists sheet_name;
alter table users drop column if exists sheet_version;

-- Row Level Security with no policies blocks Supabase's public API from these tables.
-- The app connects as the database owner, which is unaffected.
alter table users enable row level security;
alter table google_tokens enable row level security;
alter table push_subscriptions enable row level security;
alter table reminder_deliveries enable row level security;
alter table deadline_states enable row level security;
alter table severity_rules enable row level security;
alter table todos enable row level security;
alter table routines enable row level security;
alter table plan_suggestions enable row level security;

-- The AI's latest priority ratings for the next 5 days, one row per user: what was rated (signature = the
-- items and their times), and for each item {key, due, severity, reason}. Re-rated when the list changes or
-- gets old, at most every 30 minutes; the rules fill in for anything not rated.
create table if not exists priority_ratings (
  user_id uuid primary key references users(id) on delete cascade,
  signature text not null,
  ratings jsonb not null default '[]',
  rated_at timestamptz not null default now()
);
alter table priority_ratings enable row level security;

-- While the auto-planner runs for a user (one run at a time); expires by itself in case a run dies.
alter table users add column if not exists planning_until timestamptz;

-- Which site the device switched notifications on from (the live site or a copy running on a computer). Each
-- site only notifies its own devices, so the live site never sends to a test copy's. Filled in on the next visit.
alter table push_subscriptions add column if not exists origin text;

-- "About you" from the welcome pop-up: {role, title, focus[], note}, read by the AI when rating priorities.
-- null = not asked yet (the pop-up shows); {} or blanks = skipped.
alter table users add column if not exists profile jsonb;

-- A name for each device ("Chrome on Windows") and when the app was last opened on it, for Settings > Alerts.
alter table push_subscriptions add column if not exists device text;
alter table push_subscriptions add column if not exists seen_at timestamptz not null default now();

-- Android app sign-in: Google sign-in happens in the phone's browser, then hands the session to the app through a
-- one-time code (kept 2 minutes, usable once, only by the app that started it: it must show the secret behind
-- `challenge`). The session cookie is stored encrypted.
create table if not exists app_handoffs (
  code_hash text primary key,
  challenge text not null,
  cookies_enc text not null,
  expires_at timestamptz not null
);
alter table app_handoffs enable row level security;

-- Small server notes. announced_build: the newest Android app build every phone with the app has been told about
-- (the cron sends "New version of Almanac" once per build, see src/lib/android-build.json).
create table if not exists app_meta (
  key text primary key,
  value text not null
);
alter table app_meta enable row level security;

-- Your own colour for a calendar in Almanac ({calendar id: "#rrggbb"}; Google Calendar keeps its colours), and
-- calendars taken off the menu list (they're also in hidden_calendars, so their events and reminders stop).
alter table users add column if not exists calendar_colors jsonb not null default '{}';
alter table users add column if not exists removed_calendars text[] not null default '{}';

-- The day the "Sign in to Almanac again" notification last went out (once a day while Google refuses the saved sign-in).
alter table users add column if not exists reauth_warned_on date;

-- Reading email for meetings, calls and deadlines (only when switched on in Settings and Gmail was allowed).
-- mail_checked_at: up to when new mail has been read. Email text is never stored: only what was found in it,
-- with a short quote of the words that asked for it, kept 30 days.
alter table users add column if not exists mail_on boolean not null default false;
alter table users add column if not exists mail_checked_at timestamptz;
create table if not exists mail_finds (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references users(id) on delete cascade,
  message_id text not null,
  kind text not null check (kind in ('meeting', 'call', 'deadline')),
  title text not null,
  start_at timestamptz not null, -- the meeting or call's start, or the deadline
  end_at timestamptz,            -- null for a deadline
  quote text not null,
  sender text not null,
  status text not null default 'waiting' check (status in ('waiting', 'added', 'dismissed')),
  created_at timestamptz not null default now(),
  unique (user_id, message_id, title)
);
alter table mail_finds enable row level security;
alter table mail_finds add column if not exists summary text not null default ''; -- the AI's few words: "Wants a quick 15-min call"
alter table mail_finds add column if not exists thread_id text; -- the email's conversation in Gmail, for Open in Gmail
-- Which emails have been read already (their Gmail id only), so each check can look back an hour (Gmail's search lists
-- a new email only after a delay) without reading anything twice. Kept 2 days.
create table if not exists mail_seen (
  user_id uuid not null references users(id) on delete cascade,
  message_id text not null,
  seen_at timestamptz not null default now(),
  primary key (user_id, message_id)
);
alter table mail_seen enable row level security;

-- The AI's short note at the top of the week in review, written at most once a day: {"on": "YYYY-MM-DD", "text": "..."}.
alter table users add column if not exists week_note jsonb;

-- Several Google accounts in one Almanac. Each connected account has its own login here (encrypted like above); the
-- one you sign in with is the main one, more can be attached. Replaces google_tokens, which stays (unused) until
-- this is confirmed working; the insert copies today's logins over and does nothing when run again.
create table if not exists google_accounts (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references users(id) on delete cascade,
  google_sub text unique not null,
  email text not null,
  is_main boolean not null default false,
  refresh_token_enc text not null,
  access_token_enc text,
  access_expires_at timestamptz,
  scope text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index if not exists google_accounts_one_main on google_accounts (user_id) where is_main;
alter table google_accounts enable row level security;
insert into google_accounts (user_id, google_sub, email, is_main, refresh_token_enc, access_token_enc, access_expires_at, scope, updated_at)
select u.id, u.google_sub, u.email, true, t.refresh_token_enc, t.access_token_enc, t.access_expires_at, t.scope, t.updated_at
from google_tokens t join users u on u.id = t.user_id
on conflict (google_sub) do nothing;

-- Which connected account each calendar comes from, so a change to an event goes through that account's login.
-- Saved whenever the calendars are listed.
create table if not exists account_calendars (
  user_id uuid not null references users(id) on delete cascade,
  calendar_id text not null,
  account_id uuid not null references google_accounts(id) on delete cascade,
  primary key (user_id, calendar_id)
);
alter table account_calendars enable row level security;
-- When Google stopped accepting an added account's login (Settings → Account shows Reconnect); cleared on reconnecting.
alter table google_accounts add column if not exists broken_at timestamptz;
-- Settings → Account → "New events go to": the calendar (any connected account's) that new events, to-dos and
-- Almanac's own blocks are added to. Null = the main account's own calendar.
alter table users add column if not exists default_calendar text;
-- Reading every connected inbox: when each was last read (null: never, so the first look goes back a week; a main
-- account without one yet uses users.mail_checked_at), and which inbox each find came from (null: the main one).
alter table google_accounts add column if not exists mail_checked_at timestamptz;
alter table mail_finds add column if not exists account_email text;
-- The email asked for a meeting or call but gave no time: Almanac suggests one, and you pick before it's added
-- (never added by itself, even in Automatic mode).
alter table mail_finds add column if not exists pick_time boolean not null default false;
-- Who sent the email (their address), so Add can send them a calendar invite. Null on finds from before this.
alter table mail_finds add column if not exists sender_email text;
-- People: everyone you email with, from Gmail's headers only (never the email text): who you write to and who
-- writes to your Primary inbox, newsletters and automated senders left out. sent / received: emails each way that
-- Almanac has counted; last_at: the latest of them. hidden: taken off the list (it isn't counted again either).
create table if not exists people (
  user_id uuid not null references users(id) on delete cascade,
  email text not null,
  name text not null default '',
  sent int not null default 0,
  received int not null default 0,
  last_at timestamptz,
  hidden boolean not null default false,
  primary key (user_id, email)
);
alter table people enable row level security;
-- Gathering people from each inbox: the newest email counted (null: never looked, so the first look takes the
-- latest 150 each way from the last 6 months) and when it was last looked at (every 10 minutes).
alter table google_accounts add column if not exists people_cursor timestamptz;
alter table google_accounts add column if not exists people_checked_at timestamptz;
-- What the assistant was asked to remember ("Remember that I have gym on Tuesdays"): short lines it reads with
-- every question, which they can ask it to forget. At most 30.
alter table users add column if not exists memories jsonb not null default '[]';
-- The accounts Almanac works with (the ☰ menu): Home, Calendar, Mail and the assistant use only these. Empty: all of
-- them. Background reminders and email reading still cover every account, so nothing slips while one is switched off.
alter table users add column if not exists active_accounts uuid[] not null default '{}';
-- A Google Task's time of day, which Almanac keeps itself: Google's Tasks API saves the date only. The task shows
-- and reminds at this time in Almanac (Google Calendar doesn't see it). minutes: after midnight in time_zone.
create table if not exists task_times (
  user_id uuid not null references users(id) on delete cascade,
  task_id text not null,
  minutes int not null check (minutes between 0 and 1439),
  time_zone text not null,
  primary key (user_id, task_id)
);
alter table task_times enable row level security;
-- To-dos and Google Tasks are one list (task-sync.ts): each to-do is a task in the main account's Google Tasks.
-- task_id: "<list id>~<task id>"; task_updated: Google's "updated" stamp when the two last matched, so a sync can
-- tell which side changed since. tasks_sync_lock: a sync is running (only one at a time, or a to-do could be added twice).
alter table todos add column if not exists task_id text;
alter table todos add column if not exists task_updated text;
create unique index if not exists todos_task on todos(user_id, task_id) where task_id is not null;
alter table users add column if not exists tasks_sync_lock timestamptz;
-- task_sig: the to-do's title, day, done and time when it last matched its task, so a change made in Almanac is
-- seen without reading the task.
alter table todos add column if not exists task_sig text;
-- Every account that allowed Tasks takes part: task_cal is the "tasks~<account id>" calendar a to-do's task is in
-- (new to-dos go to the main account's). tasks_synced_at: when that account's last sync started; the next reads
-- only tasks changed since (all of them the first time).
alter table todos add column if not exists task_cal text;
-- Email requests ("please review…", "approve by Friday") become to-dos. no_due: the email gave no deadline, so it's
-- due by the end of the next working day. A to-do from an email keeps who sent it and a link to the email in Gmail
-- (mail_finds rows go after 30 days); nudged_at: its last "Finished?" reminder.
alter table mail_finds drop constraint if exists mail_finds_kind_check;
alter table mail_finds add constraint mail_finds_kind_check check (kind in ('meeting', 'call', 'deadline', 'request'));
alter table mail_finds add column if not exists no_due boolean not null default false;
-- The email's subject and its web links (at most 5, no unsubscribe links), shown on its card.
alter table mail_finds add column if not exists subject text not null default '';
alter table mail_finds add column if not exists links text[] not null default '{}';
alter table todos add column if not exists sender text;
alter table todos add column if not exists mail_link text;
alter table todos add column if not exists nudged_at timestamptz;
-- How email to-dos remind you (Settings → Read my email, src/lib/task-remind.ts). task_remind: the choice shown;
-- the times it stands for: task_list_hours (a list of what's open at each of these hours), task_nudge_hours (a
-- "Finished?" this often from the due day until done; 0: never), only between task_day_from and task_day_to.
-- tasks_listed_at: the last list.
alter table users add column if not exists task_remind text not null default 'due_day';
alter table users drop constraint if exists users_task_remind_check;
alter table users add constraint users_task_remind_check check (task_remind in ('off', 'morning', 'twice', 'due_day', 'custom'));
alter table users add column if not exists tasks_listed_at timestamptz;
alter table users add column if not exists task_list_hours smallint[] not null default '{8}';
alter table users add column if not exists task_nudge_hours smallint not null default 3;
alter table users add column if not exists task_day_from smallint not null default 8;
alter table users add column if not exists task_day_to smallint not null default 21;
alter table google_accounts add column if not exists tasks_synced_at timestamptz;

-- Your own order in Priorities (dragged cards), as Priority keys; '{}' = by date. src/lib/priority.ts withOrder.
alter table users add column if not exists priority_order text[] not null default '{}';
-- Important people (Settings → Planning): a role (HOD, Dean, a client…) marks someone important; their email
-- requests and meetings with them rank one level higher. todos.sender_email: who asked, for an email to-do.
alter table people add column if not exists role text;
alter table todos add column if not exists sender_email text;

-- What the AI read a calendar title as, for titles the rules' words can't tell (any language); asked once per title.
create table if not exists title_kinds (
  user_id uuid not null references users(id) on delete cascade,
  title_key text not null,
  kind text not null check (kind in ('deadline', 'work', 'personal', 'leisure', 'other')),
  primary key (user_id, title_key)
);
alter table title_kinds enable row level security;

-- Who asked, as the AI read the email: a student, faculty (a teacher, colleague or college office) or industry (a
-- company or client); null: anyone else. Kept on the to-do it becomes, for the Who filter.
-- sender_group: the sender's group as the AI named it for this person ("Students", "Clients", "Team"), any role.
alter table mail_finds add column if not exists sender_group text;
alter table todos add column if not exists sender_group text;
alter table mail_finds drop constraint if exists mail_finds_sender_group_check;
alter table todos drop constraint if exists todos_sender_group_check;
update mail_finds set sender_group = initcap(sender_group) || case when sender_group = 'student' then 's' else '' end where sender_group in ('student', 'faculty', 'industry');
update todos set sender_group = initcap(sender_group) || case when sender_group = 'student' then 's' else '' end where sender_group in ('student', 'faculty', 'industry');
-- Alike requests: the AI's short name for routine work many people ask for the same way ("Verify student
-- documents"). An open email to-do with the same batch takes the next one as one more checklist item:
-- [{text, from, link, done}].
alter table mail_finds add column if not exists batch text;
alter table todos add column if not exists batch text;
alter table todos add column if not exists checklist jsonb not null default '[]';
-- Waiting for a reply: emails you sent that asked something and have had no answer for 3 days (Gmail headers and
-- Gmail's short preview only). status: waiting, answered (a reply came) or dismissed (you said it's fine).
create table if not exists mail_waiting (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references users(id) on delete cascade,
  message_id text not null,
  thread_id text not null,
  account_email text not null,
  to_name text not null,
  to_email text not null,
  subject text not null default '',
  sent_at timestamptz not null,
  status text not null default 'waiting' check (status in ('waiting', 'answered', 'dismissed')),
  notified_at timestamptz,
  unique (user_id, message_id)
);
alter table mail_waiting enable row level security;
-- owed: an email to you that asks something, waiting for your reply (to_name / to_email are then its sender, sent_at
-- when it came). Shown, not pushed.
alter table mail_waiting add column if not exists owed boolean not null default false;
-- snippet: Gmail's short preview of the email (its first words), shown under the subject.
alter table mail_waiting add column if not exists snippet text;
alter table users add column if not exists sent_checked_at timestamptz;
-- Quiet during class: nudges (check-ins, lists, email finds, follow-ups) wait while a busy event is on, and go out
-- when it ends. busy_until: the end of the event on now, kept by the minute job; held_pushes: what's waiting.
alter table users add column if not exists quiet_in_events boolean not null default true;
alter table users add column if not exists busy_until timestamptz;
alter table users add column if not exists home_tiles text[]; -- Home's tiles, Settings → General → Home screen; null = tiles.ts DEFAULT_TILES
create table if not exists held_pushes (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references users(id) on delete cascade,
  payload jsonb not null,
  held_at timestamptz not null default now()
);
alter table held_pushes enable row level security;
-- The minute job's copy of each calendar's events for the next two days: reminders are worked out from it instead of
-- asking Google every minute. events: [iCalUID, event] pairs (calendar.ts calendarEvents). Google calls
-- /api/google-push when a calendar changes (a watch channel, renewed weekly), which sets dirty_at; so does any change
-- made in Almanac. The copy is read again then, and every 10 min anyway, every 5 min for Google Tasks (Google can't
-- watch those), and every minute for a calendar with no watch channel.
create table if not exists calendar_sync (
  user_id uuid not null references users(id) on delete cascade,
  calendar_id text not null,
  events jsonb not null default '[]',
  fetched_at timestamptz not null,
  dirty_at timestamptz,
  channel_id text unique,
  channel_token text,
  channel_expires timestamptz,
  watch_failed_at timestamptz,
  primary key (user_id, calendar_id)
);
alter table calendar_sync enable row level security;
-- The minute job's copy of the calendar list (calendar.ts listCalendars), read again every 10 min or when an account changes.
alter table users add column if not exists cal_list jsonb;
alter table users add column if not exists cal_list_at timestamptz;
-- The group you set for a sender yourself (tap the group on an email card): used instead of the AI's guess for their
-- mail, and shown to the AI as an example for others. '' = you took the group off: none for them.
alter table people add column if not exists own_group text; -- not sender_group: mail_finds joins people, and the name would clash

-- "Stop showing mail from this sender" (on an email card): their mail isn't read for meetings and requests any more.
-- Taken back in Settings → Read my email.
alter table people add column if not exists mail_muted boolean not null default false;
-- "Is this for you?": the role, group or code an email gave a task to, when it's not known to be the reader (the card
-- asks); and their answers, which the AI reads with each email: roles they are (known_as) and aren't (not_me).
alter table mail_finds add column if not exists meant_for text; -- no people column of this name (mail_finds joins people)
alter table users add column if not exists known_as text[] not null default '{}';
alter table users add column if not exists not_me text[] not null default '{}';
-- One waiting card per conversation: cards from before that rule, and from a reply or forward of the same ask, go.
-- The newest email's card stays (of one email's several, the first found, its main one).
delete from mail_finds where id in (
  select id from (
    select id, row_number() over (partition by user_id, coalesce(thread_id, message_id) order by first desc, created_at) as n
    from (select *, min(created_at) over (partition by user_id, message_id) as first from mail_finds where status = 'waiting') x
  ) w where n > 1);
