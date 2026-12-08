"use client";
import { useId, useState, type KeyboardEvent } from "react";
import { matchPeople, nameFor } from "@/lib/compare-people";

// A box to type a name or an email in, with the people matching it underneath, narrowing letter by letter
// (matchPeople). ↑/↓ highlight one; Enter or a click picks it (onPick). Every other key, and Enter with no list, goes
// to onKey, told whether the list is showing. Used by Compare with and by an event's Guests.
export function PeopleCombo({
  people,
  skip,
  value,
  onText,
  onPick,
  onKey,
  onBlur,
  ...input
}: {
  people: { email: string; name: string }[];
  skip: string[]; // already picked: not suggested again
  value: string;
  onText: (v: string) => void;
  onPick: (email: string) => void;
  onKey?: (e: KeyboardEvent<HTMLInputElement>, listOpen: boolean) => void;
  onBlur?: () => void;
  id?: string;
  "aria-label"?: string;
  placeholder: string;
  className: string;
}) {
  const list = useId();
  const [open, setOpen] = useState(false); // while the box has focus
  const [at, setAt] = useState(0); // the highlighted one (arrow keys or the pointer)
  const shown = open ? matchPeople(people, value, skip) : [];
  const cur = Math.min(at, shown.length - 1);
  const pick = (email: string) => {
    onPick(email);
    setAt(0);
  };
  return (
    <>
      <input
        {...input}
        role="combobox"
        aria-haspopup="listbox" // with aria-expanded, a panel's Escape (use-dialog.ts) leaves the open list to close first
        aria-expanded={shown.length > 0}
        aria-controls={list}
        aria-autocomplete="list"
        aria-activedescendant={shown.length ? `${list}-${cur}` : undefined}
        inputMode="email"
        autoComplete="off"
        value={value}
        onFocus={() => setOpen(true)}
        onBlur={() => {
          setOpen(false);
          onBlur?.();
        }}
        onChange={(e) => {
          onText(e.target.value);
          setAt(0);
          setOpen(true);
        }}
        onKeyDown={(e) => {
          if (shown.length && (e.key === "ArrowDown" || e.key === "ArrowUp")) {
            e.preventDefault();
            setAt((cur + (e.key === "ArrowDown" ? 1 : -1) + shown.length) % shown.length);
          } else if (shown.length && e.key === "Enter") {
            e.preventDefault();
            pick(shown[cur].email);
          } else if (shown.length && e.key === "Escape") setOpen(false);
          else onKey?.(e, shown.length > 0);
        }}
      />
      {shown.length > 0 && (
        <ul id={list} role="listbox" aria-label="People" className="mt-1 overflow-hidden rounded-lg border border-line bg-surface py-1">
          {shown.map((p, i) => (
            <li
              key={p.email}
              id={`${list}-${i}`}
              role="option"
              aria-selected={i === cur}
              onMouseDown={(e) => (e.preventDefault(), pick(p.email))} // before the box loses focus and closes the list
              onMouseEnter={() => setAt(i)}
              className={`cursor-pointer px-3 py-1.5 text-sm ${i === cur ? "bg-ink/5" : ""}`}
            >
              <span className="block truncate">{nameFor(p.email, p.name)}</span>
              <span className="block truncate text-xs text-muted">{p.email}</span>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
