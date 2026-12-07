// Important people: someone you mark (your boss, a client, your HOD) gets a role, and their email requests and
// meetings with them rank one level higher in Priorities and come first in Email. Kept in the `people` table
// (role set = important). Scan my email (people-scan.ts) reads only Gmail's headers (From, To, Cc, never the email text) of recent
// mail to suggest who to mark: no AI.

import { sql } from "./db";
import { header, skip, type Part } from "./mail-parse";

const SUGGESTIONS = 12;

export type Important = { email: string; name: string; role: string };
export type Suggestion = { email: string; name: string; role: string | null; sent: number; received: number; requests: number };
export type Meta = { internalDate: string; payload: Part };
export type Tally = { name: string; sent: number; received: number; last: number };

export const importantPeople = (userId: string) =>
  sql<Important[]>`select email, name, role from people where user_id = ${userId} and role is not null order by role, name, email`;

// Who's important, by address (or by name, for to-dos from before the address was kept): the person, or none.
export function personFinder(list: Important[]) {
  const byEmail = new Map(list.map((p) => [p.email, p]));
  const byName = new Map(list.filter((p) => p.name.trim()).map((p) => [p.name.trim().toLowerCase(), p]));
  return (email?: string | null, name?: string | null) => (email && byEmail.get(email.toLowerCase())) || (name && byName.get(name.trim().toLowerCase())) || undefined;
}

// A role guessed from how someone signs ("Dr. Mehta, HOD CSE", "dean.academics@…"), for Scan my email.
const GUESS: [RegExp, string][] = [
  [/\bhod\b|head of (the )?dep/i, "HOD"],
  [/\bdean\b/i, "Dean"],
  [/\bprincipal\b/i, "Principal"],
  [/\bdirector\b/i, "Director"],
  [/\bregistrar\b/i, "Registrar"],
  [/\bmanager\b/i, "Manager"],
  [/\bceo\b|chief executive/i, "CEO"],
  [/\bfounder\b/i, "Founder"],
  [/\bteam lead\b/i, "Team lead"],
];
export const guessRole = (name: string, email: string) => GUESS.find(([re]) => re.test(name) || re.test(email.split("@")[0].replace(/[._-]+/g, " ")))?.[1] ?? null;

// '"Shah, Priya" <P@x.com>, q@y.com' → [{name: "Shah, Priya", email: "p@x.com"}, {name: "", email: "q@y.com"}]
export function addressList(h: string): { name: string; email: string }[] {
  const out: { name: string; email: string }[] = [];
  const re = /\s*(?:"((?:[^"\\]|\\.)*)"|([^,"<]*?))\s*<([^>\s]+@[^>\s]+)>|([^\s,;<>"]+@[^\s,;<>"]+)/g;
  for (let m; (m = re.exec(h)); ) {
    const email = (m[3] ?? m[4]).toLowerCase().replace(/[.;]+$/, "");
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) continue;
    out.push({ name: (m[1] ?? m[2] ?? "").replace(/\\(.)/g, "$1").trim(), email });
  }
  return out;
}

// Emails into counts per person. mine: your own addresses (an email from one of them was sent by you).
// A name is only taken when it isn't just the address again.
export function tally(msgs: Meta[], mine: Set<string>, into = new Map<string, Tally>()) {
  const add = (email: string, name: string, at: number, sent: boolean) => {
    if (mine.has(email)) return;
    const t = into.get(email) ?? { name: "", sent: 0, received: 0, last: 0 };
    if (name && !name.includes("@") && (!t.name || at >= t.last)) t.name = name;
    if (sent) t.sent++;
    else t.received++;
    t.last = Math.max(t.last, at);
    into.set(email, t);
  };
  for (const m of msgs) {
    const at = +m.internalDate;
    const [from] = addressList(header(m.payload, "From"));
    if (!from) continue;
    if (mine.has(from.email)) {
      for (const to of addressList(`${header(m.payload, "To")}, ${header(m.payload, "Cc")}`)) add(to.email, to.name, at, true);
    } else if (!skip(m.payload) && !automated(from.email)) add(from.email, from.name, at, false);
  }
  return into;
}

// A company's address rather than a person's ("service@updates.paypal.com", "partner@rapido.bike"): left out when
// they only ever wrote to you (someone you've written to counts whatever their address).
const ROLE = /^(partner|service|support|info|connect|hello|hi|team|alerts?|billing|orders?|receipts?|news(letter)?|updates?|marketing|accounts?|security|help|care|contact|notifications?|notify|mailer|bounces?|feedback|offers?|deals|promo(tions)?|rewards|statements?|transactions?|admin|sales|noreply|auto|system|digest|invoices?|payments?)([._-]|$)/;
const MAILER = /^(updates?|mail|email|e|em|news|notify|notifications?|info|alerts?|mailer|marketing|txn|transactional)./;
export const automated = (email: string) => {
  const [local, domain = ""] = email.split("@");
  return ROLE.test(local) || MAILER.test(domain);
};

// A person's address, not a company's or a machine-made one ("x_unsub_e371f581-…@customer.io", "32.mrtvgrtvif…@").
// Unsubscribing sends an email, so such addresses can even show up as "sent".
export const human = (email: string) => {
  const [local, domain = ""] = email.split("@");
  return !automated(email) && local.length <= 30 && !/unsub|bounce|[0-9a-f]{12,}|[a-z0-9]{25,}/i.test(local) && !/unsub|bounce/i.test(domain);
};

// Ranks what a scan found; skip: already marked (or hidden). requests: emails Almanac found asking something of you.
export function suggest(found: Map<string, Tally>, skipped: Set<string>, requests: Map<string, number>): Suggestion[] {
  return [...found]
    .filter(([email]) => !skipped.has(email))
    .map(([email, t]) => ({ email, name: t.name, role: guessRole(t.name, email), sent: t.sent, received: t.received, requests: requests.get(email) ?? 0 }))
    .sort((a, b) => Number(!!b.role) - Number(!!a.role) || b.requests * 3 + b.sent * 2 + b.received - (a.requests * 3 + a.sent * 2 + a.received))
    .slice(0, SUGGESTIONS);
}
