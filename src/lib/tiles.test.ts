import { expect, test } from "vitest";
import { cleanTiles, doneStats, moveTile } from "./tiles";

test("done this week, last week, and the streak (a today with nothing yet doesn't break it)", () => {
  const days = ["2026-12-04", "2026-12-04", "2026-12-03", "2026-12-02", "2026-11-30", "2026-11-28", "2026-11-20"];
  expect(doneStats(days, "2026-12-05")).toEqual({ week: 5, last: 1, streak: 3, week7: [0, 1, 0, 1, 1, 2, 0] });
  expect(doneStats([...days, "2026-12-05"], "2026-12-05").streak).toBe(4);
  expect(doneStats(["2026-12-01"], "2026-12-05").streak).toBe(0);
});

test("saved tiles: known ones only, once each, in your order", () => {
  expect(cleanTiles(["streak", "nope", "events", "streak"])).toEqual(["streak", "events"]);
  expect(cleanTiles([])).toEqual([]);
  expect(cleanTiles("events")).toBeNull();
});

test("moving a tile to another's place", () => {
  expect(moveTile(["next", "todos", "owed", "vip"], "vip", 0)).toEqual(["vip", "next", "todos", "owed"]);
  expect(moveTile(["next", "todos", "owed", "vip"], "next", 2)).toEqual(["todos", "owed", "next", "vip"]);
  expect(moveTile(["next", "todos"], "next", 9)).toEqual(["todos", "next"]);
});
