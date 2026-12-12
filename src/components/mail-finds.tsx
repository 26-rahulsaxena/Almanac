"use client";
import { AnimatePresence, motion } from "motion/react";
import { useEffect, useId, useRef, useState, useSyncExternalStore } from "react";
import { setMailOn, setTaskRemind, type MailState } from "@/app/actions";
import { EVERY_CHOICES, hourLabel, MAX_LISTS, PRESETS, type RemindMode, type TaskRemind } from "@/lib/task-remind";
import type { Account } from "@/lib/accounts";
import { FilterBar, useFilters, WHEN, whenOf } from "./filter-bar";
import { GoogleSignIn, startLink } from "./google-sign-in";
import { Select } from "./select";
import { TimeWheel } from "./time-wheel";

const REMIND_CHOICES: [RemindMode, string][] = [
  ["due_day", "8 am list, then every 3 h from the due day"],
  ["twice", "A list at 8 am and 6 pm"],
  ["morning", "A list at 8 am"],
  ["custom", "Custom: my own times"],
  ["off", "Never"],
];
const HOURS = Array.from({ length: 25 }, (_, h) => h); // 0 (12 am) … 24 (midnight, only as an end)

// account_email: the inbox it was found in, when it isn't the main one. pick_time: the email gave no time.
// sender_email: their address (null on finds from before it was kept; Add reads it from the email then).
// no_due: a request that gave no deadline; Almanac set the next day. role: the sender is someone you marked important.
// subject and links: the email's own (empty on finds from before they were kept).
type Find = { id: string; thread_id: string; kind: "meeting" | "call" | "deadline" | "request"; title: string; start_at: string; end_at: string | null; summary: string; quote: string; sender: string; account_email: string | null; pick_time: boolean; sender_email: string | null; no_due: boolean; subject?: string; links?: string[]; role?: string | null; inbox?: string; sender_group?: string | null; batch?: string | null; meant_for?: string | null };

const noChanges = () => () => {};
const onComputer = () => matchMedia("(pointer: fine)").matches;
// Write back to the sender, about the same subject. On a computer that's Gmail in the browser, in the inbox it came
// to (a mailto: link there opens nothing unless a mail app is set up); on a phone, mailto: opens the mail app.
const replyLink = (f: { subject?: string; inbox?: string }, to: string, computer: boolean) => {
  const su = f.subject ? (/^re:/i.test(f.subject) ? f.subject : `Re: ${f.subject}`) : "";
  if (computer) return `https://mail.google.com/mail/?${new URLSearchParams({ ...(f.inbox && { authuser: f.inbox }), view: "cm", fs: "1", to, ...(su && { su }) })}`;
  return `mailto:${to}${su ? `?subject=${encodeURIComponent(su)}` : ""}`;
};

// Where a link goes, short: "forms.gle/abc123".
const linkText = (u: string) => {
  try {
    const l = new URL(u);
    return `${l.hostname.replace(/^www\./, "")}${l.pathname === "/" ? "" : l.pathname}`;
  } catch {
    return u;
  }
};

// A moment as this device's "YYYY-MM-DD" and "HH:MM", for the date and time pickers.
const localParts = (iso: string) => {
  const d = new Date(iso);
  const p = (n: number) => String(n).padStart(2, "0");
  return { date: `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`, time: `${p(d.getHours())}:${p(d.getMinutes())}` };
};

const KIND_LABEL: Record<Find["kind"], string> = { meeting: "Meeting", call: "Call", deadline: "Deadline", request: "Request" };

const when = (f: Find) => {
  const d = (iso: string, o: Intl.DateTimeFormatOptions) => new Date(iso).toLocaleString("en-IN", o);
  const at = d(f.start_at, { weekday: "short", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });
  if (f.end_at) return `${at} – ${d(f.end_at, { hour: "numeric", minute: "2-digit" })}`;
  return f.kind === "request" ? `Complete by ${d(f.start_at, { weekday: "short", day: "numeric", month: "short" })}` : `Due ${at}`;
};

