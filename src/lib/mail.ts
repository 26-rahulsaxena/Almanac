// "Read my email": every minute, new mail in the inbox (not Promotions or Social) is read by the AI for meetings, calls, deadlines
// and requests (work asked of you). In Ask-first mode these wait in "Found in your email" for Add / Not now; in
// Automatic mode they go straight onto the calendar (meetings and calls as events, the rest as to-dos). Never
// invites anyone by itself.
// The email text is only passed to the AI; nothing of it is kept except a short quote of what was found.

import { MAIL_READ } from "@/auth";
import { askJson, hasAi } from "./ai";
import { listCalendars, type Cal } from "./calendar";
import { sql } from "./db";
import { GoogleError, googleAs, type GoogleAccount } from "./google";
import { forReader, gmailLink, header, linksOf, parseFinds, prompt, readerLine, sameRole, senderEmail, senderName, invite, SYSTEM, type Past, textOf, whenOf, type Find, type Kind, type Mail, type Part, type Who, batchTitle, joinStep, senders, type CheckItem } from "./mail-parse";
export { batchTitle, type CheckItem };
import { profileLine } from "./profile";
import { midnightIn } from "./reminders";
import { bookBlock, upcoming, type User } from "./planner";
import { sendPush } from "./push";
import { freeSlots } from "./time";
import { InvalidInput } from "./validate";

const GMAIL = "https://gmail.googleapis.com/gmail/v1/users/me";
const FIRST_LOOK_DAYS = 7; // when switched on, how far back it reads
const BATCH = 8; // emails per AI question
const LOOK_BACK_MS = 3_600_000;
const OLDER_MAX = 30; // "Read older emails": the latest 30 emails of each inbox
const OLDER_PAGE = BATCH; // emails per call: one AI question, which the free AI's per-minute limit can take

type MailUser = User & { email: string; plan_mode: "ask" | "auto"; since: Date | null };
// An inbox to read. since: when it was last read (null: never, so look back a week).
type Inbox = GoogleAccount & { email: string; since: Date | null };
// thread_id: the email's conversation (finds from before it was kept use the email itself, the same for a first message).
// account_email: the inbox it came from (null: from before more than one could be read, so the main one).
// pick_time: a meeting or call the email gave no time for; start_at is only Almanac's suggestion, you pick.
// no_due: a request that gave no deadline (start_at is the end of the next day).
// role: the sender is someone you marked important (Settings → Planning), only on the Email tab's lists.
// sender_group: the sender's group as the AI named it for this person ("Students", "Clients"). batch: routine work's shared name (mail-parse.ts).
// meant_for: the role or group the email gave it to, when it's not known to be you: the card asks "Is that you?".
export type MailFind = { id: string; message_id: string; thread_id: string; kind: Kind; title: string; start_at: Date; end_at: Date | null; summary: string; quote: string; sender: string; account_email: string | null; pick_time: boolean; sender_email: string | null; no_due: boolean; subject: string; links: string[]; role?: string | null; sender_group: Who | null; batch: string | null; meant_for: string | null };
export const FIELDS = "id, message_id, coalesce(thread_id, message_id) as thread_id, kind, title, start_at, end_at, summary, quote, sender, account_email, pick_time, sender_email, no_due, subject, links, sender_group, batch, meant_for";
const NO_DUE_DAYS = 3; // a request with no deadline counts only from an email this recent, not a month-old "please check"

