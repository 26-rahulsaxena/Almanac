"use client";
import { motion } from "motion/react";
import { Fold, TURN } from "./fold";
import { FLOW, FLOW_SPRING } from "./phone";
import { useEffect, useState } from "react";
import { removeAccount, setDefaultCalendar, signOutNow, type AlertStages, type MailState } from "@/app/actions";
import { GoogleSignIn, startLink } from "./google-sign-in";
import type { Account, LinkResult } from "@/lib/accounts";
import type { Cal } from "@/lib/calendar";
import { writableOptions } from "./event-panel";
import { Select } from "./select";
import { HomeTileSettings } from "./today-tiles";
import { TILES, type TileKey } from "@/lib/tiles";
import { appBuild, isAndroidApp, LATEST_BUILD } from "@/lib/android-app";
import { AlertStageSettings, forgetDevice, NotifySettings } from "./notify-settings";
import { PlanModeSetting, type PlanMode } from "./suggestions";
import { LookSettings, ThemeMode } from "./theme-toggle";
import { HowItWorks } from "./tour";
import { ImportantPeople } from "./important-people";
import { MailSetting } from "./mail-finds";
import { useDialog } from "./use-dialog";
import { profileLine, type Profile } from "@/lib/profile";

type Tab = "General" | "Alerts" | "Planning" | "App" | "Account";
// The categories, in order, with what's in each.
const GROUPS: [Tab, string][] = [
  ["General", "About you, appearance, how it works, shortcuts"],
  ["Alerts", "Notifications, reminders and alarms"],
  ["Planning", "Planning mode, email, important people"],
  ["Account", "Google accounts, where events go, sign out"],
  ["App", "Almanac for Android"],
];
// What opens when you come back to a category (from allowing Gmail, adding an account, a new app version).
const START: Partial<Record<Tab, string>> = { Planning: "Read my email", Account: "Google accounts" };
type Part = { title: string; hint: string; body: React.ReactNode };

const KEYS: [string, string][] = [
  ["N", "New event"],
  ["K", "Ask Almanac"],
  ["P", "Priorities"],
  ["D W M A", "Day, week, month, agenda"],
  ["T", "Today"],
  ["← →", "Previous / next"],
  ["/", "Search"],
  ["\\", "Menu"],
];

