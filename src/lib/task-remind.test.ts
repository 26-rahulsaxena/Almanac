import { describe, expect, it } from "vitest";
import { cleanRemind, hourLabel } from "./task-remind";

describe("email to-do reminder choice", () => {
  it("a preset takes its own times, whatever was sent", () => {
    expect(cleanRemind({ mode: "twice", lists: [3], every: 6 })).toEqual({ mode: "twice", lists: [8, 18], every: 0, from: 8, to: 21 });
    expect(cleanRemind({ mode: "nope" })).toBeNull();
    expect(cleanRemind(null)).toBeNull();
  });
  it("custom keeps the user's times, sorted and without repeats", () => {
    expect(cleanRemind({ mode: "custom", lists: [18, 7, 7], every: 2, from: 7, to: 23 })).toEqual({ mode: "custom", lists: [7, 18], every: 2, from: 7, to: 23 });
    expect(cleanRemind({ mode: "custom", lists: [], every: 0, from: 0, to: 24 })).not.toBeNull();
  });
  it("custom refuses times that make no sense", () => {
    const ok = { mode: "custom", lists: [8], every: 3, from: 8, to: 21 };
    for (const bad of [{ lists: [24] }, { lists: [1, 2, 3, 4, 5] }, { lists: [8.5] }, { every: 5 }, { from: 21, to: 8 }, { from: 8, to: 8 }, { to: 25 }, { lists: "8" }]) {
      expect(cleanRemind({ ...ok, ...bad })).toBeNull();
    }
  });
  it("hours read like a clock", () => {
    expect([0, 8, 12, 13, 24].map(hourLabel)).toEqual(["12 am", "8 am", "12 pm", "1 pm", "midnight"]);
  });
});
