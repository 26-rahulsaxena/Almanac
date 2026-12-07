"use client";
import { useEffect, useState } from "react";
import { signInWithGoogle } from "@/app/actions";
import type { FoundTime } from "@/lib/find-time";
import { isAndroidApp, listenForAppSignIn, startAppSignIn } from "@/lib/android-app";
import { formatTime } from "@/lib/time";

// Under Guests: when you and your guests are all free in the coming week (find-time.ts). Picking one sets the time.
export function FindTime({ emails, date, minutes, onPick }: { emails: string[]; date: string; minutes: number; onPick: (start: Date, end: Date) => void }) {
  const key = new URLSearchParams([...emails.map((e) => ["with", e]), ["day", date], ["minutes", String(minutes)]]).toString();
  // The answer for one set of guests, day and length; another key means it's still checking.
  const [got, setGot] = useState<{ key: string; found?: FoundTime; error?: string }>({ key: "" });

  useEffect(() => {
    const stop = new AbortController();
    fetch(`/api/find-time?${key}`, { signal: stop.signal })
      .then(async (r) => setGot(r.ok ? { key, found: await r.json() } : { key, error: (await r.json().catch(() => null))?.error ?? "Couldn't check." }))
      .catch((e) => e.name !== "AbortError" && setGot({ key, error: "Couldn't check when they're free." }));
    return () => stop.abort();
  }, [key]);
  const found = got.key === key ? got.found : undefined;
  const error = got.key === key ? got.error : undefined;

  const unseen = found?.people.filter((p) => !p.seen).map((p) => p.email) ?? [];
  const day = (d: Date) => d.toLocaleDateString("en-IN", { weekday: "short", day: "numeric", month: "short" });

  return (
    <div className="space-y-2 rounded-lg bg-ink/[0.04] px-3 py-2 text-sm">
      <p className="font-mono text-[10px] uppercase tracking-[0.18em] text-muted">When you&apos;re all free</p>
      {error ? (
        <p className="text-xs text-muted">{error}</p>
      ) : !found ? (
        <p className="text-xs text-muted">Checking…</p>
      ) : found.slots.length ? (
        <ul className="flex flex-wrap gap-1.5">
          {found.slots.map((s) => {
            const start = new Date(s.start);
            return (
              <li key={s.start}>
                <button
                  type="button"
                  onClick={() => onPick(start, new Date(+start + minutes * 60_000))}
                  className="rounded-full border border-line bg-paper px-3 py-1 text-left hover:border-ink/40"
                >
                  {day(start)} · {formatTime(start)}
                  <span className="text-muted">–{formatTime(new Date(s.end))}</span>
                </button>
              </li>
            );
          })}
        </ul>
      ) : (
        <p className="text-xs text-muted">No time this week when you&apos;re all free for {minutes} min. Try a shorter event or a later date.</p>
      )}
      {found?.allow ? (
        <p className="text-xs text-muted">
          Only your own free time counts for now.{" "}
          <button
            type="button"
            className="underline hover:text-ink"
            onClick={() => (isAndroidApp() ? (listenForAppSignIn(), startAppSignIn()) : signInWithGoogle())}
          >
            Allow Almanac to see when guests are free
          </button>{" "}
          (Google asks once).
        </p>
      ) : (
        unseen.length > 0 && (
          <p className="text-xs text-muted">
            Can&apos;t see {unseen.join(", ")}&apos;s calendar, so only your free time counts for {unseen.length === 1 ? "them" : "those"}. Google shows it for people in
            your organisation, or who shared their calendar with you.
          </p>
        )
      )}
    </div>
  );
}