// Users whose mail is due a read (switched on, Gmail allowed in at least one of their Google accounts, not already
// read this minute), each claimed so two minute-jobs never read the same mail twice. since: when it was last checked.
export async function scanAll(now = new Date()) {
  if (!hasAi()) return 0;
  const due = await sql<MailUser[]>`
    with due as (
      select u.id, u.mail_checked_at as since from users u
      -- every minute-job (50 s, as runs land a hair under a minute apart); the AI only runs when there's new mail
      where u.mail_on and (u.mail_checked_at is null or u.mail_checked_at < now() - interval '50 seconds')
        and exists (select 1 from google_accounts t where t.user_id = u.id and t.broken_at is null and t.scope like ${MAIL_READ})
      for update skip locked
    )
    update users u set mail_checked_at = now() from due where u.id = due.id
    returning u.id, u.timezone, u.hidden_calendars, u.email, u.plan_mode, due.since`;
  let found = 0;
  for (const u of due) {
    try {
      found += await scanUser(u, now);
    } catch (err) {
      console.error(`Reading mail for user ${u.id} failed:`, err);
    }
  }
  await sql`delete from mail_finds where created_at < now() - interval '30 days'`;
  await sql`delete from mail_seen where seen_at < now() - interval '2 days'`;
  return found;
}

// Every connected inbox that allows Gmail, one after another (one failing doesn't stop the rest), then one
// notification for all that was found.
async function scanUser(u: MailUser, now: Date) {
  const inboxes = await sql<Inbox[]>`
    select id, is_main as main, email, coalesce(mail_checked_at, case when is_main then ${u.since}::timestamptz end) as since
    from google_accounts
    where user_id = ${u.id} and broken_at is null and scope like ${MAIL_READ}
    order by is_main desc, created_at`;
  const saved: MailFind[] = [];
  for (const inbox of inboxes) {
    try {
      saved.push(...(await scanInbox(u, inbox, now)).saved);
      await sql`update google_accounts set mail_checked_at = ${now} where id = ${inbox.id}`;
    } catch (err) {
      // Google says this login can't read Gmail (unticked on its screen): stop trying it, and Settings → Read my
      // email offers Allow for it.
      if (err instanceof GoogleError && err.status === 403 && err.body.includes("ACCESS_TOKEN_SCOPE_INSUFFICIENT")) {
        await sql`update google_accounts set scope = trim(regexp_replace(scope, '\\S*/auth/gmail\\.\\S*', '', 'g')) where id = ${inbox.id}`;
        continue;
      }
      // Nothing was marked read, so the next check tries the same mail again (the very first look, over the last
      // week, starts over).
      console.error(`Reading mail in account ${inbox.id} failed:`, err);
    }
  }
  if (!saved.length) return 0;

  // Automatic adds what has a time; one you pick a time for, or may not be yours, waits either way.
  const waiting = saved.filter((s) => u.plan_mode !== "auto" || s.pick_time || s.meant_for);
  const added = saved.length - waiting.length;
  const line = saved.map((s) => `${s.title} · ${s.pick_time ? "pick a time" : whenText(s, u.timezone)}`).join(" · ");
  await sendPush(
    u.id,
    !waiting.length
      ? { kind: "digest", title: `Added from your email (${added})`, body: line }
      : { kind: "digest", title: `Found in your email: ${waiting.length} to add${added ? ` (${added} added)` : ""}. Add ${waiting.length === 1 ? "it" : "them"}?`, body: line },
  );
  return saved.length;
}