// "Found in your email" (Ask-first mode): meetings, calls and deadlines the AI spotted in new mail, each with a few
// words on what's wanted, who sent it, the email's subject and words highlighted, and its links to open. (No Open in
// Gmail: on phones the link wouldn't open the email.) Nothing goes on the calendar until Add. Shows nothing when there's nothing waiting. inDialog: inside the header mail button's
// pop-up, which has its own title, so no card or heading; onCount hears how many are waiting.
export function MailFinds({ version, onCalendarChange, inDialog, onCount }: { version: number; onCalendarChange: () => void; inDialog?: boolean; onCount?: (n: number) => void }) {
  const [list, setList] = useState<Find[] | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  // The time picked on a card whose email gave none ("YYYY-MM-DD", "HH:MM", in this device's time zone).
  const [picked, setPicked] = useState<Record<string, { date: string; time: string }>>({});
  const [noInvite, setNoInvite] = useState<Set<string>>(new Set()); // meetings and calls with Invite unticked
  const [changing, setChanging] = useState<Set<string>>(new Set()); // cards with Change open: your own date and time
  const [grouping, setGrouping] = useState<{ id: string; text: string } | null>(null); // the card whose sender's group is being set
  const uid = useId(); // the list can show twice (page and mail pop-up): ids stay apart
  const computer = useSyncExternalStore(noChanges, onComputer, () => false); // a mouse: reply in Gmail on the web

  useEffect(() => {
    fetch("/api/mail")
      .then((r) => (r.ok ? r.json() : null))
      .then((l: Find[] | null) => l && setList(l))
      .catch(() => {});
  }, [version]);

  useEffect(() => {
    if (list) onCount?.(list.length);
  }, [list, onCount]);

  async function answer(id: string, action: "add" | "dismiss" | "done", start?: string, invite?: boolean) {
    setBusy(id);
    setError(null);
    try {
      const r = await fetch("/api/mail", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id, action, start, invite }) });
      const data = await r.json().catch(() => null);
      if (Array.isArray(data)) setList(data);
      else if (data?.list) setList(data.list);
      if (!r.ok) setError(data?.error === "reauth" ? "Google needs you to sign in again." : (data?.error ?? "Couldn't add it. Try again."));
      else if (action === "add") onCalendarChange();
    } finally {
      setBusy(null);
    }
  }

  // Something about a card's sender, kept for all their mail: their group (people.own_group; "" = no group), or
  // "mute": stop showing their mail. Or "for": whether you're the role or group the email gave it to.
  async function sender(id: string, body: { action: "group"; group: string } | { action: "mute" } | { action: "for"; mine: boolean }) {
    setBusy(`${body.action}:${id}`); // not the id itself, which would show Add as "Adding…"
    setError(null);
    try {
      const r = await fetch("/api/mail", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id, ...body }) });
      const data = await r.json().catch(() => null);
      if (Array.isArray(data)) {
        setList(data);
        setGrouping(null);
      } else setError(data?.error ?? "Couldn't save that. Try again.");
    } finally {
      setBusy(null);
    }
  }
  const saveGroup = (id: string, group: string) => sender(id, { action: "group", group });

  const now = new Date();
  const filters = useFilters(list, [
    { key: "who", label: "People", of: (f) => (f.role ? `${f.sender} · ${f.role}` : undefined) },
    { key: "group", label: "Who", of: (f) => f.sender_group ?? undefined },
    { key: "when", label: "When", of: (f) => whenOf(f.start_at, now), order: WHEN },
    { key: "kind", label: "Type", of: (f) => KIND_LABEL[f.kind], order: Object.values(KIND_LABEL) },
    {
      key: "only",
      label: "Show only",
      of: (f) => [f.pick_time && f.end_at ? "Needs a time" : "", f.links?.length ? "Has links" : "", f.no_due ? "No deadline given" : ""].filter(Boolean),
      order: ["Needs a time", "Has links", "No deadline given"],
    },
  ]);
  const cards = list?.filter(filters.matches) ?? [];

  if (!list?.length) return null;
  return (
    <motion.section aria-labelledby={inDialog ? undefined : "mail-title"} initial={{ opacity: 0, y: -8 }} animate={{ opacity: 1, y: 0 }} className={inDialog ? "" : "rounded-2xl border border-accent/50 bg-surface p-4"}>
      {!inDialog && (
        <h2 id="mail-title" className="font-serif text-xl">
          Found in your email
        </h2>
      )}
      <div className="mt-3">
        <FilterBar filters={filters} id="mail-filters" />
      </div>
      {!cards.length && <p className="mt-3 text-xs text-muted">Nothing here matches these filters.</p>}
      <datalist id={`${uid}-groups`}>
        {[...new Set(list.map((f) => f.sender_group).filter(Boolean))].map((g) => (
          <option key={g} value={g!} />
        ))}
      </datalist>
      <ul className="mt-3 space-y-3">
        <AnimatePresence initial={false}>
          {cards.map((f) => {
            // No time in the email: you pick one (it starts at Almanac's suggestion) and the card shows what you picked.
            // Any other card can do the same with Change: a meeting or call keeps its length, a to-do is due then.
            const asked = f.pick_time && !!f.end_at;
            const choose = asked || changing.has(f.id);
            const flip = () => {
              const next = new Set(changing);
              if (!next.delete(f.id)) next.add(f.id);
              setChanging(next);
            };
            const pick = picked[f.id] ?? localParts(f.start_at);
            const start = choose ? new Date(`${pick.date}T${pick.time}`) : null;
            const shownTimes = !start ? f : f.end_at ? { ...f, start_at: start.toISOString(), end_at: new Date(+start + (+new Date(f.end_at) - +new Date(f.start_at))).toISOString() } : { ...f, start_at: start.toISOString() };
            return (
            <motion.li key={f.id} layout initial={{ opacity: 0, height: 0 }} animate={{ opacity: 1, height: "auto" }} exit={{ opacity: 0, height: 0 }} className="overflow-hidden rounded-2xl border border-line bg-paper text-sm shadow-sm">
              {/* Each email in a box of its own; the padding is inside so it folds away with the box. */}
              <div className="p-4">
              <p className="break-words font-medium leading-snug">{f.title}</p>
              <p className="mt-0.5 text-xs text-muted">
                {/* With no deadline in the email its date is only Almanac's guess, so don't state it as one. */}
                <span className="font-semibold text-ink">{f.no_due && !start ? "No deadline given" : when(shownTimes)}</span> · {f.kind === "deadline" ? "to-do" : f.kind}
                {f.account_email && <span className="break-all"> · in {f.account_email}</span>}
              </p>
              {/* Who sent it, in a box of its own: name and address (missing on finds from before it was kept). */}
              <div className="mt-2 flex items-center gap-2.5 rounded-xl border border-line bg-ink/[0.04] px-3 py-2">
                <span aria-hidden className="grid size-8 shrink-0 place-items-center rounded-full bg-accent/15 text-xs font-semibold text-ink">
                  {f.sender.trim().charAt(0).toUpperCase() || "?"}
                </span>
                <div className="min-w-0 flex-1 text-xs">
                  <p className="break-words font-medium text-ink">
                    {f.sender}
                    {f.role && <span className="ml-1.5 rounded-full bg-accent/15 px-2 py-0.5 text-[11px] font-medium">{f.role}</span>}
                    {/* The AI's guess at their group; tap to set it yourself (kept for all their mail, and taught to the AI). */}
                    {f.sender_email ? (
                      <button
                        type="button"
                        aria-expanded={grouping?.id === f.id}
                        onClick={() => setGrouping(grouping?.id === f.id ? null : { id: f.id, text: f.sender_group ?? "" })}
                        title={`Set ${f.sender}'s group`}
                        className={`ml-1.5 rounded-full border border-line px-2 py-0.5 text-[11px] text-muted hover:border-ink/40 hover:text-ink ${f.sender_group ? "" : "border-dashed"}`}
                      >
                        {f.sender_group ?? "+ Group"}
                      </button>
                    ) : (
                      f.sender_group && <span className="ml-1.5 rounded-full border border-line px-2 py-0.5 text-[11px] text-muted">{f.sender_group}</span>
                    )}
                  </p>
                  {f.sender_email && f.sender.toLowerCase() !== f.sender_email && (
                    <a href={replyLink(f, f.sender_email, computer)} target={computer ? "_blank" : undefined} rel="noopener noreferrer" className="block break-all text-muted hover:text-ink hover:underline">
                      {f.sender_email}
                    </a>
                  )}
                </div>
              </div>
              {grouping?.id === f.id && (
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    saveGroup(f.id, grouping.text);
                  }}
                  className="mt-2 flex flex-wrap items-center gap-1.5 rounded-xl bg-ink/[0.04] p-2.5 text-xs"
                >
                  <label htmlFor={`${uid}-group-${f.id}`} className="w-full text-muted">
                    {f.sender}’s group, for all their emails:
                  </label>
                  <input
                    id={`${uid}-group-${f.id}`}
                    list={`${uid}-groups`}
                    value={grouping.text}
                    onChange={(e) => setGrouping({ id: f.id, text: e.target.value })}
                    maxLength={24}
                    autoFocus
                    placeholder="e.g. Faculty, Clients, Team"
                    className="min-w-0 flex-1 rounded-lg border border-line bg-surface px-2 py-1.5"
                  />
                  <button type="submit" disabled={!!busy || !grouping.text.trim()} className="rounded-full bg-ink px-3 py-1 font-medium text-paper disabled:opacity-50">
                    Save
                  </button>
                  {f.sender_group && (
                    <button type="button" disabled={!!busy} onClick={() => saveGroup(f.id, "")} className="rounded-full border border-line px-3 py-1 hover:border-ink/40 disabled:opacity-50">
                      No group
                    </button>
                  )}
                  <button type="button" onClick={() => setGrouping(null)} className="rounded-full px-2 py-1 text-muted hover:text-ink">
                    Cancel
                  </button>
                </form>
              )}
              {f.summary && <p className="mt-2 break-words leading-snug">{f.summary}</p>}
              {/* The email gave it to a role or group: your answer counts for all such mail. No goes to Skipped. */}
              {f.meant_for && (
                <div className="mt-2 flex flex-wrap items-center gap-1.5 rounded-xl bg-ink/[0.04] px-3 py-2 text-xs">
                  <span className="mr-auto">
                    For <span className="font-medium text-ink">{f.meant_for}</span>. Is that you?
                  </span>
                  <button type="button" disabled={!!busy} onClick={() => sender(f.id, { action: "for", mine: true })} className="rounded-full bg-ink px-3 py-1 font-medium text-paper disabled:opacity-50">
                    {busy === `for:${f.id}` ? "Saving…" : "Yes, that’s me"}
                  </button>
                  <button type="button" disabled={!!busy} onClick={() => sender(f.id, { action: "for", mine: false })} className="rounded-full border border-line px-3 py-1 hover:border-ink/40 disabled:opacity-50">
                    No
                  </button>
                </div>
              )}
              {f.batch && (
                <p className="mt-1 text-xs text-muted">
                  Alike requests go on one to-do: <span className="font-medium text-ink">{f.batch}</span>, a step each.
                </p>
              )}
              {/* The email itself, highlighted: its subject and the words that asked. */}
              {(f.subject || f.quote) && (
                <div className="mt-2 rounded-xl border-l-[3px] border-accent bg-accent/10 px-3 py-2 text-xs">
                  {f.subject && <p className="break-words font-medium text-ink">{f.subject}</p>}
                  {f.quote && <p className={`break-words italic text-ink/80 ${f.subject ? "mt-0.5" : ""}`}>“{f.quote}”</p>}
                </div>
              )}
              {/* The email's links, to open straight from here; the address shows where each one goes. */}
              {!!f.links?.length && (
                <ul className="mt-2 flex flex-wrap gap-1.5" aria-label="Links in the email">
                  {f.links.map((u) => (
                    <li key={u} className="min-w-0 max-w-full">
                      <a href={u} target="_blank" rel="noopener noreferrer" className="flex min-w-0 items-center gap-1.5 rounded-full border border-line bg-surface px-2.5 py-1 text-xs hover:border-ink/40">
                        <svg aria-hidden="true" viewBox="0 0 24 24" className="size-3.5 shrink-0 text-muted" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                          <path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71" />
                          <path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71" />
                        </svg>
                        <span className="truncate">{linkText(u)}</span>
                      </a>
                    </li>
                  ))}
                </ul>
              )}
              <p className="mt-2 flex gap-3 text-xs">
                {!asked && (
                  <button type="button" aria-expanded={choose} onClick={flip} className="chip text-accent">
                    {choose ? "Keep Almanac's time" : f.end_at ? "Change time" : "Change date"}
                  </button>
                )}
              </p>
              {choose && (
                <div className="mt-2 rounded-xl bg-ink/[0.04] p-2.5">
                  <p className="text-xs text-muted">
                    {asked ? "The email doesn’t say when. Pick a time (Almanac suggested a free one):" : f.end_at ? "Your own time (it keeps its length):" : "Complete by:"}
                  </p>
                  <div className="mt-1.5 grid grid-cols-[1fr_auto] gap-2">
                    <input
                      type="date"
                      aria-label={`Day for ${f.title}`}
                      value={pick.date}
                      min={localParts(new Date().toISOString()).date}
                      onChange={(e) => e.target.value && setPicked({ ...picked, [f.id]: { ...pick, date: e.target.value } })}
                      className="min-w-0 rounded-lg border border-line bg-surface px-2 py-1.5 text-xs"
                    />
                    <TimeWheel aria-label={`Time for ${f.title}`} value={pick.time} onChange={(time) => setPicked({ ...picked, [f.id]: { ...pick, time } })} className="rounded-lg border border-line bg-surface px-2 py-1.5 text-xs" />
                  </div>
                </div>
              )}
              {f.end_at && (
                <label className="mt-2 flex items-start gap-2 text-xs">
                  <input
                    type="checkbox"
                    checked={!noInvite.has(f.id)}
                    onChange={(e) => {
                      const next = new Set(noInvite);
                      if (e.target.checked) next.delete(f.id);
                      else next.add(f.id);
                      setNoInvite(next);
                    }}
                    className="mt-0.5 accent-[var(--accent)]"
                  />
                  <span>
                    Invite {f.sender}: Google emails them the invite{f.sender_email ? ` (${f.sender_email})` : ""}
                  </span>
                </label>
              )}
              <div className="mt-2 flex gap-1.5">
                <button type="button" disabled={!!busy} onClick={() => answer(f.id, "add", start?.toISOString(), !!f.end_at && !noInvite.has(f.id))} className="rounded-full bg-ink px-3 py-1 text-xs font-medium text-paper disabled:opacity-50">
                  {busy === f.id ? "Adding…" : "Add"}
                </button>
                <button type="button" disabled={!!busy} onClick={() => answer(f.id, "dismiss")} className="rounded-full border border-line px-3 py-1 text-xs hover:border-ink/40 disabled:opacity-50">
                  Not now
                </button>
                {/* Already did it: the card goes, nothing is added. */}
                <button type="button" disabled={!!busy} onClick={() => answer(f.id, "done")} className="rounded-full border border-line px-3 py-1 text-xs hover:border-ink/40 disabled:opacity-50">
                  Done
                </button>
                {/* Undone in Settings → Read my email. */}
                {f.sender_email && (
                  <button type="button" disabled={!!busy} onClick={() => sender(f.id, { action: "mute" })} title={`Don't read mail from ${f.sender_email} any more. Undo in Settings.`} className="chip ml-auto py-1 text-accent">
                    {busy === `mute:${f.id}` ? "Stopping…" : "Stop this sender"}
                  </button>
                )}
              </div>
              </div>
            </motion.li>
            );
          })}
        </AnimatePresence>
      </ul>
      {error && (
        <p role="alert" className="mt-2 text-xs text-accent">
          {error}
        </p>
      )}
    </motion.section>
  );
}

