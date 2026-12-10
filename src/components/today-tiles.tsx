"use client";
import { motion } from "motion/react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Box } from "./fold";
import { setHomeTiles } from "@/app/actions";
import { cleanTiles, DEFAULT_TILES, moveTile, TILES, type TileKey } from "@/lib/tiles";
import type { TodayCounts } from "@/lib/today";

export type Counts = TodayCounts;
export type TileTarget = "calendar" | "mail" | "todo" | "priorities";

const hours = (m: number) => (m < 60 ? `${m}m` : `${Math.floor(m / 60)}h${m % 60 ? ` ${m % 60}m` : ""}`);
const span = (m: number) => (m < 60 ? `${m}m` : m < 1440 ? `${Math.round(m / 60)}h` : `${Math.round(m / 1440)}d`);

const RED = "var(--sev-critical)";
const AMBER = "var(--sev-medium)";
const GREEN = "var(--sev-low)";
const clock = (m: number) => { const h = Math.floor(m / 60) % 24; return `${h % 12 || 12} ${h < 12 ? "am" : "pm"}`; };

// One tile: where it opens, its number, what it is, a note after it, a line under it, a colour for the whole tile
// when it needs your eye (tone) or for the number only (ink), and a small picture (art: under the text; side: beside the number).
// Status colours darkened toward the text colour, so amber on a light tile is still readable (4.5:1).
const deep = (c?: string) => c && `color-mix(in srgb, ${c} 70%, var(--ink))`;
type Tile = { to: TileTarget; value: string; label: string; note?: string; sub?: [string, string]; tone?: string; ink?: string; art?: ReactNode; side?: ReactNode };
function tile(k: TileKey, c: Counts | null): Tile {
  const n = (v?: number) => (v === undefined ? "–" : String(v)); // undefined: still loading (a tile just switched on)
  const bar = (booked: boolean) => c?.busy && c.nowMin !== undefined ? <DayBar busy={c.busy} now={c.nowMin} day={c.day ?? [480, 1320]} booked={booked} /> : undefined;
  switch (k) {
    case "events": return { to: "calendar", value: n(c?.events), label: c?.events === 1 ? "event today" : "events today" };
    case "booked": return { to: "calendar", value: c ? hours(c.minutes) : "–", label: "booked today", art: bar(true) };
    case "free": return { to: "calendar", value: c?.free === undefined ? "–" : hours(c.free), label: "free time left today", art: bar(false) };
    case "found": return { to: "mail", value: n(c?.found), label: "found in email" };
    case "todos": return { to: "todo", value: n(c?.todos), label: "to-dos due today", note: c?.overdue ? `${c.overdue} overdue` : undefined };
    case "owed": return { to: "mail", value: n(c?.owed), label: "waiting for your reply" };
    case "waiting": return { to: "mail", value: n(c?.waiting), label: "waiting for a reply" };
    case "done": {
      const by = c?.done !== undefined && c.lastWeek !== undefined ? c.done - c.lastWeek : undefined;
      const sub: [string, string] | undefined = by === undefined ? undefined : by > 0 ? [`↑ ${by} more than last week`, GREEN] : by < 0 ? [`↓ ${-by} fewer than last week`, RED] : ["same as last week", "var(--muted)"];
      return { to: "priorities", value: n(c?.done), label: "done this week", sub, art: c?.week7 && <Bars days={c.week7} /> };
    }
    case "ontime": {
      if (!c?.due) return { to: "priorities", value: "–", label: "on time, last 30 days" };
      const pct = Math.round(((c.met ?? 0) / c.due) * 100);
      const tone = pct >= 80 ? GREEN : pct >= 50 ? AMBER : RED;
      return { to: "priorities", value: `${pct}%`, label: "on time, last 30 days", note: `${c.met} of ${c.due}`, side: <Ring pct={pct} color={tone} />, ink: tone };
    }
    case "next": {
      if (!c?.next) return { to: "priorities", value: "–", label: c?.next === null ? "no deadline ahead" : "next deadline" };
      const mins = Math.max(0, c.next.mins);
      return { to: "priorities", value: `in ${span(mins)}`, label: c.next.title, tone: mins < 120 ? RED : mins < 1440 ? AMBER : undefined };
    }
    case "meetings": return { to: "calendar", value: n(c?.meetings), label: c?.meetings === 1 ? "meeting, next 7 days" : "meetings, next 7 days", note: c?.meetingMins ? hours(c.meetingMins) : undefined };
    case "vip": {
      const roles = c?.vipRoles ?? [];
      return { to: "priorities", value: n(c?.vip), label: roles.length === 1 ? `from your ${roles[0]}` : "from important people", side: roles.length ? <Faces roles={roles} /> : undefined };
    }
    case "streak": return { to: "priorities", value: n(c?.streak), label: c?.streak === 1 ? "day in a row" : "days in a row", art: c?.week7 && <Dots days={c.week7} /> };
  }
}

