import { describe, expect, it, vi } from "vitest";

vi.mock("./db", () => ({ sql: {} }));
const { stale } = await import("./cal-cache");

const now = new Date("2026-12-07T10:00:00Z");
const ago = (min: number) => new Date(+now - min * 60_000);
const row = (o: object) => ({ calendar_id: "c", events: [], fetched_at: ago(1), dirty_at: null, channel_id: "x", channel_token: "t", channel_expires: ago(-60 * 24), watch_failed_at: null, ...o });

describe("stale", () => {
  it("reads a calendar it has no copy of", () => expect(stale(undefined, "c", now)).toBe(true));
  it("keeps a watched copy until Google pings or 10 min pass", () => {
    expect(stale(row({}), "c", now)).toBe(false);
    expect(stale(row({ fetched_at: ago(9) }), "c", now)).toBe(false);
    expect(stale(row({ fetched_at: ago(10) }), "c", now)).toBe(true);
  });
  it("reads again after a ping, also one that came while it was being read", () => {
    expect(stale(row({ dirty_at: ago(0) }), "c", now)).toBe(true);
    expect(stale(row({ dirty_at: ago(1) }), "c", now)).toBe(true);
    expect(stale(row({ dirty_at: ago(2) }), "c", now)).toBe(false);
  });
  it("reads every minute with no live channel", () => {
    expect(stale(row({ channel_expires: null }), "c", now)).toBe(true);
    expect(stale(row({ channel_expires: ago(1) }), "c", now)).toBe(true);
  });
  it("reads Google's holiday calendars every 30 min", () => {
    const id = "en.indian#holiday@group.v.calendar.google.com";
    expect(stale(row({ channel_expires: null, fetched_at: ago(29) }), id, now)).toBe(false);
    expect(stale(row({ channel_expires: null, fetched_at: ago(30) }), id, now)).toBe(true);
  });
  it("reads Google Tasks every 5 min", () => {
    expect(stale(row({ channel_expires: null, fetched_at: ago(4) }), "tasks~a", now)).toBe(false);
    expect(stale(row({ channel_expires: null, fetched_at: ago(5) }), "tasks~a", now)).toBe(true);
  });
});