// older: "Read older emails" — one page of up to `max` of the latest emails, whenever sent (page: Gmail's token for
// the next one), instead of what's new since the last check. next: the token for the page after, if there is one;
// listed: how many emails the page had.
async function scanInbox(u: MailUser, inbox: Inbox, now: Date, older?: { page?: string; max: number }): Promise<{ saved: MailFind[]; next?: string; listed: number }> {
  // Gmail's search lists a new email only after a delay, so each check looks back an hour, skipping what's been read.
  const since = inbox.since ? new Date(+inbox.since - LOOK_BACK_MS) : new Date(+now - FIRST_LOOK_DAYS * 86_400_000);
  // Everything but Promotions and Social: system mail in Updates or Forums may ask for work (a leave to approve). You
  // stop a sender yourself (people.mail_muted), and their mail is left alone.
  const q = `in:inbox -category:promotions -category:social -from:me${older ? "" : ` after:${Math.floor(+since / 1000)}`}`;
  const paging = older ? `maxResults=${Math.min(OLDER_PAGE, older.max)}${older.page ? `&pageToken=${encodeURIComponent(older.page)}` : ""}` : "maxResults=30";
  const list = await googleAs<{ messages?: { id: string }[]; nextPageToken?: string }>(inbox, `${GMAIL}/messages?${paging}&q=${encodeURIComponent(q)}`);
  const ids = (list?.messages ?? []).map((m) => m.id);
  const done = (saved: MailFind[]) => ({ saved, next: older ? list?.nextPageToken : undefined, listed: ids.length });
  if (!ids.length) return done([]);
  // shortcut: read emails are remembered by Gmail id alone, not per inbox; ids are 64-bit and in practice never repeat
  // across inboxes, so a clash would only skip one email. Key mail_seen by account too if that ever matters.
  const seen = new Set((await sql<{ message_id: string }[]>`select message_id from mail_seen where user_id = ${u.id} and message_id = any(${ids})`).map((s) => s.message_id));
  const fresh = ids.filter((id) => !seen.has(id));
  if (!fresh.length) return done([]);

  const muted = new Set((await sql<{ email: string }[]>`select email from people where user_id = ${u.id} and mail_muted`).map((p) => p.email));
  const mails: Mail[] = [];
  for (const id of fresh) {
    const m = await googleAs<{ id: string; threadId: string; internalDate: string; payload: Part }>(inbox, `${GMAIL}/messages/${id}?format=full`);
    if (invite(m.payload) || muted.has(senderEmail(header(m.payload, "From")) ?? "")) continue;
    const text = textOf(m.payload);
    if (text) mails.push({ id: m.id, thread: m.threadId, from: header(m.payload, "From"), subject: header(m.payload, "Subject").slice(0, 200), sent: new Date(+m.internalDate), text, links: linksOf(m.payload) });
  }

  // Who the reader is (their name and address names: mail to many may name them either way), their role, and the
  // groups their mail was sorted into before, so groups fit them and stay the same names.
  const [me] = mails.length
    ? await sql<{ name: string | null; handles: string[]; profile: unknown; known_as: string[]; not_me: string[]; groups: string[] }[]>`
        select name, array(select split_part(email, '@', 1) from google_accounts where user_id = ${u.id}) as handles, profile, known_as, not_me, array(
          select g from (select sender_group as g, created_at from todos where user_id = ${u.id} and sender_group is not null
                         union all select sender_group, created_at from mail_finds where user_id = ${u.id} and sender_group is not null) x
          group by g order by max(created_at) desc limit 12) as groups
        from users where id = ${u.id}`
    : [];
  // Groups the reader set themself: theirs, not the AI's, for those senders, and examples for the rest.
  // shortcut: all corrections go in every prompt; cap or pick the nearest ones if someone makes hundreds.
  const fixes = mails.length ? await sql<{ email: string; group: string }[]>`select email, own_group as group from people where user_id = ${u.id} and own_group is not null` : [];
  const fixed = new Map(fixes.map((x) => [x.email, x.group || null]));
  const groupFor = (from: string, who: string | null) => {
    const e = senderEmail(from);
    return e && fixed.has(e) ? (fixed.get(e) ?? null) : who;
  };
  // Cards you answered lately: what you kept and turned down teaches the AI what work you want. In Automatic mode
  // finds are added without you, so only what you turned down counts.
  const past = mails.length
    ? (
        await sql<{ title: string; sender: string; status: string }[]>`
          select title, sender, status from mail_finds
          where user_id = ${u.id} and (status = 'dismissed' or (status = 'added' and ${u.plan_mode} = 'ask'))
          order by created_at desc limit 20`
      ).map((p): Past => ({ title: p.title, sender: p.sender, kept: p.status === "added" }))
    : [];
  const knownAs = me?.known_as ?? [];
  const notMe = me?.not_me ?? [];
  const about = readerLine(me?.name, me?.handles ?? [], profileLine(me?.profile), knownAs, notMe);
  const finds: { f: Find; m: Mail }[] = [];
  for (let i = 0; i < mails.length; i += BATCH) {
    const batch = mails.slice(i, i + BATCH);
    const raw = await askJson(SYSTEM, prompt(batch, now, u.timezone, about, me?.groups ?? [], fixes, past), 60_000);
    for (const f of parseFinds(raw, batch.length, now, u.timezone)) {
      const meantFor = forReader(f.meantFor, knownAs, notMe);
      if (meantFor !== false) finds.push({ f: { ...f, meantFor }, m: batch[f.mail] });
    }
  }
  // Read: only now that the AI has answered for all of them (if it failed, they're tried again next minute).
  await sql`insert into mail_seen ${sql(fresh.map((message_id) => ({ user_id: u.id, message_id })))} on conflict do nothing`;
  if (!finds.length) return done([]);

  // What's on the calendar over the days the finds are on, to put a meeting "sometime tomorrow" in free time.
  const { calendars, events } = await upcoming(u, midnightIn(finds.map((x) => x.f.day).sort()[0], u.timezone), 61, true);
  const busy = events.filter((e) => e.busy && !e.allDay).map(({ start, end }) => ({ start, end, allDay: false, busy: true }));
  const free = (from: Date, to: Date, minutes: number) => freeSlots(busy, from, to, minutes)[0]?.start ?? null;

  const saved: MailFind[] = [];
  // One card per conversation: oldest first, so a later reply or forward (often the same ask again) takes the place
  // of the card still waiting from earlier in it. Older mail read later never replaces a newer card.
  finds.sort((a, b) => +a.m.sent - +b.m.sent);
  for (const { f, m } of finds) {
    if (f.noDue && +now - +m.sent > NO_DUE_DAYS * 86_400_000) continue;
    const thread = m.thread ?? m.id;
    const [before] = await sql<{ waiting: boolean; same: boolean }[]>`
      select bool_or(status = 'waiting') as waiting, bool_or(status = 'added' and lower(title) = lower(${f.title})) as same
      from mail_finds where user_id = ${u.id} and coalesce(thread_id, message_id) = ${thread} and message_id <> ${m.id}`;
    if (before?.same || (older && before?.waiting)) continue; // already a to-do, or a newer card is waiting
    const when = whenOf(f, now, u.timezone, free);
    if (!when) continue;
    const [row] = await sql<MailFind[]>`
      insert into mail_finds (user_id, message_id, thread_id, kind, title, start_at, end_at, summary, quote, sender, account_email, pick_time, sender_email, no_due, subject, links, sender_group, batch, meant_for)
      values (${u.id}, ${m.id}, ${m.thread ?? null}, ${f.kind}, ${f.title}, ${when.start}, ${when.end}, ${f.summary}, ${f.quote}, ${senderName(m.from).slice(0, 120)}, ${inbox.main ? null : inbox.email}, ${!!when.end && !f.time}, ${senderEmail(m.from)}, ${f.noDue}, ${m.subject}, ${m.links ?? []}, ${groupFor(m.from, f.who)}, ${f.batch}, ${f.meantFor})
      on conflict do nothing
      returning ${sql.unsafe(FIELDS)}`;
    if (!row) continue;
    // Deleted, not dismissed: it was replaced, not turned down (dismissed ones teach the AI what they don't want).
    if (before?.waiting) {
      const gone = await sql<{ id: string }[]>`delete from mail_finds where user_id = ${u.id} and coalesce(thread_id, message_id) = ${thread} and message_id <> ${m.id} and status = 'waiting' returning id`;
      const ids = new Set(gone.map((g) => g.id));
      for (let i = saved.length - 1; i >= 0; i--) if (ids.has(saved[i].id)) saved.splice(i, 1);
    }
    if (when.end) busy.push({ start: when.start.toISOString(), end: when.end.toISOString(), allDay: false, busy: true }); // the next find won't take this time
    if (u.plan_mode === "auto" && !row.pick_time && !row.meant_for) await addFind(u, row, calendars);
    saved.push(row);
  }
  return done(saved);
}