// Every setting in one place: a list of categories, each opening to its parts (a row each, opened in place), in a panel that slides in from the right (the menu drawer
// slides in from the left). Saved values come from the calendar page so they're still
// right when the window is opened again.
export function Settings(props: {
  name: string;
  email: string;
  onClose: () => void;
  stages: AlertStages;
  onStages: (s: AlertStages) => void;
  planMode: PlanMode;
  onPlanMode: (m: PlanMode) => void;
  tiles: TileKey[];
  onTiles: (t: TileKey[]) => void;
  mail: MailState;
  onMail: (m: Partial<MailState>) => void;
  profile: Profile | null;
  onEditProfile: () => void;
  accounts: Account[];
  linked?: LinkResult;
  calendars: Cal[];
  defaultCalendar?: string; // where new events go now
  onDefaultCalendar: (id: string) => void;
  onShareHelp: () => void;
  startTab?: Tab;
}) {
  const [tab, setTab] = useState<Tab | null>(props.startTab ?? null);
  // The part you came back to (from allowing Gmail, adding an account, a new app version) starts open.
  const [open, setOpen] = useState<string | null>((props.startTab && START[props.startTab]) ?? null);
  const ref = useDialog<HTMLElement>(props.onClose);
  const go = (t: Tab | null) => {
    setTab(t);
    setOpen(null);
  };

  const sections: Record<Tab, Part[]> = {
    General: [
      {
        title: "About you",
        hint: profileLine(props.profile) || "Not set yet",
        body: (
          <div className="flex items-start justify-between gap-3">
            <p className="min-w-0 text-sm">{profileLine(props.profile) || "Tell Almanac about your work so priorities fit it."}</p>
            <button type="button" onClick={props.onEditProfile} className="shrink-0 rounded-full border border-line px-3 py-1.5 text-sm hover:border-ink/40">
              {profileLine(props.profile) ? "Edit" : "Set up"}
            </button>
          </div>
        ),
      },
      {
        title: "Appearance",
        hint: "Light, dark, or by time of day",
        body: (
          <>
            <ThemeMode />
            <LookSettings />
          </>
        ),
      },
      { title: "Home screen", hint: props.tiles.length ? `Today at a glance: ${props.tiles.length} of ${TILES.length} tiles` : "Today at a glance is off", body: <HomeTileSettings tiles={props.tiles} onChange={props.onTiles} /> },
      { title: "How Almanac works", hint: "The main ideas on one page", body: <HowItWorks /> },
      {
        title: "Keyboard shortcuts",
        hint: "On a computer",
        body: (
          <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 text-sm">
            {KEYS.map(([k, what]) => (
              <div key={k} className="contents">
                <dt className="font-mono text-xs leading-5 text-muted">{k}</dt>
                <dd>{what}</dd>
              </div>
            ))}
          </dl>
        ),
      },
    ],
    Alerts: [
      { title: "This device", hint: "Notifications on this phone or computer", body: <NotifySettings /> },
      { title: "Reminders and alarms", hint: "What rings before each event", body: <AlertStageSettings initial={props.stages} onChange={props.onStages} /> },
    ],
    Planning: [
      { title: "Planning mode", hint: "How much Almanac plans for you", body: <PlanModeSetting initial={props.planMode} onChange={props.onPlanMode} /> },
      {
        title: "Read my email",
        hint: props.mail.on ? "On" : "Off",
        body: <MailSetting gmail={props.mail.gmail} on={props.mail.on} remind={props.mail.remind} onChange={props.onMail} accounts={props.accounts} />,
      },
      { title: "Important people", hint: "Their requests rank higher", body: <ImportantPeople gmail={props.mail.gmail} /> },
    ],
    App: [
      {
        title: "Almanac for Android",
        hint: isAndroidApp() ? "Updates" : "Download",
        body: isAndroidApp() ? (
          <AppUpdate />
        ) : (
          <>
            <p className="text-sm">
              A real app for your Android phone: reminders arrive even when it&rsquo;s closed, and when an event starts it rings full
              screen, like an alarm clock. Test version, not on the Play Store.
            </p>
            <a href="/download" className="mt-4 inline-block rounded-full bg-ink px-4 py-2 text-sm font-medium text-paper">
              Download the app
            </a>
            <p className="mt-3 text-xs text-muted">Open this on the Android phone itself. On iPhone: open Almanac in Safari, then Share → Add to Home Screen.</p>
          </>
        ),
      },
    ],
    Account: [
      {
        title: "Signed in as",
        hint: props.email,
        body: (
          <div className="flex items-center gap-3">
            <span className="grid size-10 shrink-0 place-items-center rounded-full bg-ink text-sm font-medium uppercase text-paper" aria-hidden>
              {(props.name || props.email)[0]}
            </span>
            <div className="min-w-0">
              {props.name && <p className="truncate text-sm font-medium">{props.name}</p>}
              <p className="truncate text-sm text-muted">{props.email}</p>
            </div>
          </div>
        ),
      },
      {
        title: "Google accounts",
        hint: `${props.accounts.length} connected`,
        body: (
          <>
            <p className="text-sm">Calendars from all of them show together in Almanac, and you can change their events here.</p>
            <GoogleAccounts accounts={props.accounts} linked={props.linked} />
            <button type="button" onClick={props.onShareHelp} className="chip mt-2 text-muted hover:text-ink">
              Can&rsquo;t add one? Share a single calendar instead
            </button>
          </>
        ),
      },
      {
        title: "New events go to",
        hint: props.calendars.find((c) => c.id === props.defaultCalendar)?.name ?? "Not set",
        body: (
          <>
            <p className="text-sm">Also where Almanac adds to-dos and planned time. You can pick another calendar on each new event.</p>
            <Select
              aria-label="New events go to"
              fit
              value={props.defaultCalendar ?? ""}
              placeholder="No calendar you can add to"
              onChange={(id) => {
                props.onDefaultCalendar(id);
                setDefaultCalendar(id).catch(() => {});
              }}
              className="mt-3 w-full rounded-xl border border-line bg-paper px-3 py-2 text-left text-sm"
              options={writableOptions(props.calendars)}
            />
          </>
        ),
      },
      {
        title: "Sign out",
        hint: "From this device",
        body: (
          <>
            <p className="text-sm">Signing out stops notifications on this device. Signing in with any of your accounts opens this same Almanac.</p>
            {/* This device stops getting the account's notifications before the session ends; a slow phone or
                network never holds up signing out for more than 3 seconds. */}
            <form action={async () => { await Promise.race([forgetDevice(), new Promise((r) => setTimeout(r, 3000))]); await signOutNow(); }} className="mt-4">
              <button type="submit" className="w-full whitespace-nowrap rounded-full border border-line px-4 py-2 text-sm font-medium hover:border-ink/40">
                Sign out
              </button>
            </form>
          </>
        ),
      },
    ],
  };
  const parts = tab ? sections[tab] : [];

  return (
    <>
      <motion.div className="fixed inset-0 z-40 bg-ink/25" onClick={props.onClose} initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} aria-hidden />
      <motion.aside
        ref={ref}
        role="dialog"
        aria-modal="true"
        aria-labelledby="settings-title"
        initial={{ x: "105%" }}
        animate={{ x: 0 }}
        exit={{ x: "105%" }}
        transition={{ type: "spring", damping: 32, stiffness: 340 }}
        className="fixed inset-y-0 right-0 z-50 flex w-[min(26rem,92vw)] flex-col border-l border-line bg-paper/95 pb-[env(safe-area-inset-bottom)] pt-[env(safe-area-inset-top)] shadow-2xl"
      >
      <div className="flex items-center gap-2 px-5 pb-4 pt-3">
        {tab && (
          <button type="button" onClick={() => go(null)} aria-label="Back to all settings" className="-ml-2 grid size-10 shrink-0 place-items-center rounded-full text-muted hover:bg-ink/5 hover:text-ink">
            <Chevron className="size-4 rotate-180" />
          </button>
        )}
        <h2 id="settings-title" className="min-w-0 flex-1 truncate font-serif text-2xl">
          {tab ?? "Settings"}
        </h2>
        <button type="button" onClick={props.onClose} aria-label="Close settings" className="grid size-10 shrink-0 place-items-center rounded-full text-muted hover:bg-ink/5 hover:text-ink">
          ✕
        </button>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto overflow-x-hidden px-5 pb-8">
        <motion.div key={tab ?? "all"} custom={tab ? 1 : -1} variants={FLOW} initial="enter" animate="center" transition={FLOW_SPRING}>
        {!tab ? (
          // Every category, each a row that opens it.
          <ul className="divide-y divide-line overflow-hidden rounded-2xl border border-line bg-surface">
            {GROUPS.map(([t, about]) => (
              <li key={t}>
                <button type="button" onClick={() => go(t)} className="flex min-h-14 w-full items-center gap-3 px-4 py-3 text-left transition-colors hover:bg-ink/5">
                  <span className="min-w-0 flex-1">
                    <span className="block text-sm font-medium">{t}</span>
                    <span className="block truncate text-xs text-muted">{about}</span>
                  </span>
                  <Chevron className="size-3.5 shrink-0 text-muted" />
                </button>
              </li>
            ))}
          </ul>
        ) : parts.length === 1 ? (
          <div className="rounded-2xl border border-line bg-surface p-4">{parts[0].body}</div>
        ) : (
          // The category's parts, each a row that opens in place.
          <ul className="divide-y divide-line overflow-hidden rounded-2xl border border-line bg-surface">
            {parts.map((p) => {
              const on = open === p.title;
              const id = `set-${p.title.replace(/\W+/g, "-")}`;
              return (
                <li key={p.title}>
                  <button type="button" onClick={() => setOpen(on ? null : p.title)} aria-expanded={on} aria-controls={id} className="flex min-h-14 w-full items-center gap-3 px-4 py-3 text-left transition-colors hover:bg-ink/5">
                    <span className="min-w-0 flex-1">
                      <span className="block text-sm font-medium">{p.title}</span>
                      <span className="block truncate text-xs text-muted">{p.hint}</span>
                    </span>
                    <Chevron className={`size-3.5 shrink-0 text-muted ${TURN} ${on ? "rotate-90" : ""}`} />
                  </button>
                  <Fold open={on} id={id}>
                    <div className="px-4 pb-4 pt-1">{p.body}</div>
                  </Fold>
                </li>
              );
            })}
          </ul>
        )}
        </motion.div>
      </div>
      </motion.aside>
    </>
  );
}

