"use client";
import { AnimatePresence, motion } from "motion/react";
import { useEffect, useRef, useState } from "react";
import type { Alert } from "@/app/api/alerts/route";
import { Emph } from "./coach";
import { useDialog } from "./use-dialog";

// A push (the service worker posts "check-alerts") or coming back to the tab checks at once; this is the fallback.
const CHECK_MS = 60_000;
// Check-ins start as a pop-up with a soft chime; unanswered after this long, they take the whole screen with an alarm.
// Reminders follow the user's stages instead: pop-ups at the reminder and snooze times, full screen at the start.
const ESCALATE_MS = 60_000;
const CHIME_EVERY_MS = 8_000;
const ALARM_EVERY_MS = 1_500;
const ALARM_FOR_MS = 10 * 60_000; // then the screen stays, but goes quiet

function tone(ctx: AudioContext, freq: number, at: number, length: number, type: OscillatorType, volume: number) {
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.type = type;
  osc.frequency.value = freq;
  gain.gain.setValueAtTime(0.0001, at);
  gain.gain.exponentialRampToValueAtTime(volume, at + 0.015);
  gain.gain.exponentialRampToValueAtTime(0.0001, at + length);
  osc.connect(gain).connect(ctx.destination);
  osc.start(at);
  osc.stop(at + length + 0.05);
}
// Made in the browser, no sound files. Soft two-note chime for the pop-up…
const chime = (ctx: AudioContext) => [880, 1318.5].forEach((f, i) => tone(ctx, f, ctx.currentTime + i * 0.18, 0.7, "sine", 0.3));
// …and a sharp, fast four-beep alarm for full screen.
const alarm = (ctx: AudioContext) => [1046, 1480, 1046, 1480].forEach((f, i) => tone(ctx, f, ctx.currentTime + i * 0.16, 0.12, "square", 0.22));

type Answer = { label: string; action: string; primary?: boolean };
function answersFor(a: Alert): Answer[] {
  if (a.kind === "reminder")
    return [
      { label: a.alarm ? "I'm on it" : "Got it", action: "done", primary: true },
      { label: `Snooze ${a.snooze ?? 5} min`, action: "snooze" },
    ];
  if (a.ask === "start")
    return [
      { label: "Starting now", action: "doing", primary: true },
      { label: "Ask again in 5 min", action: "snooze" },
    ];
  return [
    { label: "Yes, it's done", action: "done", primary: true },
    { label: "Need 30 more min", action: "more" },
    { label: "Ask again in 5 min", action: "snooze" },
  ];
}

