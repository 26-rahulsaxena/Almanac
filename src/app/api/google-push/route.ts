import { sql } from "@/lib/db";

// POST /api/google-push — Google Calendar says a watched calendar changed (cal-cache.ts). Public: only a ping that
// carries a channel's id and its secret token counts. The minute job then reads that calendar again.
export async function POST(req: Request) {
  const id = req.headers.get("x-goog-channel-id");
  const token = req.headers.get("x-goog-channel-token");
  // "sync" is the hello Google sends when a channel opens; nothing has changed yet.
  if (id && token && req.headers.get("x-goog-resource-state") !== "sync")
    await sql`update calendar_sync set dirty_at = ${new Date()} where channel_id = ${id} and channel_token = ${token}`;
  return new Response(null, { status: 200 });
}
