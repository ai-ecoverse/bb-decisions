import assert from "node:assert/strict";
import { afterAll, describe, it } from "bun:test";
import {
  decideReview,
  lastDate,
  newState,
  planKey,
  withPlan,
  type ReviewFacts,
  type ReviewPlan,
  type ReviewState,
} from "../lib/weekly-review.ts";

const zone = process.env.TZ;
process.env.TZ = "Europe/Berlin";
afterAll(() => {
  if (zone === undefined) delete process.env.TZ;
  else process.env.TZ = zone;
});

const DAY = 86_400_000;
const HOUR = 3_600_000;
const MONDAY: ReviewPlan = { day: "Monday", time: "08:00" };
const at = (time: string) => new Date(time).getTime();
/** Monday, 5 October 2026, 08:00 in Berlin. */
const DUE = at("2026-10-05T08:00:00+02:00");
const state = (extra: Partial<ReviewState> = {}): ReviewState => ({
  automation: { projectId: "p", id: "a" },
  plan: planKey(MONDAY),
  countFrom: DUE - 9 * DAY,
  decided: DUE - 7 * DAY,
  review: null,
  ...extra,
});
const decide = (now: number, extra: Partial<ReviewFacts> = {}) =>
  decideReview({
    state: state(),
    plan: MONDAY,
    now,
    isComplete: async () => true,
    countAnswered: () => 12,
    isWaiting: async () => false,
    ...extra,
  });

describe("the dates of the weekly review", () => {
  it("are the chosen day and hour by the clock of the server", () => {
    assert.equal(lastDate(MONDAY, DUE), DUE);
    assert.equal(lastDate(MONDAY, DUE - 1), DUE - 7 * DAY);
    assert.equal(lastDate(MONDAY, DUE + 6 * DAY), DUE);
    const sunday = { day: "Sunday", time: "23:00" } as const;
    assert.equal(lastDate(sunday, DUE), at("2026-10-04T23:00:00+02:00"));
  });

  it("stay at that hour when summer time ends", () => {
    const after = at("2026-10-26T12:00:00+01:00");
    assert.equal(lastDate(MONDAY, after), at("2026-10-26T08:00:00+01:00"));
  });
});

describe("whether to start the review", () => {
  it("starts with ten new answers, not with nine", async () => {
    const asked: number[] = [];
    const countAnswered = (since: number) => (asked.push(since), 10);
    const started = await decide(DUE, { countAnswered });
    assert.deepEqual(started, {
      do: "start",
      planned: DUE,
      since: DUE - 9 * DAY,
      answers: 10,
      reason: "10 newly answered questions",
    });
    assert.deepEqual(asked, [DUE - 9 * DAY]);
    const few = await decide(DUE, { countAnswered: () => 9 });
    assert.deepEqual(few, {
      do: "leaveOut",
      planned: DUE,
      reason: "9 newly answered questions, and it takes 10",
    });
  });

  it("counts from the last review, also over a week that was left out", async () => {
    const reviewed = { planned: DUE - 14 * DAY, at: DUE - 14 * DAY + 60_000, threadId: "t" };
    const facts = { state: state({ review: reviewed }) };
    const decision = await decide(DUE, facts);
    assert.equal(decision.do === "start" && decision.since, reviewed.at);
  });

  it("does each date once", async () => {
    const done = state({
      decided: DUE,
      review: { planned: DUE, at: DUE + 60_000, threadId: "t" },
    });
    for (const now of [DUE + HOUR, DUE + 6 * DAY, DUE + 7 * DAY - 1]) {
      assert.equal((await decide(now, { state: done })).do, "wait");
    }
    assert.equal((await decide(DUE + 7 * DAY, { state: done })).do, "start");
  });

  it("makes up for a date that bb slept through, once, and is on time the next week", async () => {
    const thursday = DUE + 3 * DAY;
    const late = await decide(thursday);
    assert.equal(late.do === "start" && late.planned, DUE);
    const after = state({ decided: DUE, review: { planned: DUE, at: thursday, threadId: "t" } });
    assert.equal((await decide(thursday + HOUR, { state: after })).do, "wait");
    assert.equal((await decide(DUE + 7 * DAY, { state: after })).do, "start");
    // Three weeks off are one review.
    const long = await decide(DUE + 21 * DAY + HOUR);
    assert.equal(long.do === "start" && long.planned, at("2026-10-26T08:00:00+01:00"));
  });

  it("waits for older cards, and leaves a week out while a suggestion is open", async () => {
    const early = await decide(DUE, { isComplete: async () => false });
    assert.equal(early.do, "wait");
    const open = await decide(DUE, { isWaiting: async () => true });
    assert.equal(open.do, "leaveOut");
  });

  it("begins with the next date after it's turned on", async () => {
    const now = DUE + 2 * DAY;
    const fresh = newState(MONDAY, now);
    assert.equal(fresh.countFrom, now - 7 * DAY);
    assert.equal((await decide(now + HOUR, { state: fresh })).do, "wait");
    assert.equal((await decide(DUE + 7 * DAY, { state: fresh })).do, "start");
  });

  it("has no second review in a week because the day was changed", async () => {
    const done = state({ decided: DUE, review: { planned: DUE, at: DUE, threadId: "t" } });
    const tuesday: ReviewPlan = { day: "Tuesday", time: "08:00" };
    const changed = withPlan(done, tuesday, DUE + HOUR);
    const next = await decide(DUE + DAY, { state: changed, plan: tuesday });
    assert.equal(next.do, "leaveOut");
    const later = { ...changed, decided: DUE + DAY };
    assert.equal((await decide(DUE + 8 * DAY, { state: later, plan: tuesday })).do, "start");
    // A day that is over this week doesn't count either.
    const sunday: ReviewPlan = { day: "Sunday", time: "08:00" };
    const past = withPlan(state(), sunday, DUE - HOUR);
    assert.equal((await decide(DUE, { state: past, plan: sunday })).do, "wait");
    assert.equal(withPlan(done, MONDAY, DUE + HOUR), done, "the same plan changes nothing");
  });
});
