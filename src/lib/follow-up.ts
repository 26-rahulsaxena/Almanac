// "Waiting for a reply": emails you sent that ask something and have had no answer for WAIT_DAYS; and "waiting for
// your reply": emails to you that ask something and you haven't answered for OWE_DAYS. From Gmail's headers and its
// short preview only (no AI; kept: its subject and that preview). Checked every few hours.

import { MAIL_READ } from "@/auth";
import { sql } from "./db";
import { googleAs, type GoogleAccount } from "./google";
import { answered, asksEveryone, asksSomething, mentions, recipients, senderEmail, senderName, skip, textOf, toGroup, youReplied, type Part } from "./mail-parse";
import { sendPush } from "./push";

const GMAIL = "https://gmail.googleapis.com/gmail/v1/users/me";
export const WAIT_DAYS = 3;
const OWE_DAYS = 1;
const LOOK_DAYS = 14; // sent emails older than this aren't followed up
const EVERY_HOURS = 6;

type Header = { name: string; value: string };
type Msg = { id: string; threadId: string; internalDate: string; snippet?: string; payload?: Part & { headers?: Header[] } };
const INBOX = "in:inbox -category:promotions -category:social -category:updates -category:forums -from:me";
// Gmail's preview comes HTML-escaped ("don&#39;t").
const preview = (m: Msg) =>
  (m.snippet ?? "").replace(/&#(\d+);/g, (_, n) => String.fromCharCode(+n)).replace(/&quot;/g, '"').replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&").slice(0, 300);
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
  const [me] = await sql<{ name: string | null }[]>`select name from users where id = ${userId}`;
  const myName = (me?.name ?? "").trim().split(/\s+/)[0];
  for (const inbox of inboxes) {
    // A "Dear all" email that never names you and asks no one to reply (no name known: kept, to be safe).
    const notForMe = async (id: string) => {
      if (!myName) return false;
      const text = textOf((await googleAs<Msg>(inbox, `${GMAIL}/messages/${id}?format=full`))?.payload ?? {});
      return !mentions(text, myName) && !asksEveryone(text);
    };
    const search = (q: string) => googleAs<{ messages?: { id: string }[] }>(inbox, `${GMAIL}/messages?maxResults=25&q=${encodeURIComponent(q)}`);
    const sent = await search(`in:sent newer_than:${LOOK_DAYS}d older_than:${WAIT_DAYS}d`);
    const got = await search(`${INBOX} newer_than:${LOOK_DAYS}d older_than:${OWE_DAYS}d`);
    const sentIds = (sent?.messages ?? []).map((m) => m.id);
    const ids = [...sentIds, ...(got?.messages ?? []).map((m) => m.id)];
    const known = new Set((await sql<{ message_id: string }[]>`select message_id from mail_waiting where user_id = ${userId} and message_id = any(${ids})`).map((r) => r.message_id));
    // New sent emails: kept as waiting if they ask something of one or a few people, else as answered (never asked again).
    const added = ids.filter((i) => !known.has(i));
    for (const id of added.filter((i) => sentIds.includes(i))) {
      const m = await googleAs<Msg>(inbox, `${GMAIL}/messages/${id}?format=metadata&metadataHeaders=To&metadataHeaders=Cc&metadataHeaders=Subject`);
      const to = recipients(head(m, "To"), head(m, "Cc"));
      const first = to[0] ?? "";
      const toEmail = senderEmail(first);
      const asks = !!toEmail && toEmail !== inbox.email.toLowerCase() && to.length <= 3 && asksSomething(head(m, "Subject"), m.snippet ?? "");
      const status = asks && !(await replied(inbox, m.threadId, +m.internalDate)) ? "waiting" : "answered";
      await sql`
        insert into mail_waiting (user_id, message_id, thread_id, account_email, to_name, to_email, subject, sent_at, status, snippet)
        values (${userId}, ${m.id}, ${m.threadId}, ${inbox.email}, ${senderName(first).slice(0, 120)}, ${toEmail ?? ""}, ${head(m, "Subject").slice(0, 200)}, ${new Date(+m.internalDate)}, ${status}, ${preview(m)})
        on conflict do nothing`;
    }
    // New emails to you: waiting for your reply if a person wrote to you (not a list or a whole group) asking
    // something, and you haven't answered. Not pushed (notified_at set): shown on Home and the Email tab.
    for (const id of added.filter((i) => !sentIds.includes(i))) {
      const m = await googleAs<Msg>(inbox, `${GMAIL}/messages/${id}?format=metadata&metadataHeaders=From&metadataHeaders=To&metadataHeaders=Cc&metadataHeaders=Subject&metadataHeaders=List-Unsubscribe&metadataHeaders=Precedence&metadataHeaders=Auto-Submitted`);
      const from = head(m, "From");
      const fromEmail = senderEmail(from);
      const toMe = head(m, "To").toLowerCase().includes(inbox.email.toLowerCase());
      const asks = !!fromEmail && fromEmail !== inbox.email.toLowerCase() && toMe && recipients(head(m, "To"), head(m, "Cc")).length <= 3 && !skip({ headers: m.payload?.headers }) && asksSomething(head(m, "Subject"), m.snippet ?? "") && !(toGroup(preview(m)) && (await notForMe(m.id)));
      const status = asks && !(await replied(inbox, m.threadId, +m.internalDate, true)) ? "waiting" : "answered";
      await sql`
        insert into mail_waiting (user_id, message_id, thread_id, account_email, to_name, to_email, subject, sent_at, status, owed, notified_at, snippet)
        values (${userId}, ${m.id}, ${m.threadId}, ${inbox.email}, ${senderName(from).slice(0, 120)}, ${fromEmail ?? ""}, ${head(m, "Subject").slice(0, 200)}, ${new Date(+m.internalDate)}, ${status}, true, now(), ${preview(m)})
        on conflict do nothing`;
    }
    // Still waiting from an earlier look: has a reply come since (from them, or from you for the ones you owe)?
    const open = await sql<{ id: string; message_id: string; thread_id: string; sent_at: Date; owed: boolean; snippet: string | null }[]>`
      select id, message_id, thread_id, sent_at, owed, snippet from mail_waiting where user_id = ${userId} and account_email = ${inbox.email} and status = 'waiting' and message_id <> all(${added})`;
    for (const w of open) if ((w.owed && toGroup(w.snippet ?? "") && (await notForMe(w.message_id))) || (await replied(inbox, w.thread_id, +w.sent_at, w.owed))) await sql`update mail_waiting set status = 'answered' where id = ${w.id}`;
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

// byMe: whether you replied (an email you owe an answer), else whether they did.
async function replied(inbox: GoogleAccount & { email: string }, threadId: string, at: number, byMe = false) {
  const t = await googleAs<{ messages?: Msg[] }>(inbox, `${GMAIL}/threads/${threadId}?format=metadata&metadataHeaders=From`);
  const thread = (t?.messages ?? []).map((m) => ({ from: head(m, "From"), at: +m.internalDate }));
  return byMe ? youReplied(thread, at, inbox.email) : answered(thread, at, inbox.email);
}

// Emails to you kept as owed before asksSomething knew codes and auto-replies ask nothing: let go, so neither the
// Email tab nor Home's count shows them.
export async function dropAutomated(userId: string) {
  const owed = await sql<{ id: string; subject: string; snippet: string | null }[]>`select id, subject, snippet from mail_waiting where user_id = ${userId} and status = 'waiting' and owed`;
  const ids = owed.filter((w) => !asksSomething(w.subject, w.snippet ?? "")).map((w) => w.id);
  if (ids.length) await sql`update mail_waiting set status = 'answered' where id = any(${ids})`;
}

// The Email tab's lists: still waiting, someone you marked important first (role), then oldest first. owed: waiting
// for your reply (to_name is who wrote).
export async function waitingReplies(userId: string) {
  await dropAutomated(userId);
  const rows = await sql<{ id: string; message_id: string; thread_id: string; account_email: string; to_name: string; to_email: string; subject: string; snippet: string | null; sent_at: Date; days: number; owed: boolean; role: string | null }[]>`
    select w.id, w.message_id, w.thread_id, w.account_email, w.to_name, w.to_email, w.subject, w.snippet, w.sent_at, w.owed, p.role,
      greatest(1, floor(extract(epoch from now() - w.sent_at) / 86400))::int as days
    from mail_waiting w
      left join people p on p.user_id = w.user_id and p.email = lower(w.to_email) and p.role is not null
    where w.user_id = ${userId} and w.status = 'waiting' order by p.role is null, w.sent_at`;
  // Kept before previews were: read each one's from Gmail once ("" if the email is gone).
  for (const w of rows.filter((r) => r.snippet === null)) {
    const [inbox] = await sql<GoogleAccount[]>`select id, is_main as main from google_accounts where user_id = ${userId} and email = ${w.account_email} and broken_at is null`;
    if (!inbox) continue;
    const m = await googleAs<Msg>(inbox, `${GMAIL}/messages/${w.message_id}?format=minimal`).catch(() => null);
    w.snippet = m ? preview(m) : "";
    await sql`update mail_waiting set snippet = ${w.snippet} where id = ${w.id}`;
  }
  return rows;
}
