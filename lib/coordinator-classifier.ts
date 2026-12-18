/**
 * Which root threads are long-lived coordinators, from how they behave rather
 * than what they are called.
 *
 * Calibrated on 56 real root threads (Dec 2026): all 42 coordinators and the
 * Project Manager score 5 or more; long human-driven work ("Harden RUM",
 * 30 days, 29 prompts, 17% automated) scores 3, and fresh tasks with workers
 * ("Optimize CI build duration", 2 days, 11 workers) are too young to count.
 */

const DAY_MS = 86_400_000;
export const CLASSIFIER_WINDOW_DAYS = 14;
/** Younger threads are tasks, however busy. */
export const MIN_AGE_DAYS = 3;
export const COORDINATOR_SCORE = 5;
/** A coordinator stays one this long after its last positive score. */
export const COORDINATOR_HOLD_MS = 7 * DAY_MS;

/**
 * Prompts no person typed: snooze wakes, automation runs, reminders, bb
 * messages from other threads, and GitHub webhook relays.
 */
const MACHINE_PROMPT =
  /^\s*(?:\[bb (?:automation|message)\b|your snooze has ended|github [a-z_]+ on https?:|[^\n]{0,60}\((?:automated|automation)\b|[^\n]{0,40}\breminder\b)/i;
const ROLE_WORDS = /\b(?:coordinat\w*|project manager|orchestrat\w*|agent)\b/i;

export function isMachinePrompt(text: string): boolean {
  return MACHINE_PROMPT.test(text);
}

export interface CoordinatorSignals {
  ageDays: number;
  /** Worker threads it spawned, archived ones included. */
  workers: number;
  /** Prompts in the window, and how many of them came from automation. */
  prompts: number;
  machinePrompts: number;
  /** Days in the window with at least one prompt. */
  activeDays: number;
  /** Its title or first prompt names a coordinating role. */
  namesRole: boolean;
}

export interface CoordinatorVerdict {
  score: number;
  isCoordinator: boolean;
  reasons: string[];
}

export function scoreCoordinator(signals: CoordinatorSignals): CoordinatorVerdict {
  const reasons: string[] = [];
  let score = 0;
  const add = (points: number, reason: string) => {
    score += points;
    reasons.push(`+${points} ${reason}`);
  };
  if (signals.ageDays >= 7) add(1, `running ${Math.floor(signals.ageDays)} days`);
  if (signals.ageDays >= 21) add(1, "running 3+ weeks");
  if (signals.workers >= 3) add(1, `dispatched ${signals.workers} threads`);
  if (signals.workers >= 20) add(1, "dispatches routinely");
  const share = signals.prompts === 0 ? 0 : signals.machinePrompts / signals.prompts;
  if (signals.machinePrompts >= 2 && share >= 0.5) {
    add(2, `${Math.round(share * 100)}% of turns started by automations or wakes`);
  } else if (signals.machinePrompts >= 2 && share >= 0.25) {
    add(1, `${Math.round(share * 100)}% of turns started by automations or wakes`);
  }
  if (signals.activeDays >= 3) add(1, `active on ${signals.activeDays} of the last 14 days`);
  if (signals.namesRole) add(1, "named as a coordinating role");
  const isCoordinator = signals.ageDays >= MIN_AGE_DAYS && score >= COORDINATOR_SCORE;
  return { score, isCoordinator, reasons };
}

export interface PromptRecord {
  createdAt: number;
  text: string;
}

/** Prompt-derived signals over the window. */
export function promptSignals(
  prompts: readonly PromptRecord[],
  now: number,
): Pick<CoordinatorSignals, "prompts" | "machinePrompts" | "activeDays"> {
  const start = now - CLASSIFIER_WINDOW_DAYS * DAY_MS;
  const recent = prompts.filter((prompt) => prompt.createdAt > start);
  return {
    prompts: recent.length,
    machinePrompts: recent.filter((prompt) => isMachinePrompt(prompt.text)).length,
    activeDays: new Set(recent.map((prompt) => Math.floor(prompt.createdAt / DAY_MS))).size,
  };
}

export function namesRole(title: string | null, firstPrompt: string | null): boolean {
  return ROLE_WORDS.test(title ?? "") || ROLE_WORDS.test((firstPrompt ?? "").slice(0, 200));
}

/** A stored verdict: kept positive for COORDINATOR_HOLD_MS so a quiet week does not drop it. */
export interface StoredVerdict {
  score: number;
  positiveAt: number | null;
  checkedAt: number;
  /** The thread's latestAttentionAt when scored; a new turn rescores it. */
  attentionAt: number;
  /** The title when scored; a rename rescores it, since the title is a signal. */
  title?: string | null;
  reasons: string[];
}

export function holdsCoordinator(verdict: StoredVerdict | undefined, now: number): boolean {
  return verdict?.positiveAt != null && now - verdict.positiveAt < COORDINATOR_HOLD_MS;
}
