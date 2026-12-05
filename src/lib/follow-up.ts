// "Waiting for a reply": emails you sent that ask something and have had no answer for WAIT_DAYS, from Gmail's
// headers and its short preview only (no AI, nothing of the email kept but its subject). Checked every few hours.

import { MAIL_READ } from "@/auth";
import { sql } from "./db";
import { googleAs, type GoogleAccount } from "./google";
import { answered, asksSomething, recipients, senderEmail, senderName } from "./mail-parse";
import { sendPush } from "./push";

const GMAIL = "https://gmail.googleapis.com/gmail/v1/users/me";
export const WAIT_DAYS = 3;
const LOOK_DAYS = 14; // sent emails older than this aren't followed up
const EVERY_HOURS = 6;

type Header = { name: string; value: string };
type Msg = { id: string; threadId: string; internalDate: string; snippet?: string; payload?: { headers?: Header[] } };
const head = (m: Msg, name: string) => m.payload?.headers?.find((h) => h.name.toLowerCase() === name.toLowerCase())?.value ?? "";

// Users due a look (reading mail switched on and Gmail allowed), claimed so two minute-jobs don't overlap.
export async function followUps() {
  const due = await sql<{ id: string }[]>`
    update users u set sent_checked_at = now()
    where u.mail_on and (u.sent_checked_at is null or u.sent_checked_at < now() - make_interval(hours => ${EVERY_HOURS}))
      and exists (select 1 from google_accounts t where t.user_id = u.id and t.broken_at is null and t.scope like ${MAIL_READ})
    returning u.id`;
  let told = 0;
  for (const u of due) {
    try {
      told += await followUser(u.id);
    } catch (err) {
      console.error(`Follow-ups for user ${u.id} failed:`, err);
    }
  }
  await sql`delete from mail_waiting where sent_at < now() - make_interval(days => ${LOOK_DAYS * 2})`;
  return told;
}

async function followUser(userId: string) {
  const inboxes = await sql<(GoogleAccount & { email: string })[]>`
    select id, is_main as main, email from google_accounts
    where user_id = ${userId} and broken_at is null and scope like ${MAIL_READ}`;
  for (const inbox of inboxes) {
    const list = await googleAs<{ messages?: { id: string }[] }>(
      inbox,
      `${GMAIL}/messages?maxResults=25&q=${encodeURIComponent(`in:sent newer_than:${LOOK_DAYS}d older_than:${WAIT_DAYS}d`)}`,
    );
    const ids = (list?.messages ?? []).map((m) => m.id);
    const known = new Set((await sql<{ message_id: string }[]>`select message_id from mail_waiting where user_id = ${userId} and message_id = any(${ids})`).map((r) => r.message_id));
    // New sent emails: kept as waiting if they ask something of one or a few people, else as answered (never asked again).
    const added = ids.filter((i) => !known.has(i));
    for (const id of added) {
      const m = await googleAs<Msg>(inbox, `${GMAIL}/messages/${id}?format=metadata&metadataHeaders=To&metadataHeaders=Cc&metadataHeaders=Subject`);
      const to = recipients(head(m, "To"), head(m, "Cc"));
      const first = to[0] ?? "";
      const toEmail = senderEmail(first);
      const asks = !!toEmail && toEmail !== inbox.email.toLowerCase() && to.length <= 3 && asksSomething(head(m, "Subject"), m.snippet ?? "");
      const status = asks && !(await replied(inbox, m.threadId, +m.internalDate)) ? "waiting" : "answered";
      await sql`
        insert into mail_waiting (user_id, message_id, thread_id, account_email, to_name, to_email, subject, sent_at, status)
        values (${userId}, ${m.id}, ${m.threadId}, ${inbox.email}, ${senderName(first).slice(0, 120)}, ${toEmail ?? ""}, ${head(m, "Subject").slice(0, 200)}, ${new Date(+m.internalDate)}, ${status})
        on conflict do nothing`;
    }
    // Still waiting from an earlier look: has a reply come since?
    const open = await sql<{ id: string; thread_id: string; sent_at: Date }[]>`
      select id, thread_id, sent_at from mail_waiting where user_id = ${userId} and account_email = ${inbox.email} and status = 'waiting' and message_id <> all(${added})`;
    for (const w of open) if (await replied(inbox, w.thread_id, +w.sent_at)) await sql`update mail_waiting set status = 'answered' where id = ${w.id}`;
  }
  // One notification for the ones not told about yet.
  const fresh = await sql<{ to_name: string; subject: string }[]>`
    update mail_waiting set notified_at = now()
    where user_id = ${userId} and status = 'waiting' and notified_at is null
    returning to_name, subject`;
  if (!fresh.length) return 0;
  await sendPush(userId, {
    kind: "digest",
    title: fresh.length === 1 ? `No reply from ${fresh[0].to_name} in ${WAIT_DAYS} days` : `${fresh.length} emails have had no reply in ${WAIT_DAYS} days`,
    body: fresh.slice(0, 5).map((w) => `${w.to_name}: ${w.subject || "(no subject)"}`).join(" · ") + ". Follow up from Almanac's Email tab.",
  });
  return 1;
}

async function replied(inbox: GoogleAccount & { email: string }, threadId: string, sentAt: number) {
  const t = await googleAs<{ messages?: Msg[] }>(inbox, `${GMAIL}/threads/${threadId}?format=metadata&metadataHeaders=From`);
  return answered((t?.messages ?? []).map((m) => ({ from: head(m, "From"), at: +m.internalDate })), sentAt, inbox.email);
}

// The Email tab's list: still waiting, oldest first.
export const waitingReplies = (userId: string) =>
  sql<{ id: string; thread_id: string; account_email: string; to_name: string; to_email: string; subject: string; sent_at: Date; days: number }[]>`
    select id, thread_id, account_email, to_name, to_email, subject, sent_at,
      greatest(1, floor(extract(epoch from now() - sent_at) / 86400))::int as days
    from mail_waiting
    where user_id = ${userId} and status = 'waiting' order by sent_at`;
