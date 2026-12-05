import { describe, expect, it } from "vitest";
import { cleanProfile, offHours, profileLine } from "./profile";

describe("profile", () => {
  it("keeps only known choices and short one-line text", () => {
    const p = cleanProfile({ role: " Librarian,\n head of archives " + "x".repeat(60), title: "  Asst.\nProfessor ", focus: ["Exams", "Hacking", "Exams"], note: "x".repeat(300) });
    expect(p).toEqual({ role: ("Librarian, head of archives " + "x".repeat(60)).slice(0, 60), title: "Asst. Professor", focus: ["Exams"], note: "x".repeat(200) });
    expect(cleanProfile(null)).toEqual({ role: "", title: "", focus: [], note: "" });
  });

  it("keeps the day's hours only when they make sense, past midnight too", () => {
    expect(cleanProfile({ hours: [9, 18] }).hours).toEqual([9, 18]);
    expect(cleanProfile({ hours: [21, 29] }).hours).toEqual([21, 29]);
    for (const bad of [[9, 9], [18, 9], [0, 25], [24, 30], [9.5, 18], "9-18"]) expect(cleanProfile({ hours: bad }).hours).toBeUndefined();
    expect(offHours([9, 18])).toEqual([[0, 9], [18, 24]]);
    expect(offHours([0, 23])).toEqual([[23, 24]]);
    expect(offHours([21, 29])).toEqual([[5, 21]]);
    expect(offHours([0, 24])).toEqual([]);
  });

  it("writes one line for the AI, empty when skipped", () => {
    expect(profileLine({ role: "Teacher / faculty", title: "Assistant Professor, Marketing", focus: ["Exams", "Classes"], note: 'Committee "meetings" matter less' })).toBe(
      "Teacher / faculty, Assistant Professor, Marketing. Cares most about: exams, classes. In their words: \"Committee 'meetings' matter less\"",
    );
    expect(profileLine({ role: "Librarian", title: "Head of archives" })).toBe("Librarian, Head of archives.");
    expect(profileLine({})).toBe("");
  });
});
