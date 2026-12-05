"use client";
import { AnimatePresence, motion } from "motion/react";
import { useId, useState } from "react";

// The app's ease (calendar, agenda, Priorities) and a chevron that turns with it.
export const EASE = [0.22, 1, 0.36, 1] as const;
export const TURN = "transition-transform duration-300 ease-[cubic-bezier(0.22,1,0.36,1)]";

// Something that opens and closes in place: it grows to its height and fades in, and folds back the same way.
// Clips only while moving, so focus rings, shadows and dragged cards aren't cut off once it's open.
export function Fold({ open, id, children }: { open: boolean; id?: string; children: React.ReactNode }) {
  return (
    <AnimatePresence initial={false}>
      {open && (
        <motion.div
          id={id}
          initial={{ height: 0, opacity: 0, overflow: "hidden" }}
          animate={{ height: "auto", opacity: 1, transitionEnd: { overflow: "visible" } }}
          exit={{ height: 0, opacity: 0, overflow: "hidden" }}
          transition={{ duration: 0.3, ease: EASE }}
        >
          {children}
        </motion.div>
      )}
    </AnimatePresence>
  );
}

// A card on Home that folds shut from its header: a title, a count, and room for a button on the right (extra).
// Solid enough (bg-surface) to stand off the picture behind Home.
export function Box({ title, count, extra, id, children }: { title: string; count?: number; extra?: React.ReactNode; id?: string; children: React.ReactNode }) {
  const [open, setOpen] = useState(true);
  const body = useId();
  return (
    <section id={id} aria-label={title} className="scroll-mt-24 rounded-2xl border border-line bg-surface">
      <div className="flex items-center gap-1 pr-2">
        <h2 className="min-w-0 flex-1">
          <button
            type="button"
            onClick={() => setOpen(!open)}
            aria-expanded={open}
            aria-controls={body}
            className="flex h-11 w-full items-center gap-2 rounded-2xl px-4 text-left text-xs font-medium uppercase tracking-[0.12em] text-muted transition-colors hover:text-ink"
          >
            <svg aria-hidden="true" viewBox="0 0 12 12" className={`h-3 w-3 shrink-0 ${TURN} ${open ? "" : "-rotate-90"}`}>
              <path d="M2.5 4.5 6 8l3.5-3.5" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
            {title}
            {count != null && <span className="rounded-full bg-ink/5 px-2 py-0.5 text-[11px] tabular-nums tracking-normal">{count}</span>}
          </button>
        </h2>
        {open && extra}
      </div>
      <Fold open={open} id={body}>
        <div className="px-3 pb-3">{children}</div>
      </Fold>
    </section>
  );
}
