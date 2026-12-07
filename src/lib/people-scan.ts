// Scan my email (Settings → Planning → Important people): Gmail's headers only, no AI. See people.ts.

import { MAIL_READ } from "@/auth";
import { sql } from "./db";
import { googleAs, type GoogleAccount } from "./google";
import { suggest, tally, type Meta, type Suggestion, type Tally } from "./people";

const GMAIL = "https://gmail.googleapis.com/gmail/v1/users/me";
const SCAN_DAYS = 90;
const SCAN_EACH_WAY = 80; // emails you sent, and emails in Primary, per inbox
const PARALLEL = 12;

async function pool<T, R>(items: T[], fn: (t: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i]);
    }
  };
  await Promise.all(Array.from({ length: Math.min(PARALLEL, items.length) }, worker));
  return out;
}

// Scan my email: the last SCAN_DAYS of every inbox that allows Gmail, headers only. Counts are saved in `people`
// (so the list can grow later), and the people worth marking come back: anyone whose name or address suggests a
// role first, then who you deal with most (requests found in your email count the most).
export async function scanPeople(userId: string): Promise<Suggestion[]> {
  const inboxes = await sql<(GoogleAccount & { email: string })[]>`
    select id, is_main as main, email from google_accounts where user_id = ${userId} and broken_at is null and scope like ${MAIL_READ}`;
  if (!inboxes.length) throw new Error("gmail");
  const mine = new Set((await sql<{ email: string }[]>`select email from google_accounts where user_id = ${userId}`).map((a) => a.email.toLowerCase()));
  const found = new Map<string, Tally>();
  const headers = ["From", "To", "Cc", "List-Unsubscribe", "Precedence", "Auto-Submitted"].map((h) => `&metadataHeaders=${h}`).join("");
  for (const a of inboxes) {
    const ids = (
      await Promise.all(
        [`in:sent newer_than:${SCAN_DAYS}d`, `category:primary newer_than:${SCAN_DAYS}d`].map(async (q) => {
          const l = await googleAs<{ messages?: { id: string }[] }>(a, `${GMAIL}/messages?maxResults=${SCAN_EACH_WAY}&q=${encodeURIComponent(q)}`);
          return (l?.messages ?? []).map((m) => m.id);
        }),
      )
    ).flat();
    const msgs = await pool([...new Set(ids)], (id) => googleAs<Meta>(a, `${GMAIL}/messages/${id}?format=metadata${headers}`).catch(() => null));
    tally(msgs.filter((m): m is Meta => !!m), mine, found);
  }
  if (found.size) {
    const rows = [...found];
    await sql`
      insert into people (user_id, email, name, sent, received, last_at)
      select ${userId}, * from unnest(
        ${rows.map(([e]) => e)}::text[], ${rows.map(([, t]) => t.name.slice(0, 120))}::text[],
        ${rows.map(([, t]) => t.sent)}::int[], ${rows.map(([, t]) => t.received)}::int[],
        ${rows.map(([, t]) => new Date(t.last).toISOString())}::timestamptz[])
      on conflict (user_id, email) do update set
        name = case when people.name = '' then excluded.name else people.name end,
        sent = excluded.sent, received = excluded.received, last_at = excluded.last_at`;
  }
  const [taken, asks] = await Promise.all([
    sql<{ email: string }[]>`select email from people where user_id = ${userId} and (role is not null or hidden)`,
    sql<{ email: string; n: number }[]>`
      select lower(sender_email) as email, count(*)::int as n from mail_finds
      where user_id = ${userId} and sender_email is not null group by 1`,
  ]);
  return suggest(found, new Set(taken.map((t) => t.email)), new Map(asks.map((r) => [r.email, r.n])));
}
