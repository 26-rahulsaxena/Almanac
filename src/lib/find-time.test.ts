process.env.TZ = "UTC";
import { expect, test, vi } from "vitest";
vi.mock("@/auth", () => ({ FREEBUSY_SCOPE: "x" }));
vi.mock("./db", () => ({ sql: () => [] }));
vi.mock("./planner", () => ({}));
const { commonSlots } = await import("./find-time");
const { fromLocal, toLocal } = await import("./plan");

const tz = "Asia/Kolkata";
const at = (s: string) => fromLocal(s, tz)!.toISOString();
const span = (a: string, b: string) => ({ start: at(a), end: at(b) });

test("only stretches where you and every seen guest are free, long enough, in your hours", () => {
  const mine = [{ ...span("2026-12-08T09:00", "2026-12-08T10:00"), allDay: false, busy: true }];
  const theirs = [[span("2026-12-08T10:00", "2026-12-08T11:30")], [span("2026-12-08T12:00", "2026-12-08T17:30")]];
  const slots = commonSlots(mine, theirs, new Date(at("2026-12-08T00:00")), tz, 60, [9, 18]);
  const show = (s: { start: string; end: string }) => `${toLocal(new Date(s.start), tz)}-${toLocal(new Date(s.end), tz).slice(11)}`;
  // 11:30–12:00 is too short for an hour; next day is wholly free.
  expect(slots.slice(0, 2).map(show)).toEqual(["2026-12-09T09:00-18:00", "2026-12-10T09:00-18:00"]);
  expect(slots).toHaveLength(6);
});