// "Skipped · N": the cards you answered Not now that are still to come (kept 30 days), folded away. Bring back puts
// one back in the list above, where Add, Change and Invite work as before. waiting: how many are in that list, so
// this refreshes after a Not now; onChange: after Bring back.
export function SkippedFinds({ version, waiting, onChange }: { version: number; waiting: number | null; onChange: () => void }) {
  const [list, setList] = useState<Find[] | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  useEffect(() => {
    fetch("/api/mail?skipped=1")
      .then((r) => (r.ok ? r.json() : null))
      .then((l: Find[] | null) => l && setList(l))
      .catch(() => {});
  }, [version, waiting]);

  async function restore(id: string) {
    setBusy(id);
    try {
      const r = await fetch("/api/mail", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id, action: "restore" }) });
      if (r.ok) onChange();
    } finally {
      setBusy(null);
    }
  }

  if (!list?.length) return null;
  return (
    <details className="group rounded-2xl border border-line bg-surface p-4">
      <summary className="cursor-pointer list-none font-mono text-[10px] uppercase tracking-[0.25em] text-muted hover:text-ink">
        <span className="inline-block transition-transform group-open:rotate-90">›</span> Skipped · {list.length}
      </summary>
      <ul className="mt-3 space-y-3">
        {list.map((f) => (
          <li key={f.id} className="flex items-start gap-3 text-sm">
            <div className="min-w-0 flex-1">
              <p className="break-words font-medium leading-snug">{f.title}</p>
              <p className="mt-0.5 break-words text-xs text-muted">
                {when(f)} · from {f.sender}
              </p>
            </div>
            <button type="button" disabled={!!busy} onClick={() => restore(f.id)} className="shrink-0 rounded-full border border-line px-3 py-1 text-xs hover:border-ink/40 disabled:opacity-50">
              {busy === f.id ? "Bringing back…" : "Bring back"}
            </button>
          </li>
        ))}
      </ul>
    </details>
  );
}

