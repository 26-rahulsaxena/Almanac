# Almanac: email tasks and a personal workspace (plan)

Agreed on 4 Dec 2026. Parts 1 to 4 are built; the workspace ideas are not built yet.

## Decided
- **Almanac is for anyone** (Dec 2026): students, teachers, office staff, managers, freelancers, families. Nothing may assume a college: groups, roles and wording come from the user's own "About you" and data, with examples from several kinds of work.

- The Priorities list covers the **next 30 days** (`WINDOW_DAYS` in `src/lib/priority.ts`).
- The "Skipped" list shows only tasks the user set aside with "Not now", not every email the AI passed over.
- Almanac never sends an email or an invite by itself, and never stores a whole email.
- A request with no deadline is due by the end of the **next day** (changed from the next working day on 5 Dec). Every email card can take a different date or time before Add.
- **The user chooses** how often email tasks remind them (Settings → Read my email): a list at 8 am; lists at 8 am and 6 pm; the 8 am list plus a "Finished?" every 3 hours from the due day until done (the default); or never. No check-ins between 9 pm and 8 am.
- The morning list comes at **8 am**.

## Already built (reuse it)

| What | Where |
|---|---|
| Reads new Primary-inbox email every minute; finds meetings, calls and deadlines | `src/lib/mail.ts`, `src/lib/mail-parse.ts` |
| Ask-first (Add / Not now) and Automatic modes, with an alert on desktop and phone | `mail_finds`, `src/components/mail-finds.tsx`, `sendPush` |
| Reads only new mail (`mail_seen`); the first look goes 7 days back | `scanInbox` |
| Stores only the title, a short summary, a quote of up to 150 characters, the sender and a Gmail link | `mail_finds` |
| AI suggests a priority; the user's choice is remembered for every item with the same name | `src/lib/ai-priority.ts`, `severity_rules` |
| Done updates the list at once | `POST /api/priorities` |
| Check-ins that repeat until answered (only after Later, Doing or Stuck) | `sendCheckins` in `src/app/api/cron/route.ts` |
| Auto-planner that books time for to-dos | `src/lib/autoplan.ts` |
| 8 am digest, coach risks, week in review | cron, `src/lib/coach.ts` |
| People you email with, from headers only | `people` table |

## Plan

### Part 1: email requests become tasks, with reminders until done (built)
- The AI also finds requests: verify, review, give feedback, approve, other work. These are caught even with no date.
- Each request becomes one task with the sender, the deadline if there is one, and a link to the email. A task with no deadline gets a default "complete by" date that the user can change.
- These tasks show in Priorities. They get reminders until they are marked done.
- Tokens: almost none (the same AI call that reads the email).
- Built as: kind `request` in `mail-parse.ts` (no deadline: the next day; a no-deadline request only from email of the last 3 days); `todos.sender` and `todos.mail_link`; email to-dos in Priorities as `todo:<id>` (`priorities.ts`, overdue ones stay); `emailTaskReminders` in the cron route with `users.task_remind`. Reminder choice in Settings → Read my email: presets, or Custom (up to 4 list times, "Finished?" every 1–6 h, only between two hours), in `task-remind.ts` and `users.task_list_hours` / `task_nudge_hours` / `task_day_from` / `task_day_to`.

### Part 2: the Priorities list
- Shows the whole next 30 days, with no cap on the number of items.
- Sorted by date. Each item has a "complete by" date.
- Items due within 15 days are red.
- Done and Approve update the list at once.
- Tokens: the AI rates up to about 80 items instead of 40, so the rating call costs about 2 to 3 times more. Rating runs only when the list changes, or every 2 hours.
- Built as: `WINDOW_DAYS` 30 for deadlines, Google Tasks, email to-dos and items set to show; plain events (meetings, classes) only for `NEAR_DAYS` (5), so 30 days of a daily class don't fill the list. What now?, today's plan and the coach still look 5 days ahead. The panel sorts by date; "Complete by" is red within `RED_DAYS` (15); the card keeps its severity colour. Email requests never fold away as low. Level, Done, Later and Hide show at once (`priorityAction` in `calendar-app.tsx`), and the server's list replaces it. AI rates up to 80 items (`MAX_ITEMS`).

### Part 3: Do now and Do later
- Each task is sorted into one of the two by its deadline and priority, using rules, not the AI.
- Tokens: none.
- Built as: `doNow` in `src/lib/priority.ts`: Do now is overdue or due within 2 days (`NOW_DAYS`), or Critical/High and due within 7 days (`URGENT_DAYS`); the rest is Do later. The Priorities panel shows Do now, Do later, then Done, each by date. Changing a level moves the card at once.
- Since then: Do now holds only the 5 most urgent (`NOW_MAX`, `splitNow`); the sections fold. A deadline's prep (less prep already booked) or an email to-do's time is weighed against free waking time before it's due (`squeeze`: none to spare two levels up, under double one). Titles the rules' English words can't read are classified by the AI once per title, in any language (`src/lib/title-kinds.ts`, table `title_kinds`).

