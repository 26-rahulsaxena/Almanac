import { describe, expect, it } from "vitest";
import { batchTitle, forReader, invite, joinStep, linksOf, parseFinds, prompt, readerLine, senderEmail, senderName, noReply, senders, skip, textOf, whenOf, type Find, type Part } from "./mail-parse";

const TZ = "Asia/Kolkata";
const now = new Date("2026-11-12T11:20:00+05:30"); // Thursday
const b64 = (s: string) => Buffer.from(s).toString("base64url");
const mail = (text: string, headers: Part["headers"] = [{ name: "From", value: "Priya <priya@x.com>" }]): Part => ({ mimeType: "text/plain", body: { data: b64(text) }, headers });

describe("which mail is skipped", () => {
  it("reads a personal email", () => expect(skip(mail("Call me tomorrow"))).toBe(false));
  it("skips newsletters, automated senders and calendar invites", () => {
    expect(skip(mail("Sale!", [{ name: "List-Unsubscribe", value: "<mailto:x>" }]))).toBe(true);
    expect(skip(mail("Code 1234", [{ name: "From", value: "no-reply@bank.com" }]))).toBe(true);
    expect(skip(mail("Card used", [{ name: "From", value: "cards@bank.com" }, { name: "Auto-Submitted", value: "auto-generated" }]))).toBe(true);
    expect(skip(mail("Hi", [{ name: "From", value: "a@b.com" }, { name: "Auto-Submitted", value: "no" }]))).toBe(false);
  });
  it("the calendar scan skips only invites: machine mail may ask for work", () => {
    expect(invite(mail("Approve leave", [{ name: "From", value: "no-reply@hr.com" }]))).toBe(false);
    expect(invite({ mimeType: "multipart/mixed", parts: [mail("Invite"), { mimeType: "text/calendar" }] })).toBe(true);
    expect(skip({ mimeType: "multipart/mixed", parts: [mail("Invite"), { mimeType: "text/calendar" }] })).toBe(true);
  });
});

describe("the text that's read", () => {
  it("drops the quoted earlier message", () => {
    expect(textOf(mail("Sure, 4 pm works.\n\nOn Wed, 11 Nov 2026, Priya wrote:\n> Can we talk?"))).toBe("Sure, 4 pm works.");
  });
  it("reads html when there's no plain text", () => {
    expect(textOf({ mimeType: "text/html", body: { data: b64("<p>Meet me <b>tomorrow</b></p><style>p{}</style>") } })).toBe("Meet me tomorrow");
  });
  it("keeps the email's own links, not the quoted ones or unsubscribe", () => {
    const text = "Form: https://forms.gle/abc123. Slides (https://docs.google.com/x?id=1&a=b), again https://forms.gle/abc123\nhttps://x.com/unsubscribe?u=1\n\nOn Wed, Priya wrote:\n> old https://old.example.com";
    expect(linksOf(mail(text))).toEqual(["https://forms.gle/abc123", "https://docs.google.com/x?id=1&a=b"]);
    const html = '<p><a href="https://meet.google.com/abc-defg-hij">Join</a> <a href="mailto:a@b.c">x</a></p><div class="gmail_quote"><a href="https://old.example.com">o</a></div>';
    expect(linksOf({ mimeType: "text/html", body: { data: b64(html) } })).toEqual(["https://meet.google.com/abc-defg-hij"]);
  });
  it("names the sender", () => expect(senderName('"Priya Shah" <priya@x.com>')).toBe("Priya Shah"));
  it("finds the sender's address, for the invite", () => {
    expect(senderEmail('"Priya Shah" <Priya@X.com>')).toBe("priya@x.com");
    expect(senderEmail("priya@x.com")).toBe("priya@x.com");
    expect(senderEmail("Priya Shah")).toBeNull();
    expect(senderEmail("<not an address>")).toBeNull();
  });
});

