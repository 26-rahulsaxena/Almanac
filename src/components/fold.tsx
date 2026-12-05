"use client";
import { AnimatePresence, motion } from "motion/react";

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
