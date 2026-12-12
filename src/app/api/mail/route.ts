import { auth } from "@/auth";
import { sql } from "@/lib/db";
import { ReauthError } from "@/lib/google";
import { addFind, answerFor, FIELDS, muteSender, mutedSenders, setSenderGroup, unmuteSender, waitingFinds, type MailFind } from "@/lib/mail";
import { groupOf } from "@/lib/mail-parse";
import { waitingReplies } from "@/lib/follow-up";
import { me } from "@/lib/planner";
import { InvalidInput } from "@/lib/validate";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const fail = (error: string, status = 400) => Response.json({ error }, { status });

// GET /api/mail → what was found in your email and is waiting for Add / Not now (Ask-first mode).
// ?skipped=1 → the ones you answered Not now that are still to come. ?waiting=1 → emails you sent with no reply yet.
export async function GET(req: Request) {
  const u = await me((await auth())?.user?.id);
  if (!u) return fail("signin", 401);
  if (new URL(req.url).searchParams.has("waiting")) return Response.json(await waitingReplies(u.id));
  if (new URL(req.url).searchParams.has("muted")) return Response.json(await mutedSenders(u.id)); // senders you stopped
  return Response.json(await waitingFinds(u.id, new URL(req.url).searchParams.has("skipped") ? "dismissed" : "waiting"));
}

// POST /api/mail {id, action: "unwait"} → a sent email you no longer wait on leaves that list (answers with it).
// POST /api/mail {id, action: "restore"} → a skipped one goes back on the waiting list (answers with that list).
// POST /api/mail {id, action: "done"} → you already did it: off the list, nothing added, and it counts as work you want
// (like Add) for what Almanac looks for next time; answers with the fresh list.
// POST /api/mail {id, action: "add" | "dismiss", start?: ISO, invite?: boolean} → answers with the fresh list. invite:
// send the sender a calendar invite (meetings and calls). start: the time you
// picked, in place of the one Almanac suggested: a meeting or call keeps its length; a deadline or request is due then.
export async function POST(req: Request) {
  const session = await auth();
  const u = await me(session?.user?.id);
  if (!u) return fail("signin", 401);
  const b = await req.json().catch(() => null);
  // { action: "unmute", email }: that sender's mail is read again (answers with the senders still stopped).
  if (b?.action === "unmute") {
    if (typeof b.email !== "string" || b.email.length > 320) return fail("Invalid request");
    await unmuteSender(u.id, b.email);
    return Response.json(await mutedSenders(u.id));
  }
  if (!UUID.test(b?.id ?? "") || !["add", "dismiss", "done", "restore", "unwait", "group", "mute", "for"].includes(b?.action)) return fail("Invalid request");
  // { action: "mute", id }: stop showing mail from this card's sender (answers with the fresh list).
  if (b.action === "mute") {
    if (!(await muteSender(u.id, b.id))) return fail("This email has no sender address to remember.");
    return Response.json(await waitingFinds(u.id));
  }
  // { action: "for", id, mine }: "Is this for you?" answered, for every email to that role or group (answers with the fresh list).
  if (b.action === "for") {
    if (typeof b.mine !== "boolean") return fail("Invalid request");
    await answerFor(u.id, b.id, b.mine);
    return Response.json(await waitingFinds(u.id));
  }
  // { action: "group", id, group }: the sender's group, set by you ("" or none: no group).
  if (b.action === "group") {
    if (typeof b.group !== "string" || b.group.length > 60) return fail("Invalid group");
    if (!(await setSenderGroup(u.id, b.id, groupOf(b.group)))) return fail("This email has no sender address to remember.");
    return Response.json(await waitingFinds(u.id));
  }
  if (b.action === "unwait") {
    await sql`update mail_waiting set status = 'dismissed' where id = ${b.id} and user_id = ${u.id}`;
    return Response.json(await waitingReplies(u.id));
  }
  if (b.action === "done") {
    const [f] = await sql`update mail_finds set status = 'added' where id = ${b.id} and user_id = ${u.id} and status = 'waiting' returning id`;
    const list = await waitingFinds(u.id);
    return f ? Response.json(list) : Response.json({ error: "That's already been answered. The list has been refreshed.", list }, { status: 409 });
  }
  if (b.action === "restore") {
    await sql`update mail_finds set status = 'waiting' where id = ${b.id} and user_id = ${u.id} and status = 'dismissed' and start_at > now()`;
    return Response.json(await waitingFinds(u.id));
  }
  const start = b.start === undefined ? null : new Date(typeof b.start === "string" ? b.start : NaN);
  if (start && (isNaN(+start) || +start < Date.now() - 60_000 || +start > Date.now() + 400 * 86_400_000)) return fail("Pick a time that's still to come.");
  try {
    // Taken off the waiting list first, so a double tap can't add it twice.
    const [f] = await sql<MailFind[]>`
      update mail_finds set status = 'dismissed' where id = ${b.id} and user_id = ${u.id} and status = 'waiting'
      returning ${sql.unsafe(FIELDS)}`;
    if (!f) throw new InvalidInput("That's already been answered. The list has been refreshed.");
    if (b.action === "add") {
      const [{ email }] = await sql<{ email: string }[]>`select email from users where id = ${u.id}`;
      const at = !start ? f : f.end_at ? { ...f, start_at: start, end_at: new Date(+start + (+f.end_at - +f.start_at)) } : { ...f, start_at: start };
      await addFind({ ...u, email }, at, undefined, b.invite === true).catch(async (err) => {
        await sql`update mail_finds set status = 'waiting' where id = ${f.id}`; // still there to try again
        throw err;
      });
    }
    return Response.json(await waitingFinds(u.id));
  } catch (err) {
    if (err instanceof InvalidInput) return Response.json({ error: err.message, list: await waitingFinds(u.id) }, { status: 409 });
    if (err instanceof ReauthError) return fail("reauth", 401);
    console.error(err);
    return fail("Couldn't add it. Try again.", 502);
  }
}
