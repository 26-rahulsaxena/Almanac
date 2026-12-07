// Your Google contacts, to search by name when comparing calendars or adding guests: saved contacts and "Other contacts"
// (people you've emailed, which Gmail saves for you).
// Asked of every account that allowed it at sign-in (auth.ts); an account that didn't is skipped.

import { CONTACTS_SCOPE, OTHER_CONTACTS_SCOPE } from "@/auth";
import { sql } from "./db";
import { googleAs, type GoogleAccount } from "./google";
import { human } from "./people";

type Person = { names?: { displayName?: string }[]; emailAddresses?: { value?: string }[] };
export type Contact = { email: string; name: string };

const API = "https://people.googleapis.com/v1";
const FIELDS = "names,emailAddresses";

// shortcut: first page only (1000 people per source); page through nextPageToken if anyone has more.
const SOURCES = [
  { scope: CONTACTS_SCOPE, url: `${API}/people/me/connections?personFields=${FIELDS}&pageSize=1000`, key: "connections" },
  { scope: OTHER_CONTACTS_SCOPE, url: `${API}/otherContacts?readMask=${FIELDS}&pageSize=1000`, key: "otherContacts", check: true },
] as const;

export function contactsOf(people: Person[], check = false): Contact[] {
  return people.flatMap((p) => {
    const name = p.names?.[0]?.displayName?.trim() ?? "";
    return (p.emailAddresses ?? [])
      .map((e) => e.value?.trim().toLowerCase() ?? "")
      .filter((email) => email.includes("@") && (!check || human(email)))
      .map((email) => ({ email, name }));
  });
}

export async function googleContacts(userId: string): Promise<Contact[]> {
  const accounts = await sql<(GoogleAccount & { scope: string | null })[]>`
    select id, is_main as main, scope from google_accounts where user_id = ${userId} and broken_at is null`;
  const lists = await Promise.all(
    accounts.flatMap((a) =>
      SOURCES.filter((s) => a.scope?.split(" ").includes(s.scope)).map((s) =>
        googleAs<Record<string, Person[] | undefined>>(a, s.url)
          .then((r) => contactsOf(r[s.key] ?? [], "check" in s))
          .catch((err) => (console.error("Contacts:", err), [])),
      ),
    ),
  );
  return lists.flat();
}
