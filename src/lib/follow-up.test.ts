import { describe, expect, it } from "vitest";
import { answered, asksEveryone, asksSomething, mentions, recipients, toGroup, youReplied } from "./mail-parse";

describe("waiting for a reply", () => {
  it("an email asks for an answer with a question or asking words", () => {
    expect(asksSomething("Marks sheet", "Could you send the marks by Monday")).toBe(true);
    expect(asksSomething("Budget?", "")).toBe(true);
    expect(asksSomething("Thanks", "Great meeting you today, see you soon")).toBe(false);
    expect(asksSomething("Your TOI In Campus Login OTP", "Please use the OTP below to log in")).toBe(false);
    expect(asksSomething("Re: Account recovery", "Thank you for contacting Vercel. Please reply if you need more help")).toBe(false);
    expect(asksSomething("Portal login", "Hi, could you send me the verification code you got?")).toBe(true); // a person asking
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
  it("an email to you is answered once you write later in the conversation", () => {
    expect(youReplied([{ from: "Priya <priya@x.com>", at: 2000 }], 1000, "me@x.com")).toBe(false);
    expect(youReplied([{ from: "Me <ME@x.com>", at: 500 }], 1000, "me@x.com")).toBe(false);
    expect(youReplied([{ from: "Me <me@x.com>", at: 2000 }], 1000, "me@x.com")).toBe(true);
  });
});

it("a group email is yours to answer only if it names you", () => {
  expect(toGroup("Dear Participants, We are pleased to inform you")).toBe(true);
  expect(toGroup("Hi all, quick update")).toBe(true);
  expect(toGroup("Hi Rahul, I hope you are doing well")).toBe(false);
  expect(mentions("Dear all, the session is on Friday. Rahul, please send the slides by Thursday.", "Rahul")).toBe(true);
  expect(mentions("Dear all, the session is on Friday. Kindly register.", "Rahul")).toBe(false);
  expect(mentions("Rahulji will present", "Rahul")).toBe(false); // whole word only
});

it("a group email that asks each of them to reply is yours to answer too", () => {
  expect(asksEveryone("Dear all, kindly confirm your attendance by Friday.")).toBe(true);
  expect(asksEveryone("Hi everyone, please reply with your preferred slot.")).toBe(true);
  expect(asksEveryone("Dear Participants, please fill the form below.")).toBe(true);
  expect(asksEveryone("Dear Participants, we are pleased to inform you. Kindly register on the portal.")).toBe(false);
  expect(asksEveryone("Hi all, the office is closed on Monday. Please do not reply to this email.")).toBe(false);
});