// "Read older emails" (Settings → Planning), for someone new: the latest OLDER_MAX emails of each inbox that allows
// Gmail, one page per call. at: where the last call stopped (that inbox, its next page, and how many of it are read);
// none: start at the first, and first fill in the links of emails found before links were kept. next: where to go
// on, or null when every inbox is done. Only what's still to come is kept, as with new mail.
export async function readOlder(u: User, at?: { account: string; page?: string; read?: number }, now = new Date()) {
  const [user] = await sql<{ email: string; plan_mode: "ask" | "auto" }[]>`select email, plan_mode from users where id = ${u.id}`;
  const inboxes = await sql<Inbox[]>`
    select id, is_main as main, email, null::timestamptz as since from google_accounts
    where user_id = ${u.id} and broken_at is null and scope like ${MAIL_READ}
    order by is_main desc, created_at`;
  const i = at ? inboxes.findIndex((x) => x.id === at.account) : 0;
  const inbox = inboxes[i];
  if (!inbox) return null; // none allows Gmail (or that one stopped allowing it)
  if (!at) await fillLinks(u, inboxes);
  const read = at?.read ?? 0;
  const { saved, next, listed } = await scanInbox({ ...u, ...user, since: null }, inbox, now, { page: at?.page, max: OLDER_MAX - read });
  const after = next && read + listed < OLDER_MAX ? { account: inbox.id, page: next, read: read + listed } : inboxes[i + 1] ? { account: inboxes[i + 1].id } : null;
  return { found: saved.length, next: after };
}

