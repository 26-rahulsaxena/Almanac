"use client";
import { AnimatePresence, motion } from "motion/react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { EASE, TURN } from "./fold";

// One way to filter a list (Priorities, Found in your email): each facet gives a card's value ("Today", "Priya
// Sharma · HOD"), or several ("Has links", "Needs a time"); one value per facet can be picked, and a card shows when
// it has every picked value.
export type Facet<T> = { key: string; label: string; of: (x: T) => string | string[] | undefined; order?: string[] };
const valuesOf = <T,>(f: Facet<T>, x: T) => [f.of(x) ?? []].flat();

// When something is, by this device's calendar days: overdue counts as today.
export const WHEN = ["Today", "Tomorrow", "Next 7 days", "Later"];
export function whenOf(iso: string, now: Date) {
  const day = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const days = Math.round((day(new Date(iso)) - day(now)) / 86_400_000);
  return WHEN[days <= 0 ? 0 : days === 1 ? 1 : days < 7 ? 2 : 3];
}

export function useFilters<T>(items: T[] | null | undefined, facets: Facet<T>[]) {
  const [pick, setPick] = useState<Record<string, string>>({});
  // Each facet's values with how many cards have them, in its order; facets no card has a value for are left out.
  const groups = facets
    .map((f) => {
      const counts = new Map<string, number>();
      for (const x of items ?? []) {
        for (const v of valuesOf(f, x)) counts.set(v, (counts.get(v) ?? 0) + 1);
      }
      const ids = f.order ? f.order.filter((v) => counts.has(v)) : [...counts.keys()].sort();
      return { ...f, options: ids.map((v) => ({ value: v, count: counts.get(v)! })) };
    })
    .filter((g) => g.options.length);
  // Picks still on offer (a value can go when its cards do).
  const active = groups.flatMap((g) => (g.options.some((o) => o.value === pick[g.key]) ? [{ key: g.key, label: g.label, value: pick[g.key] }] : []));
  const matches = (x: T) => active.every((a) => valuesOf(groups.find((g) => g.key === a.key)!, x).includes(a.value));
  const set = (key: string, value: string | null) =>
    setPick((p) => {
      const n = { ...p };
      if (value === null || n[key] === value) delete n[key];
      else n[key] = value;
      return n;
    });
  return { groups, active, matches, set, clear: () => setPick({}) };
}

export const chip = (on: boolean) =>
  `inline-flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border px-3 text-xs transition-colors ${on ? "border-ink bg-ink text-paper" : "border-line hover:border-ink/40"}`;

const Chevron = ({ up }: { up: boolean }) => (
  <svg aria-hidden="true" viewBox="0 0 12 12" className={`size-2.5 ${TURN} ${up ? "rotate-180" : ""}`}>
    <path d="M2.5 4.5 6 8l3.5-3.5" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);

// One line of chips, one per facet ("When ▾"); tapping one opens its choices in a small menu over the list, and
// picking one closes it, so the list never moves down. A picked facet reads "When: Today", with × to take it off.
// before: chips of your own at the start of the same scrolling row.
export function FilterBar<T>({ filters, id, before }: { filters: ReturnType<typeof useFilters<T>>; id: string; before?: ReactNode }) {
  const [open, setOpen] = useState<{ key: string; left: number } | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const { groups, active, set, clear } = filters;

  // Closes on a tap outside, Escape (back to its chip), or when the row scrolls away under it.
  useEffect(() => {
    if (!open) return;
    const away = (e: PointerEvent) => !box.current?.contains(e.target as Node) && setOpen(null);
    const esc = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      setOpen(null);
      document.getElementById(`${id}-${open.key}`)?.focus();
    };
    document.addEventListener("pointerdown", away);
    document.addEventListener("keydown", esc);
    return () => {
      document.removeEventListener("pointerdown", away);
      document.removeEventListener("keydown", esc);
    };
  }, [open, id]);

  if (!groups.length && !before) return null;
  const toggle = (key: string, el: HTMLElement) => {
    if (open?.key === key) return setOpen(null);
    const width = box.current!.clientWidth;
    // Under its chip, kept inside the bar (the menu is 11rem wide).
    const left = el.getBoundingClientRect().left - box.current!.getBoundingClientRect().left;
    setOpen({ key, left: Math.max(0, Math.min(left, width - 176)) });
  };
  const g = groups.find((x) => x.key === open?.key);
  const picked = (key: string) => active.find((a) => a.key === key)?.value;

  return (
    <div ref={box} className="relative">
      <div onScroll={() => setOpen(null)} className="-mx-1 flex gap-1.5 overflow-x-auto px-1">
        {before}
        {/* Picked ones first, so a long "Show only: Has links ×" is never scrolled out of sight. */}
        {[...groups.filter((x) => picked(x.key)), ...groups.filter((x) => !picked(x.key))].map((x) => {
          const v = picked(x.key);
          const menu = (
            <button
              id={`${id}-${x.key}`}
              type="button"
              aria-haspopup="menu"
              aria-expanded={open?.key === x.key}
              aria-controls={open?.key === x.key ? id : undefined}
              onClick={(e) => toggle(x.key, e.currentTarget.parentElement!)}
              className={v ? "inline-flex h-8 items-center gap-1.5 pl-3 pr-1" : chip(false)}
            >
              {v ? `${x.label}: ${v}` : x.label}
              <Chevron up={open?.key === x.key} />
            </button>
          );
          return v ? (
            <span key={x.key} className={`${chip(true)} gap-0 px-0`}>
              {menu}
              <button type="button" onClick={() => set(x.key, null)} aria-label={`Remove filter ${x.label}: ${v}`} className="grid h-8 place-items-center pl-1 pr-3 opacity-80 hover:opacity-100">
                ×
              </button>
            </span>
          ) : (
            <span key={x.key}>{menu}</span>
          );
        })}
        {active.length > 1 && (
          <button type="button" onClick={clear} className="chip h-8 shrink-0 px-3 text-muted hover:text-ink">
            Clear all
          </button>
        )}
      </div>
      <AnimatePresence>
        {g && open && (
          <motion.div
            key={g.key}
            id={id}
            role="menu"
            aria-label={g.label}
            initial={{ opacity: 0, y: -4, scale: 0.98 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: -4, scale: 0.98 }}
            transition={{ duration: 0.18, ease: EASE }}
            style={{ left: open.left }}
            className="absolute top-full z-30 mt-1.5 w-44 origin-top-left overflow-hidden rounded-2xl border border-line bg-surface py-1 shadow-xl"
          >
            {[{ value: "", count: 0 }, ...g.options].map((o) => {
              const on = (picked(g.key) ?? "") === o.value;
              return (
                <button
                  key={o.value || "all"}
                  type="button"
                  role="menuitemradio"
                  aria-checked={on}
                  onClick={() => {
                    if (!on) set(g.key, o.value || null);
                    box.current?.firstElementChild?.scrollTo({ left: 0, behavior: "smooth" });
                    setOpen(null);
                  }}
                  className={`flex min-h-10 w-full items-center gap-2 px-3 text-left text-sm hover:bg-ink/5 ${on ? "font-medium" : ""}`}
                >
                  <span className="w-3 shrink-0 text-accent" aria-hidden>
                    {on ? "✓" : ""}
                  </span>
                  <span className="min-w-0 flex-1 truncate">{o.value || "All"}</span>
                  {o.value && <span className="tabular-nums text-xs text-muted">{o.count}</span>}
                </button>
              );
            })}
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