### Part 4: your own priority and order, and skipped tasks
- Drag tasks to set your own order. Almanac remembers it.
- Priorities you changed are passed to the AI so its next suggestions follow them.
- Tasks set aside with "Not now" go to a Skipped list, with an Add button.
- Tokens: a few lines more per rating.
- Built as: drag a card by its handle (or arrow keys on the handle) within Do now or Do later; the open cards' keys are saved in `users.priority_order` (`action: "order"` on `POST /api/priorities`) and `withOrder` in `src/lib/priority.ts` keeps that order, with new cards in their date place. "Back to date order" clears it. Up to 40 of your `severity_rules` go into `ratingPrompt`, and a change re-rates. The Email tab's folded "Skipped · N" lists Not now cards still to come (`GET /api/mail?skipped=1`); Bring back (`action: "restore"`) puts one back in the waiting list, so Add, Change and Invite work as before.

### Personal workspace ideas (all accepted)
1. **Important people.** Mark someone (HOD, Dean, an industry contact) as Important, and their requests rank higher. Almanac also learns whose requests you deal with quickly. Uses the `people` table. Tokens: none.
   - Built as: Settings → Planning → Important people (`src/components/important-people.tsx`, `/api/people`). A role (sample chips: HOD, Dean, Principal… or your own) goes in `people.role`. Their email to-dos and meetings with them go one level up (`src/lib/priorities.ts`), the AI is told and never rates them below that, their Email cards come first with a role chip. Scan my email (`src/lib/people-scan.ts`) reads only Gmail headers from the last 90 days and suggests up to 12 people; no AI. Not built yet: learning whose requests you deal with quickly.
2. **Sender groups, with a filter** (first idea: Students / Faculty / Industry). The AI tags each task in the call that reads the email. Tokens: almost none. *Built:* any user, any role: the email AI names the sender's group for this person ("Students", "Clients", "Team"), given their "About you" role and the groups it used before (so names stay the same) → `sender_group` (free text) on finds and to-dos; a Who filter in Priorities and Email, a chip on email cards.
3. **Grouping alike requests.** For example, "Verify 12 students' documents" becomes one task with a checklist. Tokens: a little, in the same email call. *Built:* the AI names a `batch`; an open email to-do with the same batch gets the new request as a step (`todos.checklist`, `joinStep` in `mail-parse.ts`), ticked on the card (`action: "step"`).
4. **Waiting for a reply.** Remind the user to follow up when someone hasn't answered their email in 3 days. Uses Gmail headers only. Tokens: none. *Built:* `src/lib/follow-up.ts`, every 6 h from the minute job: sent mail 3–14 days old that asks something of up to 3 people, with no reply in the thread → `mail_waiting`, one push, and a "Waiting for a reply" list on the Email tab (Follow up / No need).
5. **Time blocks for Do now tasks.** Use the existing auto-planner. Tokens: none.
6. **Morning list.** Add "Today's Do now: 4 tasks, 2 from the HOD" to the 8 am digest. Tokens: none. *Built:* `doNowText` in `priority.ts`, sent by `morningDigest`.
7. **Workload warning.** For example: "18 tasks this week need 9 h, only 6 h free." Uses the coach's risks. Tokens: none. *Built:* `workload` in `coach.ts` (next 5 days' to-dos and deadline prep vs free time): a box on the Today card with Not now, and an 8 am push.
8. **Monthly patterns.** Spot requests that repeat every month and suggest a Routine. Tokens: a little (once a day or week).
9. **Quiet while busy** (first idea: quiet during class). Hold reminders while a class, meeting or appointment is on the calendar, and send them when it ends. Tokens: none. *Built:* the minute job saves `users.busy_until` (end of the busy timed event on now); `sendPush` puts check-ins, summaries and reviews in `held_pushes` until then, `sendHeld` sends them after. Event reminders and alarms still ring. On/off: Settings → Alerts → Reminders and alarms → Quiet while I'm busy (`users.quiet_in_events`, on by default).
10. **Reply drafts.** Approve makes a Gmail draft; the user sends it. This needs one more Google permission (`gmail.compose`). Tokens: medium (one AI call per draft). Do this last.
11. **Waiting for your reply.** The other side of #4: emails to you, in your inbox (not promotions or lists), sent to you directly, that ask something and you haven't answered in a day. *Built:* `follow-up.ts` keeps them in `mail_waiting` with `owed = true` (no push); the Email tab lists them first (Reply / No need).
12. **Home tiles you pick.** Numbers at the top of Home: events, time booked, free time left, found in email, to-dos due, waiting for your reply, waiting for a reply, done this week (vs last), on time in the last 30 days, the next deadline, meetings in the next 7 days, asks from important people, and a streak of days with something done. *Built:* `src/lib/tiles.ts` lists them, `todayCounts` in `src/lib/today.ts` counts only the ones shown (`/api/today?tiles=`); Settings → General → Home screen picks them (`users.home_tiles`, null = the first 8).

### Later
- Google Drive and Sheets, for items the user is asked to act on.

## Still open
- The companies request: what to add, and how.