// A row's "›".
function Chevron({ className }: { className?: string }) {
  return (
    <svg aria-hidden="true" viewBox="0 0 12 12" className={className}>
      <path d="M4.5 2.5 8 6l-3.5 3.5" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

// Inside the Android app: is this the newest version, and a button that downloads it in the phone's browser
// (it installs over this one; you stay signed in). Phones are also notified when a new one is out (see the cron).
function AppUpdate() {
  const [build, setBuild] = useState<number | null>(null);
  const [error, setError] = useState(false);
  useEffect(() => {
    appBuild().then(setBuild, () => setBuild(0));
  }, []);
  if (build === null) return <p className="mt-2 text-sm text-muted">Checking for updates…</p>;
  const behind = build ? build < LATEST_BUILD : LATEST_BUILD > 14; // 14: the last build that can't tell its number
  async function download() {
    setError(false);
    try {
      const { Browser } = await import("@capacitor/browser");
      await Browser.open({ url: `${location.origin}/almanac.apk` });
    } catch {
      setError(true);
    }
  }
  return (
    <>
      <p className="mt-2 flex items-center gap-2 text-sm">
        <span className={`size-2 rounded-full ${behind ? "bg-accent" : "bg-[var(--cat-2)]"}`} aria-hidden />
        {behind ? "A new version is ready" : "You have the latest version"}
      </p>
      <p className="mt-1 text-xs text-muted">
        {build || !behind ? `This phone: version ${build || LATEST_BUILD}` : "This phone: an older version"}
        {behind && ` · Newest: version ${LATEST_BUILD}`}
      </p>
      <button
        type="button"
        onClick={download}
        className={`mt-4 rounded-full px-4 py-2 text-sm font-medium ${behind ? "bg-ink text-paper" : "border border-line hover:border-ink/40"}`}
      >
        {behind ? "Download the new version" : "Download again"}
      </button>
      <p className="mt-3 text-xs text-muted">
        It downloads in your browser. Open the file to install; it updates in place and you stay signed in. When a new
        version is out, you&rsquo;ll get a notification.
      </p>
      {error && <p className="mt-2 text-sm text-[var(--cat-1)]">Couldn&rsquo;t open the download. Go to almanac-tau-orcin.vercel.app/download instead.</p>}
    </>
  );
}

const LINKED: Record<LinkResult, string> = {
  added: "Account added. Its calendars are in the menu now.",
  moved: "Account added. It had its own Almanac before; signing in with it now opens this one.",
  again: "Done. That account is connected again, with what you just allowed.",
  main: "That's the account you sign in with, so there was nothing to add.",
  error: "That didn't work. Try Add again.",
};

// The connected Google accounts: Add (Google's account chooser; in the Android app, in the phone's browser, and the
// app reloads once that's closed), Reconnect for one Google stopped accepting, Allow Tasks for one whose Google Tasks
// Almanac can't read yet, Remove for any but the main one.
function GoogleAccounts({ accounts, linked }: { accounts: Account[]; linked?: LinkResult }) {
  const [removing, setRemoving] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);

  async function add() {
    setBusy(true);
    setError(false);
    try {
      await startLink();
    } catch {
      setError(true);
    }
    setBusy(false);
  }
  async function remove(id: string) {
    setBusy(true);
    try {
      await removeAccount(id);
      location.reload(); // the calendars come from the server
    } catch {
      setError(true);
      setBusy(false);
    }
  }

  return (
    <>
      {linked && LINKED[linked] && <p className="mt-3 rounded-xl bg-accent/10 px-3 py-2 text-sm">{LINKED[linked]}</p>}
      <ul className="mt-3 divide-y divide-line rounded-2xl border border-line bg-surface">
        {accounts.map((a) => (
          <li key={a.id} className="px-4 py-3">
            <div className="flex items-center gap-3">
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm">{a.email}</p>
                <p className={`text-xs ${a.broken ? "text-accent" : "text-muted"}`}>
                  {a.main ? "Main · you sign in with this one" : a.broken ? "Google stopped letting Almanac in. Reconnect to see its calendars again." : "Added"}
                </p>
              </div>
              {a.broken && (
                <button type="button" disabled={busy} onClick={add} className="shrink-0 rounded-full bg-accent px-3 py-1.5 text-sm font-medium text-white disabled:opacity-60">
                  Reconnect
                </button>
              )}
              {!a.main && removing !== a.id && (
                <button type="button" disabled={busy} onClick={() => setRemoving(a.id)} className="shrink-0 rounded-full border border-line px-3 py-1.5 text-sm hover:border-ink/40 disabled:opacity-60">
                  Remove
                </button>
              )}
            </div>
            {/* Signed in before Tasks could be changed (or at all), or unticked on Google's screen: Google asks again. */}
            {!a.broken && !a.tasks && (
              <div className="mt-2 flex items-center gap-3 text-xs text-muted">
                <span className="min-w-0 flex-1">Allow Almanac to add, edit and complete its Google Tasks.</span>
                {a.main ? (
                  <GoogleSignIn className="shrink-0">
                    <button type="submit" className="rounded-full border border-line px-3 py-1 text-xs text-ink hover:border-ink/40">
                      Allow Tasks
                    </button>
                  </GoogleSignIn>
                ) : (
                  <button type="button" disabled={busy} onClick={add} className="shrink-0 rounded-full border border-line px-3 py-1 text-xs text-ink hover:border-ink/40 disabled:opacity-60">
                    Allow Tasks
                  </button>
                )}
              </div>
            )}
            {removing === a.id && (
              <div className="mt-2 rounded-xl bg-ink/5 p-3 text-sm">
                <p>Its calendars leave Almanac. Nothing is deleted in Google.</p>
                <div className="mt-2 flex gap-2">
                  <button type="button" disabled={busy} onClick={() => remove(a.id)} className="rounded-full bg-ink px-3 py-1.5 text-paper disabled:opacity-60">
                    Remove
                  </button>
                  <button type="button" onClick={() => setRemoving(null)} className="rounded-full border border-line px-3 py-1.5 hover:border-ink/40">
                    Cancel
                  </button>
                </div>
              </div>
            )}
          </li>
        ))}
      </ul>
      <button type="button" disabled={busy} onClick={add} className="mt-3 w-full rounded-full border border-line px-4 py-2 text-sm font-medium hover:border-ink/40 disabled:opacity-60">
        + Add another Google account
      </button>
      {error && <p className="mt-2 text-sm text-[var(--cat-1)]">Something went wrong. Try again.</p>}
    </>
  );
}