// Subject and links for finds still to come that were found before those were kept: read from Gmail again (no AI).
async function fillLinks(u: User, inboxes: Inbox[]) {
  const old = await sql<{ id: string; message_id: string; account_email: string | null; subject: string }[]>`
    select id, message_id, account_email, subject from mail_finds
    where user_id = ${u.id} and links = '{}' and status <> 'added' and start_at > now() limit 20`;
  for (const f of old) {
    const inbox = inboxes.find((x) => (f.account_email ? x.email === f.account_email : x.main));
    if (!inbox) continue;
    const m = await googleAs<{ payload: Part }>(inbox, `${GMAIL}/messages/${f.message_id}?format=full`).catch(() => null);
    if (!m) continue;
    const links = linksOf(m.payload);
    if (links.length || !f.subject) await sql`update mail_finds set links = ${links}, subject = ${f.subject || header(m.payload, "Subject").slice(0, 200)} where id = ${f.id}`;
  }
}

// "Fri 4:00 pm" or "due Fri 13 Nov, 11:59 pm"
export function whenText(s: Pick<MailFind, "start_at" | "end_at">, timeZone: string) {
  const at = new Date(s.start_at).toLocaleString("en-IN", { timeZone, weekday: "short", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });
  return s.end_at ? at : `due ${at}`;
}

