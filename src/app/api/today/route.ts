import { auth } from "@/auth";
import { ReauthError } from "@/lib/google";
import { me } from "@/lib/planner";
import { cleanTiles, DEFAULT_TILES } from "@/lib/tiles";
import { todayCounts } from "@/lib/today";

// GET /api/today?tiles=events,free,… → the numbers for Home's tiles (TodayCounts); the slow ones only if asked for.
export async function GET(req: Request) {
  const u = await me((await auth())?.user?.id);
  if (!u) return Response.json({ error: "signin" }, { status: 401 });
  try {
    const asked = new URL(req.url).searchParams.get("tiles");
    return Response.json(await todayCounts(u, (asked === null ? null : cleanTiles(asked.split(","))) ?? DEFAULT_TILES));
  } catch (err) {
    if (err instanceof ReauthError) return Response.json({ error: "reauth" }, { status: 401 });
    console.error(err);
    return Response.json({ error: "Couldn't count today. Try again." }, { status: 502 });
  }
}
