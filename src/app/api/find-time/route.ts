import { auth } from "@/auth";
import { compare, findTime } from "@/lib/find-time";
import { ReauthError } from "@/lib/google";
import { me } from "@/lib/planner";

const EMAIL = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
const fail = (error: string, status = 400) => Response.json({ error }, { status });

// GET /api/find-time?with=<email>&with=<email>&day=YYYY-MM-DD&minutes=60 → when you and they are all free (find-time.ts).
// GET /api/find-time?with=<email>&from=ISO&to=ISO → their busy times then, to compare on the calendar.
export async function GET(req: Request) {
  const u = await me((await auth())?.user?.id);
  if (!u) return fail("signin", 401);
  const q = new URL(req.url).searchParams;
  const emails = [...new Set(q.getAll("with").map((e) => e.trim().toLowerCase()))];
  if (!emails.length || emails.length > 20 || !emails.every((e) => EMAIL.test(e) && e.length <= 200)) return fail("Invalid request");
  const from = new Date(q.get("from") ?? "");
  const to = new Date(q.get("to") ?? "");
  const day = q.get("day") ?? "";
  const minutes = Number(q.get("minutes"));
  const range = !isNaN(+from) && !isNaN(+to) && to > from && +to - +from <= 62 * 86_400_000;
  if (!range && (!/^\d{4}-\d{2}-\d{2}$/.test(day) || !Number.isInteger(minutes) || minutes < 5 || minutes > 12 * 60)) return fail("Invalid request");
  try {
    return Response.json(range ? await compare(u.id, emails, from, to) : await findTime(u, emails, day, minutes));
  } catch (err) {
    if (err instanceof ReauthError) return fail("reauth", 401);
    console.error("Find a time:", err);
    return fail("Couldn't check when they're free. Try again.", 502);
  }
}