// Reminders and check-ins inside the open app: a pop-up with a chime, or the whole screen with an alarm (an event
// starting now, or a check-in unanswered for a minute). Snoozed and repeated ones come back the same way. Works even
// where notifications are blocked. Sound plays in a background tab too, but browsers only allow it after you've
// clicked or typed on the page once.
export function FullScreenAlert({ onChanged }: { onChanged: () => void }) {
  const [alerts, setAlerts] = useState<Alert[]>([]);
  const [now, setNow] = useState(() => Date.now());
  const [soundOn, setSoundOn] = useState(false);
  const audio = useRef<AudioContext | null>(null);

  useEffect(() => {
    const unlock = () => {
      audio.current ??= new AudioContext();
      audio.current.resume().then(() => setSoundOn(true), () => {});
    };
    window.addEventListener("pointerdown", unlock);
    window.addEventListener("keydown", unlock);

    const check = () =>
      fetch("/api/alerts")
        .then((r) => (r.ok ? r.json() : null))
        .then((list: Alert[] | null) => list && setAlerts(list))
        .catch(() => {});
    check();
    // Hidden tabs don't ask: each ask is a server call, and a tab left open all day made thousands.
    const timer = setInterval(() => document.visibilityState === "visible" && check(), CHECK_MS);
    const onMessage = (e: MessageEvent) => e.data === "check-alerts" && check();
    const onVisible = () => document.visibilityState === "visible" && check();
    navigator.serviceWorker?.addEventListener("message", onMessage);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      window.removeEventListener("pointerdown", unlock);
      window.removeEventListener("keydown", unlock);
      clearInterval(timer);
      navigator.serviceWorker?.removeEventListener("message", onMessage);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, []);

  const current = alerts[0];
  // Each check returns a fresh list; keep going on the same alert, but start over when it comes back (new sentAt).
  const currentId = current && `${current.id}@${current.sentAt}`;
  const escalates = current?.kind === "checkin";
  const full = !!current && (!!current.alarm || (escalates && now - +new Date(current.sentAt) >= ESCALATE_MS));

  // A clock for the escalation, ticking only while something is waiting.
  useEffect(() => {
    if (!currentId) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [currentId]);

  // Sound: chime for a minute while it's a pop-up, alarm once it's full screen.
  useEffect(() => {
    if (!currentId) return;
    const play = () => audio.current?.state === "running" && (full ? alarm : chime)(audio.current);
    play();
    const started = Date.now();
    const soundFor = full ? ALARM_FOR_MS : ESCALATE_MS;
    const timer = setInterval(() => (Date.now() - started < soundFor ? play() : clearInterval(timer)), full ? ALARM_EVERY_MS : CHIME_EVERY_MS);
    return () => clearInterval(timer);
  }, [currentId, full, soundOn]);

  // The tab title flashes, so it's noticed from another tab.
  useEffect(() => {
    if (!current) return;
    const original = document.title;
    let on = false;
    const timer = setInterval(() => {
      on = !on;
      document.title = on ? `⏰ ${current.title}` : original;
    }, 1000);
    return () => {
      clearInterval(timer);
      document.title = original;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- restart only for a different alert
  }, [currentId]);

  async function answer(action: string) {
    if (!current) return;
    setAlerts((a) => a.slice(1));
    const url = current.kind === "reminder" ? "/api/reminders/ack" : "/api/priorities/answer";
    await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id: current.id, action }) }).catch(() => {});
    if (current.kind === "checkin") onChanged();
  }

  const left = alerts.length - 1;
  const secondsLeft = current && escalates ? Math.max(0, Math.ceil((+new Date(current.sentAt) + ESCALATE_MS - now) / 1000)) : null;
  return (
    <AnimatePresence>
      {current &&
        (full ? (
          <FullScreen key={`full-${currentId}`} alert={current} left={left} onAnswer={answer} />
        ) : (
          <PopUp key={`pop-${currentId}`} alert={current} left={left} secondsLeft={secondsLeft} soundOn={soundOn} onAnswer={answer} />
        ))}
    </AnimatePresence>
  );
}

type ViewProps = { alert: Alert; left: number; onAnswer: (action: string) => void };
const label = (a: Alert, left: number) =>
  `${a.alarm ? "Starting now" : a.kind === "reminder" ? "Reminder" : "Check-in"}${left > 0 ? ` · ${left} more after this` : ""}`;

