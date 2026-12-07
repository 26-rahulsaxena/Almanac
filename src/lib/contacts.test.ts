import { expect, test, vi } from "vitest";
vi.mock("./db", () => ({ sql: () => [] }));
vi.mock("@/auth", () => ({ CONTACTS_SCOPE: "a", OTHER_CONTACTS_SCOPE: "b" }));
const { contactsOf } = await import("./contacts");

test("contacts: every address with its name; Other contacts lose machine-made ones", () => {
  const people = [
    { names: [{ displayName: "Priya Shah" }], emailAddresses: [{ value: " Priya@X.com " }, { value: "p.shah@work.in" }] },
    { emailAddresses: [{ value: "ravi@y.co" }] },
    { names: [{ displayName: "Bank" }], emailAddresses: [{ value: "noreply@bank.in" }, {}] },
  ];
  expect(contactsOf(people)).toEqual([
    { email: "priya@x.com", name: "Priya Shah" },
    { email: "p.shah@work.in", name: "Priya Shah" },
    { email: "ravi@y.co", name: "" },
    { email: "noreply@bank.in", name: "Bank" },
  ]);
  expect(contactsOf(people, true).map((c) => c.email)).not.toContain("noreply@bank.in");
});
