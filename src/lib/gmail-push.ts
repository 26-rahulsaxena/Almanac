import { MAIL_READ } from "@/auth";
import { sql } from "./db";
import { googleAs } from "./google";

// Gmail tells Almanac when new mail arrives, through Google Cloud Pub/Sub, so inboxes are read then and not every
// minute (docs/gmail-push.md sets it up). Until GMAIL_PUSH_TOPIC ("projects/<project>/topics/<topic>") and
// GMAIL_PUSH_TOKEN are set, mail is read every minute as before.
export const gmailPush = () => !!(process.env.GMAIL_PUSH_TOPIC && process.env.GMAIL_PUSH_TOKEN);

// A watch lasts 7 days: opened for each inbox that reads mail, and again a day before it ends. One query when none is due.
export async function watchInboxes() {
  if (!gmailPush()) return 0;
  const due = await sql<{ id: string; main: boolean }[]>`
    select g.id, g.is_main as main from google_accounts g join users u on u.id = g.user_id
    where u.mail_on and g.broken_at is null and g.scope like ${MAIL_READ}
      and (g.gmail_watch_until is null or g.gmail_watch_until < now() + interval '1 day')`;
  let opened = 0;
  for (const a of due) {
    try {
      const r = await googleAs<{ expiration: string }>(a, "https://gmail.googleapis.com/gmail/v1/users/me/watch", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ topicName: process.env.GMAIL_PUSH_TOPIC, labelIds: ["INBOX"], labelFilterBehavior: "INCLUDE" }),
      });
      await sql`update google_accounts set gmail_watch_until = ${new Date(+r.expiration)} where id = ${a.id}`;
      opened++;
    } catch (err) {
      console.error(`Gmail watch for account ${a.id} failed:`, err);
      // Tried again in an hour, not every minute (it's due again once less than a day is left).
      await sql`update google_accounts set gmail_watch_until = now() + interval '25 hours' where id = ${a.id}`;
    }
  }
  return opened;
}

// A push named this inbox: its user's mail is read by the next minute job.
export async function mailArrived(inbox: string) {
  await sql`
    update users set mail_wanted_at = now()
    where mail_on and id in (select user_id from google_accounts where lower(email) = lower(${inbox}))`;
}
