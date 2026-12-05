"use client";
import { useEffect, useRef, useState } from "react";
import type { Important, Suggestion } from "@/lib/people";
import { Fold, TURN } from "./fold";

// Samples, one tap each; any other role can be typed.
const ROLES = ["HOD", "Dean", "Principal", "Director", "Registrar", "Manager", "Client", "Industry contact"];
const chip = (on: boolean) => `rounded-full border px-2.5 py-1 text-xs transition ${on ? "border-accent bg-accent/15 font-medium text-ink" : "border-line text-muted hover:border-ink/40 hover:text-ink"}`;

// Settings → Planning: people you mark important (with a role) rank higher: their email requests and meetings with
// them go one level up in Priorities, and their emails come first in Email. Scan my email suggests who to mark
// from who you deal with most (Gmail's headers only, no AI); picking one fills the form, where you choose the role.
// The form comes first; the people already marked sit in a fold below it.
export function ImportantPeople({ gmail }: { gmail: boolean }) {
  const [list, setList] = useState<Important[] | null>(null);
  const [form, setForm] = useState({ email: "", name: "", role: "" });
  const [found, setFound] = useState<Suggestion[] | null>(null);
  const [busy, setBusy] = useState<"save" | "scan" | string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const formRef = useRef<HTMLFormElement>(null);
  const [showList, setShowList] = useState(false); // the list folds; adding someone comes first

  useEffect(() => {
    fetch("/api/people")
      .then((r) => (r.ok ? r.json() : null))
      .then((l: Important[] | null) => l && setList(l))
      .catch(() => {});
  }, []);

  async function post(body: object, what: string) {
    setBusy(what);
    setError(null);
    try {
      const r = await fetch("/api/people", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      const data = await r.json().catch(() => null);
      if (!r.ok) {
        setError(data?.error === "reauth" ? "Google needs you to sign in again." : (data?.error ?? "Something went wrong. Try again."));
        return null;
      }
      return data;
    } finally {
      setBusy(null);
    }
  }

  async function save(e: React.FormEvent) {
    e.preventDefault();
    const l = await post({ action: "mark", ...form }, "save");
    if (!l) return;
    setList(l);
    setFound((f) => f && f.filter((s) => s.email !== form.email.trim().toLowerCase()));
    setForm({ email: "", name: "", role: "" });
  }

  return (
    <div className="mt-2 space-y-4 text-sm">
      <p className="text-xs text-muted">Their email requests and meetings with them rank one level higher in Priorities, and their emails come first in Email.</p>

      <form ref={formRef} onSubmit={save} className="space-y-2.5 rounded-2xl border border-line bg-surface p-3">
        <div className="grid gap-2 sm:grid-cols-2">
          <label className="text-xs text-muted">
            Email address
            <input type="email" required value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} placeholder="hod.cse@college.edu" className="mt-1 w-full rounded-lg border border-line bg-paper px-2 py-1.5 text-sm text-ink" />
          </label>
          <label className="text-xs text-muted">
            Name (optional)
            <input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="Dr. Mehta" className="mt-1 w-full rounded-lg border border-line bg-paper px-2 py-1.5 text-sm text-ink" />
          </label>
        </div>
        <fieldset>
          <legend className="text-xs text-muted">Role</legend>
          <div className="mt-1 flex flex-wrap gap-1.5">
            {ROLES.map((r) => (
              <button key={r} type="button" aria-pressed={form.role === r} onClick={() => setForm({ ...form, role: r })} className={chip(form.role === r)}>
                {r}
              </button>
            ))}
          </div>
          <input
            aria-label="Or type your own role"
            value={ROLES.includes(form.role) ? "" : form.role}
            onChange={(e) => setForm({ ...form, role: e.target.value })}
            maxLength={40}
            placeholder="Or type your own: Placement head, Mentor…"
            className="mt-2 w-full rounded-lg border border-line bg-paper px-2 py-1.5 text-sm"
          />
        </fieldset>
        <button type="submit" disabled={!!busy || !form.email.trim() || !form.role.trim()} className="rounded-full bg-ink px-4 py-1.5 text-xs font-medium text-paper disabled:opacity-50">
          {busy === "save" ? "Saving…" : "Mark important"}
        </button>
      </form>

      {list?.length === 0 && <p className="text-xs text-muted">No one yet. Add someone above, or scan your email for who you deal with most.</p>}
      {!!list?.length && (
        <div className="rounded-xl border border-line">
          <button type="button" onClick={() => setShowList(!showList)} aria-expanded={showList} className="flex h-9 w-full items-center gap-2 rounded-xl px-3 text-left text-sm transition-colors hover:bg-ink/5">
            <svg aria-hidden="true" viewBox="0 0 12 12" className={`h-3 w-3 shrink-0 text-muted ${TURN} ${showList ? "" : "-rotate-90"}`}>
              <path d="M2.5 4.5 6 8l3.5-3.5" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
            <span className="font-medium">Marked important</span>
            <span className="ml-auto rounded-full bg-ink/5 px-2 py-0.5 text-[11px] tabular-nums">{list.length}</span>
          </button>
          <Fold open={showList}>
            <ul className="space-y-2 border-t border-line p-3">
              {list.map((p) => (
                <li key={p.email} className="flex items-center gap-3 rounded-xl border border-line bg-surface px-3 py-2">
                  <div className="min-w-0 flex-1">
                    <p className="truncate font-medium">
                      {p.name || p.email} <span className="ml-1 rounded-full bg-accent/15 px-2 py-0.5 text-[11px] font-medium">{p.role}</span>
                    </p>
                    {p.name && <p className="truncate text-xs text-muted">{p.email}</p>}
                  </div>
                  <button
                    type="button"
                    disabled={!!busy}
                    onClick={async () => {
                      const l = await post({ action: "unmark", email: p.email }, p.email);
                      if (l) setList(l);
                    }}
                    aria-label={`Remove ${p.name || p.email} from important people`}
                    className="shrink-0 rounded-full border border-line px-3 py-1 text-xs hover:border-ink/40 disabled:opacity-50"
                  >
                    {busy === p.email ? "Removing…" : "Remove"}
                  </button>
                </li>
              ))}
            </ul>
          </Fold>
        </div>
      )}

      <div>
        <button
          type="button"
          disabled={!!busy || !gmail}
          onClick={async () => {
            const s = await post({ action: "scan" }, "scan");
            if (s) setFound(s);
          }}
          className="rounded-full border border-line px-4 py-1.5 text-xs hover:border-ink/40 disabled:opacity-50"
        >
          {busy === "scan" ? "Scanning your email…" : found ? "Scan again" : "Scan my email"}
        </button>
        <p className="mt-1 text-xs text-muted">
          {gmail ? "Looks at who wrote to you and who you wrote to in the last 90 days (names and addresses only, never the email text)." : "Allow Almanac to read your Gmail (Read my email, above) to scan it."}
        </p>
        {found && (
          <ul className="mt-3 space-y-2">
            {found.length === 0 && <li className="text-xs text-muted">No one new found.</li>}
            {found.map((s) => (
              <li key={s.email} className="flex items-center gap-3 rounded-xl border border-dashed border-line px-3 py-2">
                <div className="min-w-0 flex-1">
                  <p className="truncate font-medium">
                    {s.name || s.email}
                    {s.role && <span className="ml-1.5 text-xs font-normal text-accent">looks like {s.role}</span>}
                  </p>
                  <p className="truncate text-xs text-muted">
                    {s.name && `${s.email} · `}
                    {[s.received && `wrote to you ${s.received}×`, s.sent && `you wrote ${s.sent}×`, s.requests && `${s.requests} request${s.requests === 1 ? "" : "s"}`].filter(Boolean).join(" · ")}
                  </p>
                </div>
                <button type="button" onClick={() => {
                    setForm({ email: s.email, name: s.name, role: s.role ?? "" });
                    formRef.current?.scrollIntoView({ block: "nearest", behavior: "smooth" });
                  }} className="shrink-0 rounded-full border border-line px-3 py-1 text-xs hover:border-ink/40">
                  Choose
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
      {error && (
        <p role="alert" className="text-xs text-accent">
          {error}
        </p>
      )}
    </div>
  );
}
