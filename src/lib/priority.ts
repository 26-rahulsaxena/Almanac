// Task triage: what kind of task each event is, how severe it is now, and when "Later" is still safe.
// Pure rules (no AI): the kind of task (from its words, guests and calendar) plus time left.
// Runs on the server and in the browser.

export type Severity = "low" | "medium" | "high" | "critical";
export const SEVERITIES: Severity[] = ["low", "medium", "high", "critical"];
export type Status = "open" | "doing" | "later" | "stuck" | "done";
export type Category = "deadline" | "work" | "personal" | "leisure" | "other";

export const WINDOW_DAYS = 30;
// Meetings, classes and other plain events show only this far ahead; deadlines and tasks the whole window.
export const NEAR_DAYS = 5;
// A "complete by" date this close is shown in red.
export const RED_DAYS = 15;
// Do now: overdue or due within NOW_DAYS, or Critical/High and due within URGENT_DAYS, and only the NOW_MAX most
// urgent of those (byPriority) so it stays a short list. Everything else is Do later.
export const NOW_DAYS = 2;
export const URGENT_DAYS = 7;
export const NOW_MAX = 5;
export function doNow(p: { severity: Severity; due: string | Date }, now: Date) {
  const days = (+new Date(p.due) - +now) / 86_400_000;
  return days < NOW_DAYS || ((p.severity === "critical" || p.severity === "high") && days < URGENT_DAYS);
}
// Open items into [Do now, Do later], each keeping the order it came in.
export function splitNow<T extends { severity: Severity; status: Status; due: string }>(open: T[], now: Date): [T[], T[]] {
  const pick = new Set(open.filter((p) => doNow(p, now)).sort(byPriority).slice(0, NOW_MAX));
  return [open.filter((p) => pick.has(p)), open.filter((p) => !pick.has(p))];
}
// The 8 am list: "Today's Do now: 4 tasks, 2 from your HOD", the titles below. vip is an important person's role.
export function doNowText(items: { title: string; vip?: string }[]) {
  const vips = items.filter((p) => p.vip);
  const roles = new Set(vips.map((p) => p.vip));
  const from = vips.length ? `, ${vips.length} from ${roles.size === 1 ? `your ${vips[0].vip}` : "important people"}` : "";
  return { title: `Today's Do now: ${items.length} task${items.length === 1 ? "" : "s"}${from}`, body: items.map((p) => p.title).join(" · ") };
}
// Work still to do against free time left before it's due: none to spare → two levels up, less than double → one.
export const squeeze = (work: number, free: number) => (work <= 0 ? 0 : free < work ? 2 : free < work * 2 ? 1 : 0);
// Your own order (rank, from dragging cards) over date order: ranked items take the places ranked items hold in the
// date order, in rank order; the rest keep their places, so a new item still lands by its date.
export function withOrder<T extends { rank?: number }>(byDate: T[]): T[] {
  const ranked = byDate.filter((p) => p.rank !== undefined).sort((a, b) => a.rank! - b.rank!);
  let i = 0;
  return byDate.map((p) => (p.rank !== undefined ? ranked[i++] : p));
}
// "Later" must leave at least this long before the deadline.
export const SAFETY_MS = 2 * 60 * 60_000;

const HOUR = 60 * 60_000;
const SOON_HOURS = 3;

// "under an hour", "5 h", "2 days".
export function timeLeft(due: Date, now: Date) {
  const hours = (+due - +now) / HOUR;
  const days = Math.round(hours / 24);
  return hours < 1 ? "under an hour" : hours < 23.5 ? `${Math.round(hours)} h` : `${days} day${days === 1 ? "" : "s"}`;
}
export const CATEGORY_LABEL: Record<Category, string> = {
  deadline: "Deadline",
  work: "Work",
  personal: "Personal",
  leisure: "Leisure",
  other: "Event",
};

// Checked in this order, first match wins: "lunch meeting" is work, "gym with friends" is leisure.
// The number is how important that kind of task is: 3 deadline … 0 leisure.
const KINDS: [Category, RegExp, number][] = [
  ["deadline", /\b(exam|exams|final|finals|submission|submit|viva|interview|deadline|due)\b/i, 3],
  [
    "work",
    /\b(meeting|meetings|prep|prepare|preparation|office|work|client|clients|team|project|report|presentation|assignment|class|lecture|review|call|standup|sync|deck|proposal|test|quiz|study|revision|doctor|hospital|appointment|bank|bill|payment|visa|flight|train)\b/i,
    2,
  ],
  ["leisure", /\b(gym|workout|yoga|run|running|walk|movie|movies|game|games|netflix|nap|swim|swimming|cricket|football|badminton)\b/i, 0],
  ["personal", /\b(lunch|dinner|breakfast|coffee|party|birthday|family|friend|friends|date|hangout|shopping)\b/i, 1],
];
const SMALL_WORDS = /\b(practice|optional|reading|draft|mock)\b/i;

