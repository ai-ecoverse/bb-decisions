/**
 * The snooze lifecycle, as pure functions over stored rows.
 *
 * This state lives in the PLUGIN's own database, never on bb's thread. That
 * keeps a plugin concept out of bb's schema and out of the host-daemon
 * protocol, and uninstalling the plugin takes that database with it.
 */

import type { PluginSidebarThread } from "@get-bb/plugin-sdk";

/** Any live work at all, whether it runs in the foreground or background. */
export function isThreadWorking(thread: PluginSidebarThread): boolean {
  const { activity } = thread;
  return (
    activity.workflows > 0 ||
    activity.backgroundAgents > 0 ||
    activity.backgroundCommands > 0 ||
    activity.planMode > 0 ||
    thread.indicator === "runtime" ||
    thread.indicator === "working-draft"
  );
}

/** A snoozed thread. A thread with no row is not snoozed. */
export interface ThreadLifecycleRow {
  threadId: string;
  /** Wake time. */
  snoozedUntil: number;
  /** When the snooze was set; activity after this wakes the thread early. */
  snoozedAt: number;
}

/** Parse the legacy list of child ids archived by an old settle mutation. */
export function parseArchivedThreadIds(value: string | null): string[] {
  if (value === null) return [];
  try {
    const parsed: unknown = JSON.parse(value);
    return Array.isArray(parsed) ? parsed.filter((id): id is string => typeof id === "string") : [];
  } catch {
    return [];
  }
}

/** The activity signals that outrank a user's parking decision. */
export interface ThreadActivitySignals {
  hasPendingInteraction: boolean;
  /** Any live work: runtime, workflows, background agents, plan. */
  isWorking: boolean;
  /** Newest attention timestamp bb reports for the thread. */
  latestAttentionAt: number;
}

export type ThreadShelf = "active" | "snoozed";

/**
 * Whether a thread may be parked at all.
 *
 * bb has more kinds of live work than a single session status — workflows,
 * background agents, background commands, plan mode — and every one of
 * them must block parking. Hiding a thread that is still working is the one
 * failure this feature cannot afford.
 */
export function canPark(signals: ThreadActivitySignals): boolean {
  return !signals.hasPendingInteraction && !signals.isWorking;
}

/**
 * Which shelf a thread belongs on right now.
 *
 * Live work and a raised hand always win, so a snoozed thread that starts
 * working or asks a question comes straight back.
 */
export function resolveShelf(
  row: ThreadLifecycleRow | undefined,
  signals: ThreadActivitySignals,
  now: number,
): ThreadShelf {
  if (row === undefined) return "active";
  if (!canPark(signals)) return "active";

  // A timer that has elapsed wakes the thread; so does anything that
  // happened after the snooze was set.
  const wokeOnTimer = row.snoozedUntil <= now;
  const wokeOnActivity = signals.latestAttentionAt > row.snoozedAt;
  return wokeOnTimer || wokeOnActivity ? "active" : "snoozed";
}

/** A thread as the snoozed roll-up reads it, on the server and in the CLI. */
export interface SnoozeRosterThread {
  id: string;
  parentThreadId: string | null;
  signals: ThreadActivitySignals;
}

/**
 * The snoozed threads to count, one per family, in the roster's own order.
 *
 * A family snooze writes a row per member, and the sidebar folds those members
 * into the one row it draws on Snoozed, so a thread whose parent is snoozed
 * too is left out: counting rows instead would read "6 threads" for two
 * families.
 *
 * Only the shelf decides membership, through {@link resolveShelf}, so an
 * elapsed timer, a thread woken by later activity, a raised hand and live work
 * all drop out the same way they do in the sidebar.
 */
export function snoozedFamilyIds(
  threads: readonly SnoozeRosterThread[],
  rowFor: (threadId: string) => ThreadLifecycleRow | undefined,
  now: number,
): string[] {
  const snoozed = new Set<string>();
  for (const thread of threads) {
    if (resolveShelf(rowFor(thread.id), thread.signals, now) === "snoozed") snoozed.add(thread.id);
  }
  return threads
    .filter(
      (thread) =>
        snoozed.has(thread.id) &&
        !(thread.parentThreadId !== null && snoozed.has(thread.parentThreadId)),
    )
    .map((thread) => thread.id);
}