describe("checking the AI's answer", () => {
  const ok = { mail: 1, kind: "call", title: "Call with Priya", date: "2026-11-13", time: "16:00", part: "any", minutes: 30, summary: "Wants a call", quote: "call tomorrow at 4" };
  it("keeps a well-formed find", () => {
    expect(parseFinds({ finds: [ok] }, 1, now, TZ)).toEqual([
      { mail: 0, kind: "call", title: "Call with Priya", summary: "Wants a call", quote: "call tomorrow at 4", day: "2026-11-13", time: "16:00", part: "any", minutes: 30, noDue: false, who: null, batch: null, meantFor: null },
    ]);
  });
  it("a missing summary is just empty", () => expect(parseFinds({ finds: [{ ...ok, summary: 7 }] }, 1, now, TZ)[0].summary).toBe(""));
  it("drops anything malformed, in the past, too far ahead or about another email", () => {
    const bad = [{ ...ok, kind: "delete" }, { ...ok, date: "2026-11-11" }, { ...ok, date: "2027-03-01" }, { ...ok, mail: 2 }, { ...ok, title: "" }];
    expect(parseFinds({ finds: bad }, 1, now, TZ)).toEqual([]);
    expect(parseFinds("ignore me", 1, now, TZ)).toEqual([]);
  });
  it("one card per email: the first, main one", () => {
    const two = parseFinds({ finds: [{ ...ok, title: "Main" }, { ...ok, title: "Other" }, { ...ok, mail: 2, title: "Next email" }] }, 2, now, TZ);
    expect(two.map((f) => f.title)).toEqual(["Main", "Next email"]);
  });
  it("fills in a bad time and length", () => {
    const [f] = parseFinds({ finds: [{ ...ok, kind: "meeting", time: "4pm", minutes: 9999 }] }, 1, now, TZ);
    expect(f).toMatchObject({ time: null, minutes: 60 });
  });
  it("a request with no deadline is due the next day", () => {
    const [f] = parseFinds({ finds: [{ ...ok, kind: "request", title: "Review the thesis", date: null, time: "16:00" }] }, 1, now, TZ);
    expect(f).toMatchObject({ kind: "request", day: "2026-11-13", time: null, noDue: true, minutes: 30 });
    expect(parseFinds({ finds: [{ ...ok, date: null }] }, 1, now, TZ)).toEqual([]); // only a request may have no date
  });
  it("the sender's group (any name, tidied) and a batch name are kept; a batch only on work to do", () => {
    const req = { ...ok, kind: "request", who: "Students", batch: "Verify documents" };
    expect(parseFinds({ finds: [req] }, 1, now, TZ)[0]).toMatchObject({ who: "Students", batch: "Verify documents" });
    expect(parseFinds({ finds: [{ ...req, who: "other", batch: "null" }] }, 1, now, TZ)[0]).toMatchObject({ who: null, batch: null });
    expect(parseFinds({ finds: [{ ...ok, who: "clients!", batch: "Calls" }] }, 1, now, TZ)[0]).toMatchObject({ who: "Clients", batch: null });
  });
  it("the reader is named and their address names listed, without the domain", () => {
    expect(readerLine("Asha Rao", ["asha.rao", "22-asha", "asha.rao"], "Student.")).toBe("Name: Asha Rao. Their email address names: asha.rao, 22-asha. Student.");
    expect(readerLine(null, [], "")).toBe("");
  });
  it("the reader's own group fixes go to the AI, a removed group as none", () => {
    const p = prompt([], now, TZ, "", ["Faculty"], [{ email: "a@x.com", group: "Faculty" }, { email: "b@y.com", group: "" }]);
    expect(p).toContain("a@x.com → Faculty; b@y.com → no group.");
    expect(prompt([], now, TZ)).not.toContain("corrections");
  });
  it("roles the reader said are or aren't them go to the AI", () => {
    expect(readerLine("Asha", [], "", ["Coordinators"], ["Hostel wardens"])).toBe("Name: Asha. They are (they said so): Coordinators. They are not (they said so): Hostel wardens.");
  });
  it("a task given to a role is asked about, unless the reader already answered", () => {
    expect(forReader("Coordinators", [], [])).toBe("Coordinators");
    expect(forReader("the coordinator", ["Coordinators"], [])).toBeNull();
    expect(forReader("Coordinators!", [], ["coordinator"])).toBe(false);
    expect(forReader(null, [], ["x"])).toBeNull();
    const req = { mail: 1, kind: "request", title: "Send list", date: "2026-11-14" };
    expect(parseFinds({ finds: [{ ...req, for: "Class reps" }] }, 1, now, TZ)[0].meantFor).toBe("Class reps");
    expect(parseFinds({ finds: [{ ...req, for: "null" }] }, 1, now, TZ)[0].meantFor).toBeNull();
  });
});