// Puts a find on the calendar: a meeting or call as an event, a deadline or request as a to-do due then, with who
// sent it and a link to the email. Marked added either way.
// invite (you pressed Add with Invite ticked): the sender becomes a guest and Google emails them the invite, sent from
// the inbox they wrote to (its own calendar), with no notes of yours in it. Otherwise no guests, and your notes and
// the email's link go in the description; it goes where new events go.
export async function addFind(u: User & { email: string }, f: MailFind, calendars?: Cal[], invite = false) {
  if (f.end_at) {
    const cals = calendars ?? (await listCalendars(u.id));
    const inbox = f.account_email ?? u.email;
    const guest = invite ? await senderOf(u, f) : null;
    if (invite && !guest) throw new InvalidInput("Couldn't find the sender's address. Untick Invite to add it without one.");
    const asked = guest && guest !== inbox.toLowerCase() ? guest : null; // you emailed this inbox yourself: no invite to send
    const own = asked && cals.find((c) => c.account === inbox && c.primary && c.canEdit);
    await bookBlock(u, own ? [own] : cals, {
      title: f.title,
      start: new Date(f.start_at),
      end: new Date(f.end_at),
      description: asked ? undefined : `${f.summary || `“${f.quote}”`} (email from ${f.sender})\n${gmailLink(inbox, f.thread_id)}`,
      guests: asked ? [asked] : undefined,
    });
  } else {
    const link = gmailLink(f.account_email ?? u.email, f.thread_id);
    const minutes = f.kind === "request" ? 30 : 60;
    // Routine work someone else already asked for, still open: one more step on that to-do, not a to-do of its own.
    const [same] = f.batch
      ? await sql<{ id: string; title: string; sender: string | null; mail_link: string | null; checklist: CheckItem[] }[]>`
          select id, title, sender, mail_link, checklist from todos
          where user_id = ${u.id} and not done and mail_link is not null and lower(batch) = lower(${f.batch}) order by created_at limit 1`
      : [];
    if (same) {
      const items = joinStep(same, { text: f.title, from: f.sender, link, done: false });
      await sql`
        update todos set title = ${batchTitle(f.batch!, items)}, checklist = ${sql.json(items)}, sender = ${senders(items)},
          due_at = least(due_at, ${f.start_at}), minutes = least(720, minutes + ${minutes})
        where id = ${same.id}`;
    } else {
      await sql`
        insert into todos (user_id, title, due_at, minutes, sender, sender_email, mail_link, sender_group, batch)
        values (${u.id}, ${f.title}, ${f.start_at}, ${minutes}, ${f.sender}, ${f.sender_email?.toLowerCase() ?? null}, ${link}, ${f.sender_group}, ${f.batch})`;
    }
  }
  await sql`update mail_finds set status = 'added' where id = ${f.id}`;
}

// Ticks one step of a to-do alike requests joined (or back on); its title counts the steps still open.
export async function tickStep(userId: string, todoId: string, step: number, done: boolean) {
  const [t] = await sql<{ title: string; batch: string | null; checklist: CheckItem[] }[]>`select title, batch, checklist from todos where id = ${todoId} and user_id = ${userId}`;
  if (!t?.checklist[step]) throw new InvalidInput("That step is no longer there.");
  const items = t.checklist.map((x, i) => (i === step ? { ...x, done } : x));
  await sql`update todos set checklist = ${sql.json(items)}, title = ${t.batch ? batchTitle(t.batch, items) : t.title} where id = ${todoId}`;
}

// The sender's address: kept with the find, or (found before addresses were kept) read again from the email's From.
async function senderOf(u: User, f: MailFind) {
  if (f.sender_email) return f.sender_email;
  const [inbox] = await sql<GoogleAccount[]>`
    select id, is_main as main from google_accounts
    where user_id = ${u.id} and (email = ${f.account_email} or (${f.account_email}::text is null and is_main))`;
  if (!inbox) return null;
  const m = await googleAs<{ payload: Part }>(inbox, `${GMAIL}/messages/${f.message_id}?format=metadata&metadataHeaders=From`).catch(() => null);
  return m ? senderEmail(header(m.payload, "From")) : null;
}

// status "dismissed": the Skipped list (Not now; kept 30 days, still to come). Important senders first.
export const waitingFinds = (userId: string, status: "waiting" | "dismissed" = "waiting") =>
  sql<MailFind[]>`
    select ${sql.unsafe(FIELDS)}, p.role,
      coalesce(account_email, (select email from users where id = mail_finds.user_id)) as inbox
    from mail_finds
      left join people p on p.user_id = mail_finds.user_id and p.email = lower(mail_finds.sender_email) and p.role is not null
    where mail_finds.user_id = ${userId} and status = ${status} and start_at > now()
      -- found in an account switched on in the ☰ menu (none chosen: all); null account_email is the main one
      and exists (
        select 1 from users u where u.id = mail_finds.user_id and (cardinality(u.active_accounts) = 0 or exists (
          select 1 from google_accounts g where g.id = any(u.active_accounts)
            and (g.email = mail_finds.account_email or (mail_finds.account_email is null and g.is_main)))))
    order by p.role is null, start_at`;