// "Waiting for your reply": emails to you that ask something and you haven't answered for a day; "Waiting for a
// reply": emails you sent that asked something and have had no answer for 3 days (checked every few hours,
// lib/follow-up.ts). Each shows who it's from or to (in a box, as on Found in your email) and Gmail's preview of it.
// Reply / Follow up opens the conversation in Gmail; No need takes it off the list.
type Waiting = { id: string; thread_id: string; account_email: string; to_name: string; to_email: string; subject: string; snippet: string | null; sent_at: string; days: number; owed: boolean; role?: string | null };
const WAIT_LISTS = [
  { owed: true, id: "owed-title", title: "Waiting for your reply", hint: "Emails to you that asked something, not answered yet.", who: "From", act: "Reply", box: "all" },
  { owed: false, id: "waiting-title", title: "Waiting for a reply", hint: "Emails you sent that asked something, with no answer yet.", who: "To", act: "Follow up", box: "sent" },
];
// What it's about: the subject without "Re:" / "Fwd:", and without your own address tacked on the end (some automatic
// emails add it; which inbox it came to shows on its own line).
const topic = (subject: string, inbox: string) => {
  const t = subject.replace(/^(\s*(re|fwd?|aw)\s*:)+\s*/i, "").trim();
  const end = t.toLowerCase().lastIndexOf(inbox.toLowerCase());
  return end > 0 && end + inbox.length === t.length ? t.slice(0, end).replace(/[\s—–-]+$/, "") : t;
};
export function WaitingReplies({ version }: { version: number }) {
  const [list, setList] = useState<Waiting[] | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const computer = useSyncExternalStore(noChanges, onComputer, () => false);

  useEffect(() => {
    fetch("/api/mail?waiting=1")
      .then((r) => (r.ok ? r.json() : null))
      .then((l: Waiting[] | null) => l && setList(l))
      .catch(() => {});
  }, [version]);

  async function drop(id: string) {
    setBusy(id);
    try {
      const r = await fetch("/api/mail", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id, action: "unwait" }) });
      if (r.ok) setList(await r.json());
    } finally {
      setBusy(null);
    }
  }

  // Both lists always show once read (empty ones say so), so the Email page's right column is never blank.
  if (!list) return null;
  return WAIT_LISTS.map((l) => {
    const rows = list.filter((w) => w.owed === l.owed);
    return (
    <section key={l.id} aria-labelledby={l.id} className="rounded-2xl border border-line bg-surface p-4">
      <h2 id={l.id} className="font-serif text-xl">
        {l.title}
      </h2>
      <p className="mt-0.5 text-xs text-muted">{l.hint}</p>
      {!rows.length && <p className="mt-3 text-sm text-muted">Nothing right now.</p>}
      <ul className="mt-3 space-y-3 empty:hidden">
        <AnimatePresence initial={false}>
          {rows.map((w) => (
            <motion.li key={w.id} layout initial={{ opacity: 0, height: 0 }} animate={{ opacity: 1, height: "auto" }} exit={{ opacity: 0, height: 0 }} className={`overflow-hidden rounded-2xl border bg-paper text-sm shadow-sm ${w.role ? "border-accent/60" : "border-line"}`}>
              {/* Each email in a box of its own (edged in accent when they're someone you marked important): who, which of
                  your inboxes, what it's about, its first words. The padding is inside so it folds away with the box. */}
              <div className="p-4">
                <div className="flex items-start gap-2.5">
                  <span aria-hidden className="grid size-8 shrink-0 place-items-center rounded-full bg-accent/15 text-xs font-semibold text-ink">
                    {(w.to_name || w.to_email).trim().charAt(0).toUpperCase() || "?"}
                  </span>
                  <div className="min-w-0 flex-1">
                    <p className="flex items-baseline gap-2">
                      <span className="min-w-0 flex-1 break-words font-medium text-ink">
                        <span className="font-normal text-muted">{l.who} </span>
                        {w.to_name || w.to_email}
                        {w.role && <span className="ml-1.5 rounded-full bg-accent/15 px-2 py-0.5 text-[11px] font-medium">{w.role}</span>}
                      </span>
                      <span className="shrink-0 text-xs text-muted">{w.days === 1 ? "yesterday" : `${w.days} days ago`}</span>
                    </p>
                    {/* Their address, then your inbox, a line each so every card has the same shape. The address writes to them
                        straight away, about the same subject (as on Found in your email). */}
                    <div className="text-xs text-muted">
                      {w.to_email && w.to_name && w.to_name.toLowerCase() !== w.to_email && (
                        <>
                          <a href={replyLink({ subject: w.subject, inbox: w.account_email }, w.to_email, computer)} target={computer ? "_blank" : undefined} rel="noopener noreferrer" className="block truncate hover:text-ink hover:underline">
                            {w.to_email}
                          </a>
                        </>
                      )}
                      <p className="truncate">
                        {l.owed ? "to" : "from"} your <span className="text-ink/80">{w.account_email}</span>
                      </p>
                    </div>
                  </div>
                </div>
                <p className="mt-3 break-words font-medium leading-snug">{topic(w.subject, w.account_email) || "(no subject)"}</p>
                {w.snippet && <p className="mt-1 line-clamp-2 break-words border-l-2 border-accent/60 pl-2.5 text-xs text-muted">{w.snippet}</p>}
                <div className="mt-2 flex gap-1.5">
                  <a
                    href={`https://mail.google.com/mail/u/${encodeURIComponent(w.account_email)}/#${l.box}/${w.thread_id}`}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="rounded-full bg-ink px-3 py-1 text-xs font-medium text-paper hover:opacity-90"
                  >
                    {l.act}
                  </a>
                  <button type="button" disabled={!!busy} onClick={() => drop(w.id)} className="rounded-full border border-line px-3 py-1 text-xs hover:border-ink/40 disabled:opacity-50">
                    {busy === w.id ? "…" : "No need"}
                  </button>
                </div>
              </div>
            </motion.li>
          ))}
        </AnimatePresence>
      </ul>
    </section>
    );
  });
}

