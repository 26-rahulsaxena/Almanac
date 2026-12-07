import { auth } from "@/auth";
import { sql } from "@/lib/db";
import { ReauthError } from "@/lib/google";
import { importantPeople } from "@/lib/people";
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
    return Response.json(await sql`select email, name from people where user_id = ${u.id} and not hidden order by role is null, name, email limit 500`);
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
