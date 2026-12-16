import { gmailPush, mailArrived } from "@/lib/gmail-push";

// POST /api/gmail-push?token=… — Google Cloud Pub/Sub: Gmail says an inbox changed (gmail-push.ts). Public: only a
// call with the shared token counts. The body is { message: { data: base64 of {"emailAddress","historyId"} } }.
export async function POST(req: Request) {
  if (!gmailPush() || new URL(req.url).searchParams.get("token") !== process.env.GMAIL_PUSH_TOKEN) return new Response("Unauthorized", { status: 401 });
  const body = await req.json().catch(() => null);
  let inbox = "";
  try {
    inbox = String(JSON.parse(Buffer.from(String(body?.message?.data ?? ""), "base64").toString("utf8")).emailAddress ?? "");
  } catch {} // not a Gmail message: nothing to do, but answered OK so Pub/Sub doesn't send it again
  if (inbox) await mailArrived(inbox);
  return new Response(null, { status: 204 });
}