// Today over your day's hours (About you; wider if events or now fall outside): busy events over it, a line at now.
// Free time: the free part green; time booked: the busy part in the accent colour.
function DayBar({ busy, now, day, booked }: { busy: [number, number][]; now: number; day: [number, number]; booked: boolean }) {
  const from = Math.floor(Math.min(day[0], now, ...busy.map((b) => b[0])) / 60) * 60;
  const to = Math.ceil(Math.max(day[1], now, ...busy.map((b) => b[1])) / 60) * 60;
  const at = (m: number) => `${((m - from) / (to - from)) * 100}%`;
  return (
    <span aria-hidden className="mt-2 block">
      <span className="relative block">
        <span className="relative block h-2 overflow-hidden rounded-full" style={{ background: booked ? "var(--line)" : "color-mix(in srgb, var(--sev-low) 35%, transparent)" }}>
          {busy.map(([s, e], i) => (
            <span key={i} className="absolute inset-y-0" style={{ left: at(s), width: `calc(${at(e)} - ${at(s)})`, background: booked ? "var(--accent)" : "var(--line)" }} />
          ))}
        </span>
        <span className="absolute -inset-y-0.5 w-0.5 rounded-full bg-ink" style={{ left: at(now) }} />
      </span>
      <span className="mt-0.5 flex justify-between text-[10px] text-muted">
        <span>{clock(from)}</span>
        <span>{clock(to)}</span>
      </span>
    </span>
  );
}

// A ring filled to pct.
function Ring({ pct, color }: { pct: number; color: string }) {
  const r = 15;
  const round = 2 * Math.PI * r;
  return (
    <svg aria-hidden className="size-9 shrink-0 -rotate-90" viewBox="0 0 40 40">
      <circle cx="20" cy="20" r={r} fill="none" stroke="var(--line)" strokeWidth="5" />
      <circle cx="20" cy="20" r={r} fill="none" stroke={color} strokeWidth="5" strokeLinecap="round" strokeDasharray={`${(pct / 100) * round} ${round}`} />
    </svg>
  );
}

// The last 7 days' finished things as little bars, today in the accent colour.
function Bars({ days }: { days: number[] }) {
  const most = Math.max(1, ...days);
  return (
    <span aria-hidden className="mt-2 flex h-5 items-end gap-0.5">
      {days.map((d, i) => (
        <span key={i} className="flex-1 rounded-sm" style={{ height: d ? `${30 + (70 * d) / most}%` : "3px", background: i === 6 ? "var(--accent)" : d ? "var(--muted)" : "var(--line)" }} />
      ))}
    </span>
  );
}

// The last 7 days as dots, filled on days with something done.
function Dots({ days }: { days: number[] }) {
  return (
    <span aria-hidden className="mt-2 flex gap-1">
      {days.map((d, i) => (
        <span key={i} className="size-2.5 rounded-full border-[1.5px]" style={{ borderColor: d ? "var(--accent)" : "var(--line)", background: d ? "var(--accent)" : "transparent" }} />
      ))}
    </span>
  );
}

// Important people's roles as overlapping initials (up to 3).
function Faces({ roles }: { roles: string[] }) {
  return (
    <span aria-hidden className="flex">
      {roles.slice(0, 3).map((r) => (
        <span key={r} title={r} className="-ml-1.5 grid size-6 place-items-center rounded-full border-2 border-surface text-[10px] font-medium text-accent first:ml-0" style={{ background: "color-mix(in srgb, var(--accent) 15%, var(--surface))" }}>
          {r[0].toUpperCase()}
        </span>
      ))}
    </span>
  );
}

const LABEL = new Map<TileKey, string>(TILES);
// Tiles with a bar, a chart or a title to read take two columns; the rest one.
const WIDE = new Set<TileKey>(["booked", "free", "done", "next"]);
const STEP: Record<string, number> = { ArrowLeft: -1, ArrowUp: -1, ArrowRight: 1, ArrowDown: 1 };

