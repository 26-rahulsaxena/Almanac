// Compare with (the Calendar drawer): people's short names, and the people matching what's typed.

// A short name: the known one without a leading roll number ("28 Samridhi Rai"), else from the address
// ("28-samridhi.rai@x.in" → "Samridhi Rai").
export const nameFor = (email: string, known?: string) =>
  known?.replace(/^[\d\s._-]+/, "") ||
  email.split("@")[0].replace(/^[\d._-]+/, "").split(/[._-]+/).filter(Boolean).map((w) => w[0].toUpperCase() + w.slice(1)).join(" ") ||
  email;

// People whose name (or a word of it) or address starts with what's typed, so the list narrows letter by letter;
// nothing until a letter is typed, and never someone already picked. Up to 8.
export function matchPeople(people: { email: string; name: string }[], typed: string, skip: string[]) {
  const q = typed.trim().toLowerCase();
  if (!q) return [];
  return people
    .filter((p) => {
      if (skip.includes(p.email)) return false;
      const name = nameFor(p.email, p.name).toLowerCase();
      return p.email.toLowerCase().startsWith(q) || name.startsWith(q) || name.split(" ").some((w) => w.startsWith(q));
    })
    .slice(0, 8);
}