// A card in the middle of the screen, with everything behind it blurred (and not clickable) until it's answered.
// Doesn't move focus, so a key press mid-typing doesn't answer it by accident.
// secondsLeft: countdown to full screen, for check-ins only.
function PopUp({ alert, left, secondsLeft, soundOn, onAnswer }: ViewProps & { secondsLeft: number | null; soundOn: boolean }) {
  return (
    <motion.div
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      transition={{ duration: 0.2 }}
      className="fixed inset-0 z-[65] grid place-items-center bg-ink/20 p-4 backdrop-blur-md"
    >
      <motion.div
        role="alert"
        initial={{ opacity: 0, y: 16, scale: 0.94 }}
        animate={{ opacity: 1, y: 0, scale: 1 }}
        exit={{ opacity: 0, y: 8, scale: 0.97 }}
        transition={{ type: "spring", damping: 22, stiffness: 300 }}
        className="relative w-full max-w-md overflow-hidden rounded-3xl border border-accent/50 bg-surface p-5 shadow-2xl"
      >
        {secondsLeft !== null && (
          <motion.span
            aria-hidden
            className="absolute inset-x-0 top-0 h-1 origin-left bg-accent"
            initial={{ scaleX: 1 }}
            animate={{ scaleX: 0 }}
            transition={{ duration: secondsLeft, ease: "linear" }}
          />
        )}
        <p className="font-mono text-[10px] uppercase tracking-[0.25em] text-accent">{label(alert, left)}</p>
        <p className="mt-1.5 break-words font-serif text-2xl leading-snug">{alert.title}</p>
        <p className="mt-1 text-sm text-muted">
          <Emph text={alert.body} />
        </p>
        <div className="mt-3 flex flex-wrap gap-1.5">
          {answersFor(alert).map((a) => (
            <button
              key={a.action}
              type="button"
              onClick={() => onAnswer(a.action)}
              className={`rounded-full px-3.5 py-1.5 text-sm ${a.primary ? "bg-accent font-medium text-white" : "border border-line hover:border-ink/40"}`}
            >
              {a.label}
            </button>
          ))}
        </div>
        {(secondsLeft !== null || !soundOn) && (
          <p className="mt-2 text-xs text-muted">
            {secondsLeft !== null && `Goes full screen in ${secondsLeft}s if not answered.`}
            {!soundOn && " Click anywhere on the page once to allow sound."}
          </p>
        )}
      </motion.div>
    </motion.div>
  );
}

// The whole screen, with focus, until it's answered. Esc = ask again later, never silently dismissed.
function FullScreen({ alert, left, onAnswer }: ViewProps) {
  const answers = answersFor(alert);
  const ref = useDialog<HTMLDivElement>(() => onAnswer("snooze"));
  return (
    <motion.div
      ref={ref}
      role="alertdialog"
      aria-modal="true"
      aria-labelledby="alert-title"
      aria-describedby="alert-when"
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      className="fixed inset-0 z-[70] grid place-items-center overflow-hidden bg-[#141210] px-6 text-[#f6f1e7]"
    >
      {/* Ripples from the centre, so it reads as "now" even from across the room. */}
      {[0, 1, 2].map((i) => (
        <motion.span
          key={i}
          aria-hidden
          className="pointer-events-none absolute size-[40vmin] rounded-full border-2 border-accent"
          initial={{ scale: 0.4, opacity: 0.7 }}
          animate={{ scale: 3.2, opacity: 0 }}
          transition={{ duration: 2.4, repeat: Infinity, delay: i * 0.8, ease: "easeOut" }}
        />
      ))}
      <motion.div
        initial={{ scale: 0.85, y: 30, opacity: 0 }}
        animate={{ scale: 1, y: 0, opacity: 1 }}
        transition={{ type: "spring", damping: 14, stiffness: 240 }}
        className="relative max-w-3xl text-center"
      >
        <p className="font-mono text-xs uppercase tracking-[0.35em] text-accent">{label(alert, left)}</p>
        <h2 id="alert-title" className="mt-5 break-words font-serif text-5xl leading-tight sm:text-7xl">
          {alert.title}
        </h2>
        <p id="alert-when" className="mt-5 text-lg text-[#f6f1e7]/75 sm:text-xl">
          {alert.body}
        </p>
        <div className="mt-10 flex flex-wrap justify-center gap-3">
          {answers.map((a) => (
            <button
              key={a.action}
              type="button"
              data-autofocus={a.primary || undefined}
              onClick={() => onAnswer(a.action)}
              className={`rounded-full px-8 py-3.5 text-lg focus-visible:outline-none focus-visible:ring-4 ${
                a.primary ? "bg-accent font-medium text-white focus-visible:ring-accent/40" : "border border-[#f6f1e7]/30 hover:border-[#f6f1e7]/60 focus-visible:ring-[#f6f1e7]/30"
              }`}
            >
              {a.label}
            </button>
          ))}
        </div>
      </motion.div>
    </motion.div>
  );
}
