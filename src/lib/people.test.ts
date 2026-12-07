import { expect, test, vi } from "vitest";
vi.mock("./db", () => ({ sql: () => [] }));
const { addressList, automated, guessRole, human, personFinder, suggest, tally } = await import("./people");

test("human: people yes, unsubscribe links, hashes and senders no", () => {
  for (const e of ["priya.shah@fiib.edu.in", "ravi1990@gmail.com", "samridhi@x.com"]) expect(human(e)).toBe(true);
  for (const e of [
    "x_unsub_e371f581-2b7c-4a1e@unsubscribe2.customer.io",
    "32.mrtvgrtvifdtsmrxgm4dmnrvgu3q@imh.rsys111.net",
    "a1b2c3d4e5f6a7b8@bounces.example.com",
    "noreply@digital.axisbankmail.bank.in",
    "alerts@icici.bank.in",
  ]) expect(human(e)).toBe(false);
});

const msg = (at: number, h: Record<string, string>) => ({ internalDate: String(at), payload: { headers: Object.entries(h).map(([name, value]) => ({ name, value })) } });

test("address lists: quoted names with commas, bare addresses, case", () => {
  expect(addressList('"Shah, Priya" <P@X.com>, q@y.co.in, Ravi Kumar <ravi@z.io>')).toEqual([
    { name: "Shah, Priya", email: "p@x.com" },
    { name: "", email: "q@y.co.in" },
    { name: "Ravi Kumar", email: "ravi@z.io" },
  ]);
  expect(addressList("undisclosed-recipients:;")).toEqual([]);
});

test("people counted: who you wrote to, who wrote to you; newsletters, no-reply and you left out", () => {
  const t = tally(
    [
      msg(1000, { From: "Me <me@x.com>", To: "Priya <p@y.com>, me@x.com", Cc: "q@z.com" }),
      msg(2000, { From: "Priya Shah <p@y.com>", To: "me@x.com" }),
      msg(3000, { From: "Shop <news@shop.com>", "List-Unsubscribe": "<mailto:u@shop.com>" }),
      msg(4000, { From: "Bank <no-reply@bank.com>" }),
    ],
    new Set(["me@x.com"]),
  );
  expect([...t.keys()].sort()).toEqual(["p@y.com", "q@z.com"]);
  expect(t.get("p@y.com")).toEqual({ name: "Priya Shah", sent: 1, received: 1, last: 2000 });
});

test("company addresses aren't people", () => {
  for (const a of ["partner@rapido.bike", "service@updates.paypal.com", "alerts@hdfcbank.net"]) expect(automated(a)).toBe(true);
  for (const a of ["priya.shah@gmail.com", "28-a.kumar@college.edu.in", "infosys.hr@x.com"]) expect(automated(a)).toBe(false);
});

test("a role is guessed from the name or the address", () => {
  expect(guessRole("Dr. Mehta, HOD CSE", "m@c.edu")).toBe("HOD");
  expect(guessRole("", "dean.academics@c.edu")).toBe("Dean");
  expect(guessRole("Office of the Principal", "x@c.edu")).toBe("Principal");
  expect(guessRole("Priya Shah", "priya@c.edu")).toBeNull();
  expect(guessRole("Hodges", "hodges@c.edu")).toBeNull(); // only the whole word
});

test("important people are found by address, or by name when there's no address", () => {
  const personOf = personFinder([{ email: "hod@c.edu", name: "Dr. Mehta", role: "HOD" }]);
  expect(personOf("HOD@c.edu")?.role).toBe("HOD");
  expect(personOf(null, " dr. mehta ")?.email).toBe("hod@c.edu");
  expect(personOf("x@c.edu", "Someone")).toBeUndefined();
});

test("suggestions: likely roles first, then who you deal with most; already marked left out", () => {
  const t = (name: string, sent: number, received: number) => ({ name, sent, received, last: 0 });
  const found = new Map([
    ["a@c.edu", t("Aman", 1, 1)],
    ["b@c.edu", t("Bela", 5, 2)],
    ["dean@c.edu", t("", 0, 1)],
    ["done@c.edu", t("Marked", 9, 9)],
  ]);
  const s = suggest(found, new Set(["done@c.edu"]), new Map([["a@c.edu", 4]]));
  expect(s.map((x) => x.email)).toEqual(["dean@c.edu", "a@c.edu", "b@c.edu"]); // Aman's 4 requests outweigh Bela's mail
  expect(s[0].role).toBe("Dean");
});
