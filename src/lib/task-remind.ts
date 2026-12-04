// How to-dos from email remind you (Settings → Read my email; sent by emailTaskReminders in the cron route).
// lists: hours of the day (0–23) for a list of what's still open. every: hours between "Finished?" check-ins for
// each one from its due day until done (0: none). from / to: check-ins only from this hour until that one.
// Each choice but Custom stands for fixed times; Custom is the user's own. Runs on the server and in the browser.

export type RemindMode = "due_day" | "twice" | "morning" | "off" | "custom";
export type RemindTimes = { lists: number[]; every: number; from: number; to: number };
export type TaskRemind = RemindTimes & { mode: RemindMode };

const DAY = { from: 8, to: 21 };
export const PRESETS: Record<Exclude<RemindMode, "custom">, RemindTimes> = {
  due_day: { lists: [8], every: 3, ...DAY },
  twice: { lists: [8, 18], every: 0, ...DAY },
  morning: { lists: [8], every: 0, ...DAY },
  off: { lists: [], every: 0, ...DAY },
};
export const DEFAULT_REMIND: TaskRemind = { mode: "due_day", ...PRESETS.due_day };
export const EVERY_CHOICES = [0, 1, 2, 3, 4, 6];
export const MAX_LISTS = 4;

// 0 → "12 am", 13 → "1 pm", 24 → "midnight".
export const hourLabel = (h: number) => (h === 24 ? "midnight" : `${h % 12 || 12} ${h < 12 ? "am" : "pm"}`);

const hour = (v: unknown, min: number, max: number) => Number.isInteger(v) && (v as number) >= min && (v as number) <= max;

// A choice from the browser, checked: a preset takes its own times; Custom keeps the user's, if they make sense.
export function cleanRemind(v: unknown): TaskRemind | null {
  const r = v as Partial<TaskRemind> | null;
  if (!r || typeof r.mode !== "string") return null;
  if (r.mode !== "custom") return r.mode in PRESETS ? { mode: r.mode, ...PRESETS[r.mode as keyof typeof PRESETS] } : null;
  if (!Array.isArray(r.lists) || r.lists.length > MAX_LISTS || !r.lists.every((h) => hour(h, 0, 23))) return null;
  if (!EVERY_CHOICES.includes(r.every as number) || !hour(r.from, 0, 23) || !hour(r.to, 1, 24) || r.from! >= r.to!) return null;
  return { mode: "custom", lists: [...new Set(r.lists)].sort((a, b) => a - b), every: r.every!, from: r.from!, to: r.to! };
}
