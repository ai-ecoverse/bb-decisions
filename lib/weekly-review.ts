// When the weekly review of the user's decisions is due, and when it is left out.
import { z } from "zod";

export const REVIEW_DAYS = [
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
  "Sunday",
] as const;
export type ReviewDay = (typeof REVIEW_DAYS)[number];
export const REVIEW_TIMES = Array.from(
  { length: 24 },
  (_, hour) => `${String(hour).padStart(2, "0")}:00`,
);
export const DEFAULT_REVIEW_DAY: ReviewDay = "Monday";
export const DEFAULT_REVIEW_TIME = "08:00";
/** With fewer newly answered questions there is too little to learn from. */
export const MIN_NEW_ANSWERS = 10;

const DAY_MS = 86_400_000;
export const WEEK_MS = 7 * DAY_MS;
/** Two dates of the plan are a week apart, give or take the hour of summer time. */
const NEXT_WEEK_MS = 6.5 * DAY_MS;

export interface ReviewPlan {
  day: ReviewDay;
  time: string;
}

/** What the plugin keeps about the routine. */
export const reviewStateSchema = z.object({
  automation: z.object({ projectId: z.string(), id: z.string() }).nullable(),
  /** The day and time `decided` was worked out for. */
  plan: z.string(),
  /** Answers from this time on are new until there was a review. */
  countFrom: z.number(),
  /** The last date of the plan that was dealt with, by a review or by leaving it out. */
  decided: z.number(),
  /** The last review: the date it was planned for, when it began, and its thread. */
  review: z
    .object({ planned: z.number(), at: z.number(), threadId: z.string().nullable() })
    .nullable(),
});
export type ReviewState = z.output<typeof reviewStateSchema>;

export const planKey = ({ day, time }: ReviewPlan) => `${day} ${time}`;

/** The last time the plan's day and hour came, by the clock of bb's server. */
export function lastDate({ day, time }: ReviewPlan, now: number): number {
  const at = new Date(now);
  // Sunday is 0 there.
  const back = (at.getDay() - (REVIEW_DAYS.indexOf(day) + 1) + 7) % 7;
  const dateBack = (days: number) =>
    new Date(
      at.getFullYear(),
      at.getMonth(),
      at.getDate() - days,
      Number.parseInt(time, 10),
    ).getTime();
  const date = dateBack(back);
  return date <= now ? date : dateBack(back + 7);
}

/** The routine as it starts: the next date of the plan is the first that counts. */
export const newState = (plan: ReviewPlan, now: number): ReviewState => ({
  automation: null,
  plan: planKey(plan),
  countFrom: now - WEEK_MS,
  decided: lastDate(plan, now),
  review: null,
});

/** With another day or time, the dates that are over by then don't count. */
export const withPlan = (state: ReviewState, plan: ReviewPlan, now: number): ReviewState =>
  state.plan === planKey(plan)
    ? state
    : { ...state, plan: planKey(plan), decided: Math.max(state.decided, lastDate(plan, now)) };

/** From when on an answer is new. */
export const newSince = ({ review, countFrom }: ReviewState): number => review?.at ?? countFrom;

export interface ReviewFacts {
  state: ReviewState;
  plan: ReviewPlan;
  now: number;
  /** Whether what was before the recording has been read. */
  isComplete(): Promise<boolean>;
  countAnswered(since: number): number;
  /** Whether the last suggestion is still on a card. */
  isWaiting(): Promise<boolean>;
}

export type ReviewDecision =
  | { do: "wait"; reason: string }
  | { do: "leaveOut"; planned: number; reason: string }
  | { do: "start"; planned: number; since: number; answers: number; reason: string };

/** Whether to start the review now. A date that is left out is over until the next week. */
export async function decideReview(facts: ReviewFacts): Promise<ReviewDecision> {
  const { state, plan, now } = facts;
  const planned = lastDate(plan, now);
  if (planned <= state.decided) {
    return { do: "wait", reason: `not due before next ${planKey(plan)}` };
  }
  if (state.review !== null && planned - state.review.planned < NEXT_WEEK_MS) {
    return { do: "leaveOut", planned, reason: "there was a review less than a week before" };
  }
  if (!(await facts.isComplete()))
    return { do: "wait", reason: "older cards are still being read" };
  if (await facts.isWaiting()) {
    return { do: "leaveOut", planned, reason: "the last suggestion still waits for an answer" };
  }
  const since = newSince(state);
  const answers = facts.countAnswered(since);
  const count = `${answers} newly answered question${answers === 1 ? "" : "s"}`;
  if (answers < MIN_NEW_ANSWERS) {
    return { do: "leaveOut", planned, reason: `${count}, and it takes ${MIN_NEW_ANSWERS}` };
  }
  return { do: "start", planned, since, answers, reason: count };
}