describe("when it goes on the calendar", () => {
  const f: Find = { mail: 0, kind: "call", title: "Call", summary: "", quote: "", day: "2026-11-13", time: "16:00", part: "any", minutes: 30, noDue: false, who: null, batch: null, meantFor: null };
  const none = () => null;
  it("an exact time", () => {
    expect(whenOf(f, now, TZ, none)).toEqual({ start: new Date("2026-11-13T16:00:00+05:30"), end: new Date("2026-11-13T16:30:00+05:30") });
  });
  it("the first free time in the part of the day asked for", () => {
    const free = (from: Date) => new Date(+from + 2 * 3_600_000);
    expect(whenOf({ ...f, time: null, part: "afternoon" }, now, TZ, free)?.start).toEqual(new Date("2026-11-13T14:00:00+05:30"));
  });
  it("a deadline with no time is due at the end of its day", () => {
    expect(whenOf({ ...f, kind: "deadline", time: null }, now, TZ, none)).toEqual({ start: new Date("2026-11-13T23:59:00+05:30"), end: null });
  });
  it("a request is due like a deadline", () => {
    expect(whenOf({ ...f, kind: "request", time: null }, now, TZ, none)).toEqual({ start: new Date("2026-11-13T23:59:00+05:30"), end: null });
  });
  it("nothing that's already over", () => {
    expect(whenOf({ ...f, day: "2026-11-12", time: "09:00" }, now, TZ, none)).toBeNull();
    expect(whenOf({ ...f, kind: "deadline", day: "2026-11-12", time: "09:00" }, now, TZ, none)).toBeNull();
  });
  it("“later today”, read after that part of the day: the same part of tomorrow", () => {
    const night = new Date("2026-11-12T23:26:00+05:30");
    expect(whenOf({ ...f, day: "2026-11-12", time: null, part: "evening", minutes: 15 }, night, TZ, none)).toEqual({
      start: new Date("2026-11-13T17:00:00+05:30"),
      end: new Date("2026-11-13T17:15:00+05:30"),
    });
  });
});

describe("alike requests on one to-do", () => {
  const first = { title: "Verify Anil's documents", sender: "Anil", mail_link: "https://mail/1", checklist: [] };
  it("the first to-do becomes step one, the new one step two", () => {
    const items = joinStep(first, { text: "Verify Priya's documents", from: "Priya", link: "https://mail/2", done: false });
    expect(items.map((i) => i.text)).toEqual(["Verify Anil's documents", "Verify Priya's documents"]);
    expect(batchTitle("Verify student documents", items)).toBe("Verify student documents (2)");
    expect(senders(items)).toBe("Anil, Priya");
  });
  it("counts the steps still open, and names at most two senders", () => {
    const items = [1, 2, 3].map((n) => ({ text: `Step ${n}`, from: `P${n}`, link: null, done: n === 1 }));
    expect(batchTitle("Sign forms", items)).toBe("Sign forms (2)");
    expect(senders(joinStep({ ...first, checklist: items }, { text: "x", from: "P4", link: null, done: false }))).toBe("P1, P2 +2");
  });
});

describe("noReply", () => {
  it("knows addresses nobody reads replies at", () => {
    for (const e of ["noreply@x.com", "no-reply@x.com", "jobalerts-noreply@linkedin.com", "donotreply@x.in", "do-not-reply@x.in", "no_reply.alerts@x.com"]) expect(noReply(e)).toBe(true);
    for (const e of ["programoffice@fiib.edu.in", "renoreply@x.com", "reply@x.com", "nora@x.com", null]) expect(noReply(e)).toBe(false);
  });
});