// At a glance, on Home (beside Priorities on wide screens): the tiles you picked in Settings → General → Home screen, in your order. Each
// opens where it's from. Arrange: drag a tile onto another's place (or move it with the arrow keys), then Done;
// each drop is saved (onArrange). c: the numbers (null while loading), read by Home.
export function TodayTiles({ c, shown, onOpen, onArrange }: { c: Counts | null; shown: TileKey[]; onOpen: (t: TileTarget) => void; onArrange: (t: TileKey[]) => void }) {
  const [arranging, setArranging] = useState(false);
  const [held, setHeld] = useState<TileKey | null>(null);
  const [order, setOrder] = useState<TileKey[] | null>(null); // while one is held
  const keys = order ?? shown;
  const list = useRef<HTMLUListElement>(null);
  // While a tile is held: follow the pointer on the whole window (a tile moved in the page loses the pointer, so
  // its own events stop), and on letting go save the order as it stands on screen.
  useEffect(() => {
    const ul = list.current;
    if (!held || !ul) return;
    const move = (e: PointerEvent) => {
      // The slot under the pointer, from the grid's layout (offsets skip the tiles' sliding animation).
      const r = ul.getBoundingClientRect();
      const [x, y] = [e.clientX - r.left, e.clientY - r.top];
      const at = [...ul.children].findIndex((li) => {
        const el = li as HTMLElement;
        return x >= el.offsetLeft && x < el.offsetLeft + el.offsetWidth && y >= el.offsetTop && y < el.offsetTop + el.offsetHeight;
      });
      if (at >= 0) setOrder((o) => (o && o[at] !== held ? moveTile(o, held, at) : o));
    };
    const up = () => {
      const next = [...ul.children].map((li) => (li as HTMLElement).dataset.tile as TileKey);
      setHeld(null);
      setOrder(null);
      if (next.join() !== shown.join()) onArrange(next);
    };
    addEventListener("pointermove", move);
    addEventListener("pointerup", up);
    addEventListener("pointercancel", up);
    return () => {
      removeEventListener("pointermove", move);
      removeEventListener("pointerup", up);
      removeEventListener("pointercancel", up);
    };
  }, [held, shown, onArrange]);
  if (!shown.length) return null;
  function drop(next: TileKey[]) {
    setHeld(null);
    setOrder(null);
    if (next.join() !== shown.join()) onArrange(next);
  }
  return (
    <Box
      title="Today at a glance"
      extra={
        arranging ? (
          <button type="button" onClick={() => setArranging(false)} className="rounded-full border border-line px-3 py-1 text-xs hover:border-ink/40">
            Done
          </button>
        ) : (
          <button type="button" aria-label="Arrange the tiles" title="Arrange the tiles" onClick={() => setArranging(true)} className="grid size-8 place-items-center rounded-full text-muted hover:bg-ink/10 hover:text-ink">
            <svg className="size-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
              <path d="M4 20h4L18.5 9.5a2.83 2.83 0 0 0-4-4L4 16v4" />
              <path d="M13.5 6.5l4 4" />
            </svg>
          </button>
        )
      }
    >
      {arranging && <p className="mb-2 text-xs text-muted">Drag a tile to a new place, or select it and use the arrow keys.</p>}
      {/* Each row only as tall as its tallest tile; dense fills the gap a wide tile would leave at a row's end. */}
      <ul ref={list} aria-busy={!c} className="relative grid grid-flow-row-dense grid-cols-2 gap-2 sm:grid-cols-4 md:grid-cols-6 lg:grid-cols-4">
        {keys.map((k, i) => {
          const { to, value, label, note, sub, tone, ink, art, side } = tile(k, c);
          return (
            <motion.li key={k} layout transition={{ type: "spring", stiffness: 500, damping: 40 }} data-tile={k} className={`@container relative min-w-0 ${WIDE.has(k) ? "col-span-2" : ""} ${held === k ? "z-10" : ""}`}>
              <button
                type="button"
                aria-label={arranging ? `Move ${LABEL.get(k)}: drag, or use the arrow keys` : undefined}
                onClick={() => !arranging && onOpen(to)}
                onPointerDown={
                  arranging
                    ? () => {
                        setHeld(k);
                        setOrder(keys);
                      }
                    : undefined
                }
                onKeyDown={
                  arranging
                    ? (e) => {
                        if (!STEP[e.key]) return;
                        e.preventDefault();
                        drop(moveTile(keys, k, i + STEP[e.key]));
                      }
                    : undefined
                }
                className={`flex h-full w-full flex-col justify-center rounded-2xl border bg-surface px-3 py-2.5 text-left transition-[box-shadow,transform] ${
                  arranging ? "cursor-grab touch-none select-none border-dashed border-ink/30 active:cursor-grabbing" : "border-line hover:border-ink/40"
                } ${held === k ? "scale-105 shadow-lg ring-2 ring-accent" : ""}`}
                style={tone ? { borderColor: tone, background: `color-mix(in srgb, ${tone} 10%, var(--surface))` } : undefined}
              >
                {arranging && (
                  <svg className="absolute top-2 right-2 size-3.5 text-muted" viewBox="0 0 24 24" fill="currentColor" aria-hidden>
                    {[6, 12, 18].flatMap((y) => [9, 15].map((x) => <circle key={`${x}-${y}`} cx={x} cy={y} r="1.6" />))}
                  </svg>
                )}
                <span className="flex items-start justify-between gap-2">
                  <span className={`block font-serif text-2xl leading-none ${c ? "" : "text-muted"}`} style={{ color: deep(tone ?? ink) }}>
                    {value}
                  </span>
                  {/* Only where it fits beside the number; the number already says it. */}
                  {side && <span className="hidden shrink-0 @[7.5rem]:block">{side}</span>}
                </span>
                {/* Number, words and picture kept together in the tile's middle; each on its own line, so nothing runs
                    into anything else. */}
                <span className="mt-1 block min-w-0">
                  <span className="line-clamp-2 block text-xs break-words text-muted">{label}</span>
                  {note && <span className="block truncate text-xs text-accent">{note}</span>}
                  {sub && (
                    <span className="mt-0.5 block truncate text-xs" style={{ color: sub[1] }}>
                      {sub[0]}
                    </span>
                  )}
                </span>
                {art}
              </button>
            </motion.li>
          );
        })}
      </ul>
    </Box>
  );
}