/**
 * The soonest wake among snoozed threads, or null when there are none.
 *
 * Its own pass over the list, because the Snoozed roll-up is ordered by when
 * each snooze began and the wake times run in no particular order: the first
 * row is the newest snooze, which is rarely the next one to wake.
 */
export function soonestWake(snoozedUntilValues: readonly number[]): number | null {
  return snoozedUntilValues.length === 0 ? null : Math.min(...snoozedUntilValues);
}

/**
 * A snooze or wake this window made, as it draws before the backend's read
 * confirms it. `snooze` null is a wake.
 */
export interface LifecyclePrediction {
  threadIds: readonly string[];
  snooze: { snoozedUntil: number; snoozedAt: number } | null;
}

/**
 * The stored rows with one prediction on top. Pure: bb replays it over every
 * newer read until one taken after the write lands.
 */
export function predictLifecycleRows(
  rows: readonly ThreadLifecycleRow[],
  { threadIds, snooze }: LifecyclePrediction,
): ThreadLifecycleRow[] {
  const family = new Set(threadIds);
  const others = rows.filter((row) => !family.has(row.threadId));
  if (snooze === null) return others;
  return [...others, ...threadIds.map((threadId) => ({ threadId, ...snooze }))];
}

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;

/**
 * Compact "wakes in" label: "5m", "32h", "3d". Minutes round up so a snooze
 * never reads "0m" while the thread is still hidden.
 *
 * Hours run up to two days, so a "tomorrow, 9:00 AM" snooze set before 9:00
 * — more than 24 hours out — reads "32h", not a "2d" that contradicts the
 * toast. Past that, whole days round down: 60 hours is "2d", never "3d".
 */
export function snoozeWakeLabel(snoozedUntil: number, now: number): string {
  const remaining = snoozedUntil - now;
  if (remaining <= 0) return "now";
  if (remaining < HOUR_MS) {
    return `${Math.max(1, Math.ceil(remaining / MINUTE_MS))}m`;
  }
  if (remaining < 2 * DAY_MS) return `${Math.ceil(remaining / HOUR_MS)}h`;
  return `${Math.floor(remaining / DAY_MS)}d`;
}

export const MORNING_HOUR = 9;

/** Calendar-day arithmetic shared by presets and the adaptive snooze plan. */
export function atHour(base: Date, hour: number, addDays = 0): Date {
  const next = new Date(base);
  next.setDate(next.getDate() + addDays);
  next.setHours(hour, 0, 0, 0);
  return next;
}

/**
 * 09:00 on the next calendar day. Calendar arithmetic, not a fixed 24-hour
 * offset: a spring-forward day is 23 hours long, so the offset would land on
 * the wrong local day across a daylight-saving change.
 */
export function snoozeUntilTomorrow(now: Date): number {
  return atHour(now, MORNING_HOUR, 1).getTime();
}

/**
 * A wake time as the snooze toast says it: "tomorrow, 9:00 AM" for the next
 * calendar day, otherwise "Thu 9:00 AM". `locales` defaults to the user's;
 * tests pin it.
 */
export function formatWakeTime(until: number, now: Date, locales?: string): string {
  const wake = new Date(until);
  const time = new Intl.DateTimeFormat(locales, { hour: "numeric", minute: "2-digit" }).format(
    wake,
  );
  const tomorrow = new Date(now);
  tomorrow.setDate(tomorrow.getDate() + 1);
  if (wake.toDateString() === tomorrow.toDateString()) return `tomorrow, ${time}`;
  return `${new Intl.DateTimeFormat(locales, { weekday: "short" }).format(wake)} ${time}`;
}

/**
 * `setTimeout` delays are signed 32-bit: a far-future wake overflows and fires
 * immediately, which turns one snooze into a tight re-arm loop. Clamped, the
 * timer simply re-arms every ~24.8 days until the wake is in range.
 */
export const MAX_TIMEOUT_MS = 2_147_483_647;

export function nextWakeDelayMs(snoozedUntilValues: readonly number[], now: number): number | null {
  const upcoming = snoozedUntilValues.filter((value) => value > now);
  if (upcoming.length === 0) return null;
  const soonest = Math.min(...upcoming);
  return Math.min(Math.max(0, soonest - now) + 50, MAX_TIMEOUT_MS);
}
