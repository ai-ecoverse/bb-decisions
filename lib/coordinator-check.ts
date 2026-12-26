// When the hourly check reminds a coordinator, and when it leaves it alone.
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";
import { isRunning } from "./thread-families.ts";

type Thread = Awaited<ReturnType<BbPluginApi["sdk"]["threads"]["list"]>>[number];

const HOUR_MS = 3_600_000;
/** A coordinator that worked this recently has seen its project. */
const RECENT_MS = HOUR_MS;
/** A worker that runs without any sign for this long is stuck. */
const SILENT_MS = 2 * HOUR_MS;
/** A quiet project gets a reminder once a day; the runs are an hour apart, give or take. */
const DAILY_MS = 23.5 * HOUR_MS;
/** One that GitHub says nothing about is not known to be quiet. */
const UNKNOWN_MS = 3.5 * HOUR_MS;

/** How long a coordinator with nothing for its user sleeps; a reminder wakes it sooner. */
export const REMINDER_SNOOZE_MINUTES = 1440;

/** What the plugin keeps about a coordinator's check, by thread id. */
export const storedCheckSchema = z.object({
  projectId: z.string(),
  automationId: z.string(),
  /** When the last reminder went out; the start, before the first. */
  remindedAt: z.number(),
});
export type StoredCheck = z.output<typeof storedCheckSchema>;

/**
 * The minute of the hour for a thread's check, the same at each start. Never a
 * multiple of five, where most other schedules are.
 */
export function checkMinute(threadId: string): number {
  let hash = 0;
  for (const character of threadId) hash = (hash * 31 + character.charCodeAt(0)) >>> 0;
  const slot = hash % 48;
  return slot + Math.floor(slot / 4) + 1;
}

/** Whether a worker failed or fell silent after `since`. */
export const needsHelp = (worker: Thread, since: number, now: number): boolean =>
  worker.status === "error"
    ? (worker.statusChangedAt ?? worker.updatedAt) > since
    : worker.status === "active" &&
      now - worker.updatedAt > SILENT_MS &&
      worker.updatedAt + SILENT_MS > since;

export interface CheckFacts {
  coordinator: Thread;
  workers: readonly Thread[];
  remindedAt: number;
  now: number;
  /** Whether people did something in its projects; null when that isn't known. */
  hasNews(): Promise<boolean | null>;
}

/** Whether to remind the coordinator now, and why or why not. */
export async function decideReminder(
  facts: CheckFacts,
): Promise<{ remind: boolean; reason: string }> {
  const { coordinator, workers, remindedAt, now } = facts;
  if (isRunning(coordinator)) return { remind: false, reason: "at work" };
  if ((coordinator.queuedWork ?? "none") !== "none") {
    return { remind: false, reason: "a message to it still waits" };
  }
  const inNeed = workers.filter((worker) => needsHelp(worker, remindedAt, now)).length;
  if (inNeed > 0) {
    return { remind: true, reason: `${inNeed} worker${inNeed === 1 ? "" : "s"} in trouble` };
  }
  const quietFor = now - remindedAt;
  if (quietFor >= DAILY_MS) return { remind: true, reason: "a day since the last reminder" };
  if (now - coordinator.latestAttentionAt < RECENT_MS) {
    return { remind: false, reason: "worked within the hour" };
  }
  const news = await facts.hasNews();
  if (news === null) {
    return { remind: quietFor >= UNKNOWN_MS, reason: "GitHub did not answer" };
  }
  return news ? { remind: true, reason: "news" } : { remind: false, reason: "quiet" };
}