const LAST_TILES = "almanac:tiles-before-off";

// Settings → General → Home screen: Today at a glance on or off (off: no tiles saved), then a box per tile. Saved at
// once; tiles: what Home shows now.
export function HomeTileSettings({ tiles, onChange }: { tiles: TileKey[]; onChange: (t: TileKey[]) => void }) {
  const [error, setError] = useState(false);
  // The tiles you had before switching it off, brought back when it's switched on again (kept on this device, so a
  // reload or reopening Settings doesn't lose them).
  const [last, setLast] = useState<TileKey[]>(() => {
    if (tiles.length) return tiles;
    try {
      const saved = cleanTiles(JSON.parse(localStorage.getItem(LAST_TILES) ?? "null"));
      return saved?.length ? saved : DEFAULT_TILES;
    } catch {
      return DEFAULT_TILES;
    }
  });
  function save(next: TileKey[]) {
    const before = tiles;
    onChange(next);
    setError(false);
    setHomeTiles(next).catch(() => {
      onChange(before);
      setError(true);
    });
  }
  const toggle = (k: TileKey, on: boolean) => save(on ? [...tiles, k] : tiles.filter((t) => t !== k)); // a new one goes last; drag it on Home
  function glance(on: boolean) {
    if (!on) {
      setLast(tiles);
      localStorage.setItem(LAST_TILES, JSON.stringify(tiles));
    }
    save(on ? last : []);
  }
  return (
    <fieldset className="mt-1 grid gap-2 text-sm sm:grid-cols-2">
      <legend className="sr-only">Tiles on Home</legend>
      <label className="flex items-center gap-2 font-medium sm:col-span-2">
        <input type="checkbox" role="switch" className="accent-[var(--accent)]" checked={tiles.length > 0} onChange={(e) => glance(e.target.checked)} />
        Show Today at a glance
      </label>
      {tiles.length > 0 &&
        TILES.map(([k, label]) => (
          <label key={k} className="flex items-center gap-2">
            <input type="checkbox" className="accent-[var(--accent)]" checked={tiles.includes(k)} onChange={(e) => toggle(k, e.target.checked)} />
            {label}
          </label>
        ))}
      {error && (
        <p role="alert" className="text-xs text-accent sm:col-span-2">
          Couldn&apos;t save. Try again.
        </p>
      )}
    </fieldset>
  );
}
