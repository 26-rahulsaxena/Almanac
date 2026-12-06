import { expect, test, vi } from "vitest";
vi.mock("./db", () => ({ sql: () => [] }));
const { busyWindow, senderHabits } = await import("./learned");

test("the hours most work gets ticked off in, once there's enough to tell", () => {
  expect(busyWindow([10, 11, 11, 12, 15, 21])).toBe("Usually ticks off work between 10 am and 1 pm.");
  expect(busyWindow([22, 23, 23, 0, 0, 9])).toBe("Usually ticks off work between 10 pm and 1 am."); // across midnight
  expect(busyWindow([2, 15, 21, 2, 10, 8, 14, 21, 21, 21, 15, 20])).toBe("Usually ticks off work between 8 pm and 10 pm."); // no empty hour at its edges
  expect(busyWindow([10, 11, 12])).toBeNull(); // too few
  expect(busyWindow([1, 5, 9, 13, 17, 21])).toBeNull(); // spread out: no habit
});

test("senders whose emails they always add, or always skip", () => {
  expect(
    senderHabits([
      { sender: "Dean Office", added: 3, skipped: 0 },
      { sender: "Placement Cell", added: 0, skipped: 2 },
      { sender: "Samridhi", added: 1, skipped: 1 }, // mixed: no habit
      { sender: "Once Only", added: 1, skipped: 0 }, // once: not yet
    ]),
  ).toEqual(["Puts what these people email about on the calendar: Dean Office.", "Usually skips what these people email about: Placement Cell."]);
});