// Settings → Planning: "Read my email". gmail: Google has allowed reading it; on: switched on.
// gmail: at least one connected account lets Almanac read its Gmail. With more than one account, each is listed:
// read, or Allow (Google asks for that account's Gmail).
export function MailSetting({ gmail, on: initial, remind: remindAt, onChange, accounts }: { gmail: boolean; on: boolean; remind: TaskRemind; onChange: (m: Partial<MailState>) => void; accounts: Account[] }) {
  const [on, setOn] = useState(initial);
  const [error, setError] = useState(false);
  const active = gmail && on;
  function turn(next: boolean) {
    setError(false);
    setOn(next);
    setMailOn(next).then(
      () => onChange({ on: next }),
      () => {
        setOn(!next);
        setError(true);
      },
    );
  }
  return (
    <div className="mt-3 text-sm">
      <p className="flex items-center gap-2">
        <span className={`size-2 rounded-full ${active ? "bg-[var(--cat-2)]" : "bg-muted"}`} aria-hidden />
        {active ? "On: new emails are read within a minute of arriving" : "Off"}
      </p>
      <p className="mt-2 text-xs text-muted">
        Almanac&rsquo;s AI reads new emails in your inbox (not Promotions or Social), from people or systems, and spots meetings, calls, deadlines and requests (&ldquo;call me
        tomorrow at 4&rdquo;, &ldquo;submit this by Friday&rdquo;, &ldquo;please review the draft&rdquo;). Requests and deadlines become
        to-dos with who sent them and a link to the email; a request with no deadline is due the next day (you can change it before Add). With Ask me
        first, they wait for you to press Add; with Automatic, they go straight onto your calendar. It never invites or replies to anyone. Email text goes to the AI service to be read and
        isn&rsquo;t saved; only what&rsquo;s found is kept, for 30 days.
      </p>
      {accounts.length > 1 && (
        <ul className="mt-3 divide-y divide-line rounded-2xl border border-line bg-surface">
          {accounts.map((a) => (
            <li key={a.id} className="flex items-center gap-3 px-4 py-2.5">
              <span className="min-w-0 flex-1 truncate">{a.email}</span>
              {a.broken ? (
                <span className="shrink-0 text-xs text-accent">Reconnect in Account</span>
              ) : a.gmail ? (
                <span className="shrink-0 text-xs text-muted">{active ? "Read" : "Allowed"}</span>
              ) : a.main ? (
                <GoogleSignIn gmail className="shrink-0">
                  <button type="submit" className="rounded-full border border-line px-3 py-1 text-xs hover:border-ink/40">
                    Allow
                  </button>
                </GoogleSignIn>
              ) : (
                <button type="button" onClick={() => startLink(true).catch(() => setError(true))} className="shrink-0 rounded-full border border-line px-3 py-1 text-xs hover:border-ink/40">
                  Allow
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
      {active ? (
        <button type="button" onClick={() => turn(false)} className="mt-3 rounded-full border border-line px-4 py-2 text-sm hover:border-ink/40">
          Turn off
        </button>
      ) : gmail ? (
        <button type="button" onClick={() => turn(true)} className="mt-3 rounded-full bg-ink px-4 py-2 text-sm font-medium text-paper">
          Turn on
        </button>
      ) : (
        // Google asks to allow Almanac to read Gmail, then comes back here.
        <GoogleSignIn gmail className="mt-3">
          <button type="submit" className="rounded-full bg-ink px-4 py-2 text-sm font-medium text-paper">
            Connect Gmail
          </button>
        </GoogleSignIn>
      )}
      {active && <RemindSetting initial={remindAt} onSaved={(remind) => onChange({ remind })} />}
      {error && <p className="mt-2 text-xs text-accent">Couldn&apos;t save. Try again.</p>}
      {gmail && <OlderMail />}
      {gmail && <MutedSenders />}
    </div>
  );
}

// "Remind me of email to-dos": a preset, or Custom for your own list times, how often to ask "Finished?" from the
// due day, and the hours those check-ins may come in. Saved on every change.
function RemindSetting({ initial, onSaved }: { initial: TaskRemind; onSaved: (r: TaskRemind) => void }) {
  const [r, setR] = useState(initial);
  const [error, setError] = useState(false);
  function save(next: TaskRemind) {
    const before = r;
    setError(false);
    setR(next);
    setTaskRemind(next).then(
      () => onSaved(next),
      () => {
        setR(before);
        setError(true);
      },
    );
  }
  const pick = (mode: RemindMode) => save(mode === "custom" ? { ...r, mode } : { mode, ...PRESETS[mode] });
  const small = "rounded-md border border-line bg-paper px-1.5 py-0.5";
  return (
    <div className="mt-4">
      <p className="font-medium">Remind me of email to-dos</p>
      <Select aria-label="How often email to-dos remind you" value={r.mode} onChange={(v) => pick(v as RemindMode)} options={REMIND_CHOICES} fit className="mt-1.5 w-full rounded-lg border border-line bg-paper px-2.5 py-1.5 text-left text-sm" />
      {r.mode === "custom" && (
        <div className="mt-2 space-y-3 rounded-xl bg-ink/[0.04] p-3 text-xs">
          <div>
            <p>A list of what&rsquo;s still to do at</p>
            <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
              {r.lists.map((h) => (
                <button key={h} type="button" onClick={() => save({ ...r, lists: r.lists.filter((x) => x !== h) })} aria-label={`Remove the ${hourLabel(h)} list`} className="rounded-full border border-line bg-surface px-2.5 py-1 hover:border-ink/40">
                  {hourLabel(h)} <span aria-hidden>×</span>
                </button>
              ))}
              {r.lists.length < MAX_LISTS && (
                <Select
                  aria-label="Add a list time"
                  value=""
                  placeholder={r.lists.length ? "+ Add a time" : "+ Add a time (none yet)"}
                  options={HOURS.filter((h) => h < 24 && !r.lists.includes(h)).map((h) => [String(h), hourLabel(h)])}
                  onChange={(v) => save({ ...r, lists: [...r.lists, +v].sort((a, b) => a - b) })}
                  className="rounded-full border border-dashed border-line px-2.5 py-1 hover:border-ink/40"
                />
              )}
            </div>
          </div>
          <div>
            <span>&ldquo;Finished?&rdquo; for each one from its due day: </span>
            <Select aria-label="How often to ask if it is finished" value={String(r.every)} onChange={(v) => save({ ...r, every: +v })} options={EVERY_CHOICES.map((e) => [String(e), e ? `every ${e} hour${e === 1 ? "" : "s"}` : "never"])} className={small} />
          </div>
          {r.every > 0 && (
            <div>
              <span>Only between </span>
              <Select aria-label="Check-ins from" value={String(r.from)} onChange={(v) => save({ ...r, from: +v })} options={HOURS.filter((h) => h < r.to).map((h) => [String(h), hourLabel(h)])} className={small} />
              <span> and </span>
              <Select aria-label="Check-ins until" value={String(r.to)} onChange={(v) => save({ ...r, to: +v })} options={HOURS.filter((h) => h > r.from).map((h) => [String(h), hourLabel(h)])} className={small} />
            </div>
          )}
        </div>
      )}
      <p className="mt-1 text-xs text-muted">
        {r.every > 0
          ? `Check-ins stop when you tick it done, and only come between ${hourLabel(r.from)} and ${hourLabel(r.to)}.`
          : r.lists.length
            ? "A list comes only when something is still to do."
            : "No reminders. Email to-dos still show in your to-do list and Priorities."}
      </p>
      {error && <p className="mt-1 text-xs text-accent">Couldn&apos;t save. Try again.</p>}
    </div>
  );
}

// "Senders you stopped" (Stop this sender, on an email card): Read again takes one back. Shown only when there are any.
function MutedSenders() {
  const [list, setList] = useState<{ email: string; name: string }[]>([]);
  const [error, setError] = useState(false);
  useEffect(() => {
    fetch("/api/mail?muted=1")
      .then((r) => (r.ok ? r.json() : []))
      .then((d) => Array.isArray(d) && setList(d), () => {});
  }, []);
  async function unmute(email: string) {
    setError(false);
    const r = await fetch("/api/mail", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "unmute", email }) }).catch(() => null);
    const d = await r?.json().catch(() => null);
    if (Array.isArray(d)) setList(d);
    else setError(true);
  }
  if (!list.length) return null;
  return (
    <div className="mt-5 border-t border-line pt-4">
      <p className="font-medium">Senders you stopped</p>
      <p className="mt-1 text-xs text-muted">Their emails aren&rsquo;t read for meetings, deadlines and requests. Read again brings new ones back.</p>
      <ul className="mt-3 divide-y divide-line rounded-2xl border border-line bg-surface">
        {list.map((p) => (
          <li key={p.email} className="flex items-center gap-3 px-4 py-2.5">
            <span className="min-w-0 flex-1 truncate" title={p.email}>
              {p.name && p.name !== p.email ? `${p.name} · ` : ""}
              <span className="text-muted">{p.email}</span>
            </span>
            <button type="button" onClick={() => unmute(p.email)} className="shrink-0 rounded-full border border-line px-3 py-1 text-xs hover:border-ink/40">
              Read again
            </button>
          </li>
        ))}
      </ul>
      {error && <p className="mt-1 text-xs text-accent">Couldn&apos;t save. Try again.</p>}
    </div>
  );
}

// "Read older emails": new here, read your latest 30 emails once for what's still to come. A page at a time (each
// call reads one page), until the server says there's no more. The free AI takes only so much a minute: when it's
// full, wait as long as it says and ask for the same page again. Cancel stops it (what's read so far stays read).
function OlderMail() {
  const [state, setState] = useState<{ busy: boolean; pages: number; found: number; done: boolean; waiting?: boolean; stopped?: boolean; error?: string }>({ busy: false, pages: 0, found: 0, done: false });
  const stop = useRef<AbortController | null>(null);
  async function run() {
    const c = (stop.current = new AbortController());
    setState({ busy: true, pages: 0, found: 0, done: false });
    let at: object | null = {};
    let found = 0;
    let pages = 0;
    let waits = 0;
    try {
      while (at) {
        const r: Response = await fetch("/api/mail/older", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(at), signal: c.signal });
        const j: { found: number; next: object | null; error?: string; wait?: number } = await r.json().catch(() => ({}));
        if (r.status === 429 && j.error === "busy" && waits++ < 8) {
          setState({ busy: true, pages, found, done: false, waiting: true });
          await new Promise((ok, no) => {
            const t = setTimeout(ok, Math.min(j.wait ?? 20, 60) * 1000);
            c.signal.addEventListener("abort", () => (clearTimeout(t), no(c.signal.reason)), { once: true });
          });
          continue;
        }
        waits = 0;
        if (!r.ok) throw new Error(j.error === "busy" ? "The AI is busy right now. Try again in a few minutes." : j.error === "reauth" || j.error === "gmail" ? "Allow Gmail again above, then try again." : (j.error ?? "Couldn't read your email. Try again."));
        found += j.found;
        pages += 1;
        at = j.next;
        setState({ busy: !!at, pages, found, done: !at });
      }
    } catch (e) {
      setState({ busy: false, pages, found, done: false, ...(c.signal.aborted ? { stopped: true } : { error: (e as Error).message }) });
    }
  }
  const { busy, pages, found, done, waiting, stopped, error } = state;
  return (
    <div className="mt-5 border-t border-line pt-4">
      <p className="font-medium">Read older emails</p>
      <p className="mt-1 text-xs text-muted">
        New here? Read your latest 30 emails in your inbox (not Promotions or Social) once, to find meetings, calls and deadlines that are still to come, with their links.
      </p>
      <div className="mt-3 flex flex-wrap items-center gap-2">
        <button type="button" onClick={run} disabled={busy} className="rounded-full border border-line px-4 py-2 text-sm hover:border-ink/40 disabled:opacity-60">
          {busy ? (waiting ? "Waiting a moment for the AI…" : `Reading… ${Math.min(pages * 8, 30)} emails so far`) : done ? "Read them again" : "Read older emails"}
        </button>
        {busy && (
          <button type="button" onClick={() => stop.current?.abort()} className="rounded-full border border-line px-4 py-2 text-sm text-accent hover:border-ink/40">
            Cancel
          </button>
        )}
      </div>
      <p role="status" className="mt-2 text-xs">
        {done && (found ? `Done: found ${found}. With Ask me first they're waiting in Email; with Automatic they're on your calendar.` : "Done: nothing still to come in your latest emails.")}
        {stopped && (found ? `Stopped. Found ${found} before that.` : "Stopped.")}
        {error && <span className="text-accent">{error}</span>}
      </p>
    </div>
  );
}