// "Stop showing mail from this sender": their mail isn't read any more, and what's waiting from them goes to Skipped.
export async function muteSender(userId: string, findId: string) {
  const [f] = await sql<{ sender: string; email: string | null }[]>`
    select sender, lower(sender_email) as email from mail_finds where id = ${findId} and user_id = ${userId}`;
  if (!f?.email) return false;
  await sql`
    insert into people (user_id, email, name, mail_muted) values (${userId}, ${f.email}, ${f.sender.slice(0, 120)}, true)
    on conflict (user_id, email) do update set mail_muted = true`;
  await sql`update mail_finds set status = 'dismissed' where user_id = ${userId} and lower(sender_email) = ${f.email} and status = 'waiting'`;
  return true;
}
export const mutedSenders = (userId: string) => sql<{ email: string; name: string }[]>`select email, name from people where user_id = ${userId} and mail_muted order by lower(name), email`;
export const unmuteSender = (userId: string, email: string) => sql`update people set mail_muted = false where user_id = ${userId} and email = ${email.toLowerCase()}`;

// You set the group of an email's sender yourself (null: no group): kept for that sender (people.own_group), so
// their mail gets it instead of the AI's guess, and put on what's already found from them. False: no sender address.
export async function setSenderGroup(userId: string, findId: string, group: string | null) {
  const [f] = await sql<{ sender: string; email: string | null }[]>`
    select sender, lower(sender_email) as email from mail_finds where id = ${findId} and user_id = ${userId}`;
  if (!f?.email) return false;
  await sql`
    insert into people (user_id, email, name, own_group) values (${userId}, ${f.email}, ${f.sender.slice(0, 120)}, ${group ?? ""})
    on conflict (user_id, email) do update set own_group = excluded.own_group`;
  await sql`update mail_finds set sender_group = ${group} where user_id = ${userId} and lower(sender_email) = ${f.email}`;
  await sql`update todos set sender_group = ${group} where user_id = ${userId} and lower(sender_email) = ${f.email}`;
  return true;
}

// "Is this for you?" on a card the email gave to a role or group ("Coordinators"): its answer, kept for all mail.
export async function answerFor(userId: string, findId: string, mine: boolean) {
  const [f] = await sql<{ meant_for: string | null }[]>`select meant_for from mail_finds where id = ${findId} and user_id = ${userId}`;
  if (f?.meant_for) await setReaderName(userId, f.meant_for, mine);
}

const MAX_NAMES = 20;
// A role, group or code the reader is (mine), isn't (false), or forget it (null): kept in users.known_as / not_me, which
// the AI reads with each email. Cards waiting on that question stop asking (yes) or go to Skipped (no).
export async function setReaderName(userId: string, name: string, mine: boolean | null) {
  const n = name.trim().replace(/\s+/g, " ").slice(0, 60);
  if (!n) throw new InvalidInput("Say which role, group or code.");
  const [u] = await sql<{ known_as: string[]; not_me: string[] }[]>`select known_as, not_me from users where id = ${userId}`;
  if (!u) return;
  const keep = (list: string[], add: boolean) => [...list.filter((x) => !sameRole(x, n)), ...(add ? [n] : [])].slice(-MAX_NAMES);
  await sql`update users set known_as = ${keep(u.known_as, mine === true)}, not_me = ${keep(u.not_me, mine === false)} where id = ${userId}`;
  if (mine === null) return;
  const asking = await sql<{ id: string; meant_for: string }[]>`
    select id, meant_for from mail_finds where user_id = ${userId} and status = 'waiting' and meant_for is not null`;
  const ids = asking.filter((x) => sameRole(x.meant_for, n)).map((x) => x.id);
  if (!ids.length) return;
  if (mine) await sql`update mail_finds set meant_for = null where id = any(${ids})`;
  else await sql`update mail_finds set status = 'dismissed' where id = any(${ids})`;
}