// kind: what the AI read the title as (title-kinds.ts), for titles with none of the words below (any language).
export type Item = { calendarId: string; calendarName?: string; title: string; description?: string; busy?: boolean; guests?: number; kind?: Category };
const IMPORTANCE: Record<Category, number> = { deadline: 3, work: 2, personal: 1, leisure: 0, other: 1 };
// Whether the rules can tell what a title is from its own words; the AI reads the rest.
export const knownTitle = (title: string) => /^s*prep(are|aration)?/i.test(title) || KINDS.some(([, words]) => words.test(title));

export function classify(e: Item): { category: Category; word?: string; importance: number } {
  // Time to prepare for a deadline is work, not the deadline: "Prepare for exam" isn't the exam.
  if (/^\s*prep(are|aration)?\b/i.test(e.title)) return { category: "work", word: "prep", importance: 2 };
  // The title decides; the notes only count when the title has no telling words.
  for (const text of [e.title, e.description ?? ""]) {
    for (const [category, words, importance] of KINDS) {
      const m = text.match(words);
      if (m) return { category, word: m[0].toLowerCase(), importance };
    }
    if (e.kind && e.kind !== "other") return { category: e.kind, importance: IMPORTANCE[e.kind] };
  }
  // No telling words: a personal calendar means personal; other people invited means a work-style meeting.
  if (/family|personal|birthday/i.test(e.calendarName ?? "")) return { category: "personal", importance: 1 };
  if (e.guests) return { category: "work", word: "meeting", importance: 2 };
  return { category: "other", importance: 1 };
}

// Which events belong in Priorities: your choice wins; otherwise anything that blocks your time, plus
// deadline/work items even when marked "free" (all-day "Assignment due" events usually are). Never holidays.
export function isTracked(e: Item, manual: boolean | null) {
  if (manual !== null) return manual;
  if (e.calendarId.includes("#holiday@")) return false;
  if (e.calendarId.startsWith("tasks~")) return true; // a Google Task is something to do by its date (calendar.ts TASKS)
  return !!e.busy || ["deadline", "work"].includes(classify(e).category);
}

export const up = (s: Severity, steps: number) => SEVERITIES[Math.min(SEVERITIES.length - 1, Math.max(0, SEVERITIES.indexOf(s) + steps))];

// Suggested severity: how important the kind of task is, lowered the further away it is
// (full within 24 h, one level less within 3 days, two less beyond), and one level higher when it's within
// SOON_HOURS: a presentation in an hour outranks an exam tomorrow. Reason e.g. "Work (prep) · in 5 h".
export function suggest(e: Item, due: Date, now: Date): { severity: Severity; reason: string; category: Category } {
  const { category, word, importance } = classify(e);
  const hours = (+due - +now) / HOUR;
  const distance = hours <= 24 ? 0 : hours <= 72 ? 1 : 2;
  const small = SMALL_WORDS.test(`${e.title} ${e.description ?? ""}`) ? 1 : 0;
  const soon = hours <= SOON_HOURS ? 1 : 0;
  const severity = SEVERITIES[Math.min(3, Math.max(0, importance - distance - small + soon))];

  const reason = `${CATEGORY_LABEL[category]}${word ? ` (${word})` : ""} · in ${timeLeft(due, now)}`;
  return { severity, reason, category };
}

// Your choice wins. Otherwise the suggestion, one level higher for every two "Later"s.
export function effective(suggested: Severity, chosen: Severity | null, laterCount: number) {
  return chosen ?? up(suggested, Math.floor(laterCount / 2));
}

// Choices are remembered per event name, so "Gym" set to Low once stays Low for every session.
export const titleKey = (title: string) =>
  title
    .toLowerCase()
    .replace(/[^\p{L}\s]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();

// Most urgent first: open before done, then severity, then whichever is due sooner.
export function byPriority<T extends { severity: Severity; status: Status; due: string }>(a: T, b: T) {
  return (
    Number(a.status === "done") - Number(b.status === "done") ||
    SEVERITIES.indexOf(b.severity) - SEVERITIES.indexOf(a.severity) ||
    +new Date(a.due) - +new Date(b.due)
  );
}

export const latestSafe = (due: Date) => new Date(+due - SAFETY_MS);

// Times offered for "Later" (in the viewer's own clock), only those that still leave room before the deadline.
export function laterOptions(now: Date, due: Date): { label: string; at: Date }[] {
  const at = (h: number, daysAhead = 0) => {
    const d = new Date(now);
    d.setDate(d.getDate() + daysAhead);
    d.setHours(h, 0, 0, 0);
    return d;
  };
  const options = [
    { label: "In 1 hour", at: new Date(+now + HOUR) },
    { label: "In 3 hours", at: new Date(+now + 3 * HOUR) },
    { label: "Tonight 8 pm", at: at(20) },
    { label: "Tomorrow 9 am", at: at(9, 1) },
  ];
  const limit = latestSafe(due);
  return options.filter((o, i) => +o.at > +now + 30 * 60_000 && o.at <= limit && !options.slice(0, i).some((p) => Math.abs(+p.at - +o.at) < HOUR));
}
