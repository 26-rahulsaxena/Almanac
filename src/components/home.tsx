"use client";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { TodayCard, WhatNowBody } from "./coach";
import { HomeScene } from "./home-scene";
import { TodayTiles, type Counts, type TileTarget } from "./today-tiles";
import type { TileKey } from "@/lib/tiles";

// Home: one card with the next step (What now?) and the rest of today's plan with its timings, then on wide screens
// the full Priorities (children) with the day at a glance (tiles) beside it, on phones the tiles. Phones have
// Priorities in a tab of their own.
export function Home({
  version,
  wide,
  greeting,
  onCalendarChange,
  onOpen,
  tiles,
  onTiles,
  children,
}: {
  version: number;
  wide: boolean;
  greeting: ReactNode;
  onCalendarChange: () => void;
  onOpen: (t: TileTarget) => void;
  tiles: TileKey[];
  onTiles: (t: TileKey[]) => void; // dragged into a new order
  children?: ReactNode;
}) {
  const [nowPick, setNowPick] = useState<string | null>(null); // What now?'s pick, left out of the plan under it
  // The tiles' numbers, read again when the calendar or to-dos change and every 5 minutes.
  const [day, setDay] = useState<Counts | null>(null);
  const shownKey = [...tiles].sort().join(","); // a new order needs no new numbers
  const asked = useRef("");
  useEffect(() => {
    asked.current = shownKey; // a tile switched on reads again: an answer for the tiles before mustn't land after it
    const load = () =>
      fetch(`/api/today?tiles=${shownKey}`)
        .then((r) => (r.ok ? r.json() : null))
        .then((d) => d && asked.current === shownKey && setDay(d))
        .catch(() => {});
    load();
    const id = setInterval(load, 5 * 60_000);
    return () => clearInterval(id);
  }, [version, shownKey]);

  const glance = <TodayTiles c={day} shown={tiles} onOpen={onOpen} onArrange={onTiles} />;
  // What now? and today's plan as one card, so nothing is suggested twice: the plan leaves out What now?'s pick.
  const now = (
    <section aria-label="What now and today's plan" className="relative rounded-2xl border border-line bg-surface p-4">
      <WhatNowBody version={version} onCalendarChange={onCalendarChange} onPick={setNowPick} />
      <div className="mt-3 border-t border-line pt-3">
        <TodayCard version={version} onCalendarChange={onCalendarChange} waiting inDialog skip={nowPick} />
      </div>
    </section>
  );
  // Wide screens get a second column for What now and the tiles; with Today at a glance off (Settings), one column, so
  // Priorities runs the full width under What now.
  const side = wide && tiles.length > 0;
  return (
    // 5.25rem: the header and the space above Home (81 px), so the page itself never scrolls; each column does.
    <div className={`lg:grid lg:h-[calc(100dvh-5.25rem)] lg:gap-6 ${side ? "lg:grid-cols-[minmax(0,1fr)_minmax(0,30rem)]" : "lg:grid-cols-1"}`}>
      <div className="min-w-0 space-y-4 lg:min-h-0 lg:overflow-y-auto lg:pr-1 lg:pb-24">
        {/* The greeting over a picture of the time of day, which the cards below slide up over. */}
        <HomeScene greeting={greeting} />
        {!side && now}
        {wide ? children : glance}
      </div>
      {/* Wide screens: What now and the tiles in their own column, scrolling on its own. */}
      {side && (
        <aside className="min-w-0 space-y-4 lg:min-h-0 lg:overflow-y-auto lg:pb-24">
          {now}
          {glance}
        </aside>
      )}
    </div>
  );
}
