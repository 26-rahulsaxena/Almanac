import { auth } from "@/auth";
import { sql } from "@/lib/db";
import { googleContacts } from "@/lib/contacts";
import { ReauthError } from "@/lib/google";
import { human, importantPeople } from "@/lib/people";
import { scanPeople } from "@/lib/people-scan";
import { me } from "@/lib/planner";

const EMAIL = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
const fail = (error: string, status = 400) => Response.json({ error }, { status });

// GET /api/people → the people you marked important. ?all=1 → everyone Almanac knows of (important or found by
// Scan my email), to search by name when adding guests.
export async function GET(req: Request) {
  const u = await me((await auth())?.user?.id);
  if (!u) return fail("signin", 401);
  if (new URL(req.url).searchParams.get("all") === "1") {
    // Only people: anyone marked important; else a person's address you have written to, or on your own domain
    // (colleagues). Shops and banks that only wrote to you are left out.
    // Plus your Google contacts (contacts.ts), when you allowed them.
    const [rows, accounts, contacts] = await Promise.all([
      sql<{ email: string; name: string; role: string | null; sent: number; hidden: boolean }[]>`
        select email, name, role, sent, hidden from people where user_id = ${u.id} order by role is null, name, email limit 2000`,
      sql<{ email: string }[]>`select email from google_accounts where user_id = ${u.id}`,
      googleContacts(u.id),
    ]);
    const domain = (e: string) => e.split("@")[1]?.toLowerCase();
    // A shared gmail.com doesn't make someone a colleague.
    const home = new Set(accounts.map((a) => domain(a.email)).filter((d) => !/^(gmail|googlemail|yahoo|outlook|hotmail|live|icloud)\./.test(d ?? "")));
    const mine = new Set(accounts.map((a) => a.email.toLowerCase()));
    const hidden = new Set(rows.filter((p) => p.hidden).map((p) => p.email));
    const found = rows.filter((p) => !p.hidden && (p.role || (human(p.email) && (p.sent > 0 || home.has(domain(p.email))))));
    // Important first, then contacts, then the rest; one entry per address, keeping a name if any source has one.
    const people = new Map<string, string>();
    for (const p of [...found.filter((p) => p.role), ...contacts, ...found]) {
      if (mine.has(p.email) || hidden.has(p.email)) continue;
      if (!people.get(p.email)) people.set(p.email, p.name);
    }
    return Response.json([...people].slice(0, 1000).map(([email, name]) => ({ email, name })));
  }
  return Response.json(await importantPeople(u.id));
}

// POST /api/people
//   {action: "mark", email, name?, role}  → important, with that role (answers with the list)
//   {action: "unmark", email}             → not important any more (answers with the list)
//   {action: "scan"}                      → Scan my email: who to mark (headers only, no AI)
export async function POST(req: Request) {
  const u = await me((await auth())?.user?.id);
  if (!u) return fail("signin", 401);
  const b = await req.json().catch(() => null);
  if (b?.action === "scan") {
    try {
      return Response.json(await scanPeople(u.id));
    } catch (err) {
      if (err instanceof Error && err.message === "gmail") return fail("Allow Almanac to read your Gmail first (Read my email, above).");
      if (err instanceof ReauthError) return fail("reauth", 401);
      console.error("Scan my email:", err);
      return fail("Couldn't scan your email. Try again.", 502);
    }
  }
  const email = typeof b?.email === "string" ? b.email.trim().toLowerCase() : "";
  if (!EMAIL.test(email) || email.length > 200) return fail("Enter their email address.");
  if (b.action === "mark") {
    const role = typeof b.role === "string" ? b.role.replace(/\s+/g, " ").trim() : "";
    const name = typeof b.name === "string" ? b.name.replace(/\s+/g, " ").trim().slice(0, 120) : "";
    if (!role || role.length > 40) return fail("Pick a role, or type one (up to 40 letters).");
    await sql`
      insert into people (user_id, email, name, role) values (${u.id}, ${email}, ${name}, ${role})
      on conflict (user_id, email) do update set role = excluded.role, hidden = false,
        name = case when excluded.name <> '' then excluded.name else people.name end`;
  } else if (b.action === "unmark") {
    await sql`update people set role = null where user_id = ${u.id} and email = ${email}`;
  } else return fail("Invalid request");
  return Response.json(await importantPeople(u.id));
}
