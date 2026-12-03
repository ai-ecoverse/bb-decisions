import { z } from "zod";

/** The agent tool's name; its text lives in `instructions/tools/`. */
export const SELF_SNOOZE_TOOL = "snooze_this_thread";

const MINUTE_MS = 60_000;
/** The longest snooze an agent may set, like the sidebar's own presets. */
export const MAX_SELF_SNOOZE_MINUTES = 30 * 24 * 60;
/** A wake sooner than this is not a snooze: the turn has barely ended. */
const MIN_SELF_SNOOZE_MS = MINUTE_MS;
/**
 * How far past the end of the turn the snooze starts. The turn's own last
 * message is activity, and activity after a snooze wakes it, so the snooze
 * must begin after that message rather than when the agent asked for it.
 */
export const SELF_SNOOZE_SETTLE_MS = 2_000;

export const selfSnoozeInputSchema = z
  .object({
    until: z.string().trim().min(1).optional(),
    minutes: z.number().int().min(1).max(MAX_SELF_SNOOZE_MINUTES).optional(),
    pullRequestUrl: z.string().url().optional(),
  })
  .strict();

export type SelfSnoozeInput = z.infer<typeof selfSnoozeInputSchema>;

export type SelfSnoozeWake =
  | { kind: "at"; snoozedUntil: number }
  /** No time given: the one-click snooze's adaptive wake time. */
  | { kind: "adaptive" }
  | { kind: "invalid"; error: string };

/** When an agent's snooze ends: the time it gave, or the adaptive one. */
export function selfSnoozeWake(input: SelfSnoozeInput, now: number): SelfSnoozeWake {
  if (input.until !== undefined && input.minutes !== undefined) {
    return { kind: "invalid", error: "Give either until or minutes, not both." };
  }
  if (input.minutes !== undefined) {
    return { kind: "at", snoozedUntil: now + input.minutes * MINUTE_MS };
  }
  if (input.until === undefined) return { kind: "adaptive" };
  const at = Date.parse(input.until);
  if (Number.isNaN(at)) {
    return {
      kind: "invalid",
      error: `Could not read "${input.until}" as a date and time. Use ISO 8601 with an offset, such as 2026-10-22T09:00:00+02:00.`,
    };
  }
  if (at - now < MIN_SELF_SNOOZE_MS) {
    return { kind: "invalid", error: `${input.until} is not in the future.` };
  }
  if (at - now > MAX_SELF_SNOOZE_MINUTES * MINUTE_MS) {
    return { kind: "invalid", error: "A snooze can last at most 30 days." };
  }
  return { kind: "at", snoozedUntil: at };
}

/**
 * When the snooze starts once the agent's turn has ended: after the turn's
 * last activity, so that activity does not wake it straight away.
 */
export function selfSnoozeStartsAt(turnEndedAt: number, latestAttentionAt: number): number {
  return Math.max(turnEndedAt, latestAttentionAt) + SELF_SNOOZE_SETTLE_MS;
}

/** A thread an agent snoozed, owed a turn when its snooze runs out. */
export interface AgentWake {
  threadId: string;
  snoozedUntil: number;
  /** When the agent asked; named in the wake message. */
  requestedAt: number;
  /** Sends that failed so far; the wake is dropped after a few. */
  failures: number;
}

export const agentWakesSchema = z.array(
  z.object({
    threadId: z.string(),
    snoozedUntil: z.number(),
    requestedAt: z.number(),
    failures: z.number().int().nonnegative(),
  }),
);

/** Give up on a wake whose send keeps failing after this many tries. */
export const MAX_AGENT_WAKE_FAILURES = 5;

/**
 * The family members an agent's snooze covers. A subthread whose own agent
 * snoozed it keeps that snooze: overwriting its row would drop the wake turn
 * that subthread's agent is owed, and the parent's wake turn goes to the
 * parent alone, so the subthread would never pick its work back up.
 */
export function selfSnoozeFamilyIds(
  threadId: string,
  familyIds: readonly string[],
  wakes: readonly Pick<AgentWake, "threadId" | "snoozedUntil">[],
  snoozedUntilOf: (threadId: string) => number | null | undefined,
): string[] {
  const owed = new Map(wakes.map((wake) => [wake.threadId, wake.snoozedUntil]));
  return familyIds.filter((id) => {
    if (id === threadId) return true;
    const until = owed.get(id);
    // A wake whose row was replaced or cleared is no longer owed.
    return until === undefined || snoozedUntilOf(id) !== until;
  });
}

export type AgentWakeVerdict = "wake" | "wait" | "drop";

/**
 * Whether an agent's snooze is due its wake turn. Only a snooze that ran its
 * course earns one: a snooze someone else replaced or ended, or one the
 * thread's own activity already woke, owes the agent nothing.
 */
export function agentWakeVerdict({
  wake,
  lifecycle,
  thread,
  turnPending,
  now,
}: {
  wake: Pick<AgentWake, "snoozedUntil">;
  /** The thread's lifecycle row; undefined once the snooze is gone. */
  lifecycle: { snoozedUntil: number | null; snoozedAt: number | null } | undefined;
  /** null when the thread no longer exists. */
  thread: { latestAttentionAt: number; status: string; archivedAt: number | null } | null;
  /** The turn that asked for the snooze has not ended yet. */
  turnPending: boolean;
  now: number;
}): AgentWakeVerdict {
  // Woken (by the user, a pull request, or a preset snooze) or re-snoozed.
  if (lifecycle === undefined || lifecycle.snoozedUntil !== wake.snoozedUntil) return "drop";
  if (now < wake.snoozedUntil || turnPending) return "wait";
  if (thread === null || thread.archivedAt !== null) return "drop";
  // Activity after the snooze began already brought the thread back.
  if (lifecycle.snoozedAt !== null && thread.latestAttentionAt > lifecycle.snoozedAt) return "drop";
  if (thread.status === "active" || thread.status === "starting") return "drop";
  return "wake";
}
