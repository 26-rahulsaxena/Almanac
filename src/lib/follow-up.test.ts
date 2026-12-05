import { describe, expect, it } from "vitest";
import { answered, asksSomething, recipients } from "./mail-parse";

describe("waiting for a reply", () => {
  it("an email asks for an answer with a question or asking words", () => {
    expect(asksSomething("Marks sheet", "Could you send the marks by Monday")).toBe(true);
    expect(asksSomething("Budget?", "")).toBe(true);
    expect(asksSomething("Thanks", "Great meeting you today, see you soon")).toBe(false);
  });
  it("splits To and Cc, keeping a quoted name with a comma whole", () => {
    expect(recipients('"Rao, Anil" <anil@x.com>, priya@x.com', "")).toEqual(['"Rao, Anil" <anil@x.com>', "priya@x.com"]);
    expect(recipients("a@x.com", "b@x.com, c@x.com")).toHaveLength(3);
  });
  it("only a later message from someone else is a reply", () => {
    const sent = 1000;
    expect(answered([{ from: "Me <me@x.com>", at: 2000 }], sent, "me@x.com")).toBe(false);
    expect(answered([{ from: "Priya <priya@x.com>", at: 500 }], sent, "me@x.com")).toBe(false);
    expect(answered([{ from: "Priya <priya@x.com>", at: 2000 }], sent, "ME@x.com")).toBe(true);
  });
});
