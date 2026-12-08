"use client";
import { useEffect, useMemo, useState } from "react";
import { signInWithGoogle } from "@/app/actions";
import type { Compared, FoundTime } from "@/lib/find-time";
import type { Ev } from "@/lib/calendar";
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
            className="chip text-ink"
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

// Compare: people picked in the Calendar drawer, whose busy times show on your calendar as grey "Busy" blocks (only
// for people Google lets you see, as with Find a time). Remembered on this device.
export const COMPARE = "compare:"; // calendar id prefix of their busy blocks (never a real Google calendar id)
// A short name: the known one without a leading roll number ("28 Samridhi Rai"), else from the address
// ("28-samridhi.rai@x.in" → "Samridhi Rai").
const nameFor = (email: string, known?: string) =>
  known?.replace(/^[\d\s._-]+/, "") ||
  email.split("@")[0].replace(/^[\d._-]+/, "").split(/[._-]+/).filter(Boolean).map((w) => w[0].toUpperCase() + w.slice(1)).join(" ") ||
  email;
const COMPARE_COLORS = ["#8e8e93", "#7986cb", "#33b679", "#e67c73", "#f6bf26", "#039be5"];

export function useCompare(from: Date, to: Date, mounted: boolean) {
  const [saved, setEmailsState] = useState<string[]>(() => {
    try {
      return JSON.parse(localStorage.compare ?? "[]");
    } catch {
      return [];
    }
  });
  const emails = useMemo(() => (mounted ? saved : []), [mounted, saved]); // the server can't read this device's list, so it starts empty there too
  const setEmails = (next: string[]) => {
    setEmailsState(next);
    localStorage.compare = JSON.stringify(next);
  };
  const key = emails.length ? new URLSearchParams([...emails.map((e) => ["with", e]), ["from", from.toISOString()], ["to", to.toISOString()]]).toString() : "";
  const [got, setGot] = useState<{ key: string; data?: Compared; error?: string }>({ key: "" });
  useEffect(() => {
    if (!mounted || !key) return;
    const stop = new AbortController();
    fetch(`/api/find-time?${key}`, { signal: stop.signal })
      .then(async (r) => setGot(r.ok ? { key, data: await r.json() } : { key, error: "Couldn't load their calendars." }))
      .catch((e) => e.name !== "AbortError" && setGot({ key, error: "Couldn't load their calendars." }));
    return () => stop.abort();
  }, [key, mounted]);
  // Everyone Almanac knows of, to search by name.
  const [people, setPeople] = useState<{ email: string; name: string }[]>([]);
  useEffect(() => {
    if (!mounted) return;
    fetch("/api/people?all=1")
      .then((r) => (r.ok ? r.json() : []))
      .then(setPeople)
      .catch(() => {});
  }, [mounted]);
  const nameOf = (e: string) => nameFor(e, people.find((p) => p.email === e)?.name);
  // Kept while the next range loads, so blocks don't blink away when you change week.
  const data = key ? got.data : undefined;
  const colorOf = (email: string) => COMPARE_COLORS[Math.max(0, emails.indexOf(email)) % COMPARE_COLORS.length];
  const events = useMemo(
    () =>
      (data?.people ?? [])
        .filter((p) => emails.includes(p.email))
        .flatMap((p): Ev[] => {
          const title = `Busy · ${nameFor(p.email, people.find((x) => x.email === p.email)?.name).split(" ")[0]}`;
          return p.busy.map((b, i) => ({ id: `${p.email}-${i}`, calendarId: COMPARE + p.email, title: b.what ? `${title} · ${b.what}` : title, start: b.start, end: b.end, allDay: false, busy: true, isOrganizer: false }));
        }),
    [data, emails, people],
  );
  return { emails, setEmails, people, nameOf, data, loading: !!key && got.key !== key, error: got.key === key ? got.error : undefined, events, colorOf };
}

// The drawer's "Compare with" section: search people to show their busy times beside yours.
export function ComparePeople({ emails, setEmails, people, nameOf, data, loading, error, colorOf }: ReturnType<typeof useCompare>) {
  const [text, setText] = useState("");
  const add = (v: string) => {
    const e = v.trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e) || emails.includes(e) || emails.length >= 6) return;
    setEmails([...emails, e]);
    setText("");
  };
  const seen = (e: string) => data?.people.find((p) => p.email === e)?.seen;

  return (
    <>
      <h2 className="mt-6 font-mono text-xs uppercase tracking-[0.2em] text-muted">Compare with</h2>
      <input
        list="compare-people"
        inputMode="email"
        autoComplete="off"
        aria-label="Compare with: search people or type an email"
        value={text}
        onChange={(e) => (people.some((p) => p.email === e.target.value) ? add(e.target.value) : setText(e.target.value))}
        onKeyDown={(e) => e.key === "Enter" && (e.preventDefault(), add(text))}
        placeholder="Search people or type an email"
        className="mt-3 w-full rounded-lg border border-line bg-paper px-3 py-2 text-sm focus:border-ink/40 focus:outline-none"
      />
      <datalist id="compare-people">
        {people.map((p) => (
          <option key={p.email} value={p.email} label={p.name || undefined} />
        ))}
      </datalist>
      <ul className="mt-2 flex flex-col gap-0.5">
        {emails.map((e) => (
          <li key={e} className="flex items-center gap-2.5 px-3 py-1 text-sm">
            <span className="size-3 shrink-0 rounded-full" style={{ background: colorOf(e) }} aria-hidden />
            <span className="min-w-0 flex-1">
              <span className="block truncate" title={e}>{nameOf(e)}</span>
              {seen(e) === false && <span className="block text-xs text-muted">Can&apos;t see their calendar</span>}
            </span>
            <button type="button" aria-label={`Stop comparing with ${nameOf(e)}`} onClick={() => setEmails(emails.filter((x) => x !== e))} className="grid size-7 shrink-0 place-items-center rounded-full text-muted hover:bg-ink/5 hover:text-ink">
              ✕
            </button>
          </li>
        ))}
      </ul>
      <p className="mt-1 px-3 text-xs text-muted">
        {error ??
          (loading
            ? "Loading their calendars…"
            : emails.length
              ? "Their busy times show on your calendar. Google shows them for people in your organisation, or who shared their calendar with you."
              : "See when someone is busy, beside your own events.")}
      </p>
      {data?.allow && (
        <button type="button" className="chip mx-3 mt-1 text-left" onClick={() => (isAndroidApp() ? (listenForAppSignIn(), startAppSignIn()) : signInWithGoogle())}>
          Allow Almanac to see when others are free (Google asks once)
        </button>
      )}
    </>
  );
}
