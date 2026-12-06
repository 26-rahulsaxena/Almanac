// What Almanac has picked up from how someone uses it, with no AI and nothing asked: when they usually get work done,
// and whose emails they usually put on the calendar or skip. Given to the assistant so its suggestions fit them
// without being told. Their own words (About you, what they asked it to remember) still win.

import { sql } from "./db";

const DAYS = 90;
const MIN_DONE = 5; // fewer ticks than this say nothing about their hours
const MIN_SENDER = 2; // the same answer at least twice before calling it a habit

const hourName = (h: number) => `${h % 12 || 12} ${h % 24 < 12 ? "am" : "pm"}`;

// The 3 hours of the day most ticks fall in, from the hour (0–23, their time) of each one.
export function busyWindow(hours: number[]) {
  if (hours.length < MIN_DONE) return null;
  const at = (h: number) => hours.filter((x) => x === h % 24).length;
  const best = [...Array(24).keys()].reduce((a, h) => (at(h) + at(h + 1) + at(h + 2) > at(a) + at(a + 1) + at(a + 2) ? h : a), 0);
  const share = (at(best) + at(best + 1) + at(best + 2)) / hours.length;
  const used = [best, best + 1, best + 2].filter((h) => at(h)); // trimmed to the hours that have ticks
  return share >= 0.4 ? `Usually ticks off work between ${hourName(used[0])} and ${hourName(used.at(-1)! + 1)}.` : null;
}

// Senders whose email finds they always added, or always skipped, at least twice.
export function senderHabits(answers: { sender: string; added: number; skipped: number }[]) {
  const name = (s: string) => s.replace(/["\n]/g, "").slice(0, 60);
  const adds = answers.filter((a) => a.added >= MIN_SENDER && !a.skipped).map((a) => name(a.sender));
  const skips = answers.filter((a) => a.skipped >= MIN_SENDER && !a.added).map((a) => name(a.sender));
  return [
    ...(adds.length ? [`Puts what these people email about on the calendar: ${adds.slice(0, 5).join(", ")}.`] : []),
    ...(skips.length ? [`Usually skips what these people email about: ${skips.slice(0, 5).join(", ")}.`] : []),
  ];
}

export async function learned(userId: string, timeZone: string) {
  const [done, answers] = await Promise.all([
    sql<{ h: number }[]>`
      select extract(hour from done_at at time zone ${timeZone})::int as h from todos
      where user_id = ${userId} and done and done_at > now() - make_interval(days => ${DAYS})`,
    sql<{ sender: string; added: number; skipped: number }[]>`
      select sender, count(*) filter (where status = 'added')::int as added, count(*) filter (where status = 'dismissed')::int as skipped
      from mail_finds where user_id = ${userId} and created_at > now() - make_interval(days => ${DAYS}) and status <> 'waiting'
      group by sender`,
  ]);
  return [busyWindow(done.map((d) => d.h)), ...senderHabits(answers)].filter((l): l is string => !!l);
}
