import { describe, expect, it } from "vitest";
import { matchPeople } from "./compare-people";

const people = [
  { email: "28-samridhi.rai@x.in", name: "28 Samridhi Rai" },
  { email: "sameer@x.in", name: "Sameer Khan" },
  { email: "priya@x.in", name: "Priya Sharma" },
  { email: "dean@x.in", name: "" },
];
const emails = (typed: string, skip: string[] = []) => matchPeople(people, typed, skip).map((p) => p.email);

describe("matchPeople", () => {
  it("narrows letter by letter from the start of a name, a word of it, or the address", () => {
    expect(emails("")).toEqual([]);
    expect(emails("s")).toEqual(["28-samridhi.rai@x.in", "sameer@x.in", "priya@x.in"]); // Sharma
    expect(emails("sam")).toEqual(["28-samridhi.rai@x.in", "sameer@x.in"]);
    expect(emails("samr")).toEqual(["28-samridhi.rai@x.in"]);
    expect(emails("rai")).toEqual(["28-samridhi.rai@x.in"]);
    expect(emails("De")).toEqual(["dean@x.in"]);
  });
  it("leaves out letters in the middle of a word, and people already picked", () => {
    expect(emails("ri")).toEqual([]); // inside "Samridhi" and "Priya" only
    expect(emails("sam", ["sameer@x.in"])).toEqual(["28-samridhi.rai@x.in"]);
  });
});
