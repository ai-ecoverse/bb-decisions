import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  agentWakeVerdict,
  MAX_SELF_SNOOZE_MINUTES,
  SELF_SNOOZE_SETTLE_MS,
  selfSnoozeFamilyIds,
  selfSnoozeStartsAt,
  selfSnoozeWake,
} from "../lib/self-snooze.ts";
import { resolveShelf } from "../lib/lifecycle.ts";

const NOW = Date.parse("2026-10-21T12:00:00Z");

describe("selfSnoozeWake", () => {
  it("wakes after the minutes given", () => {
    assert.deepEqual(selfSnoozeWake({ minutes: 90 }, NOW), {
      kind: "at",
      snoozedUntil: NOW + 90 * 60_000,
    });
  });

  it("wakes at the time given, with its offset honoured", () => {
    assert.deepEqual(selfSnoozeWake({ until: "2026-10-22T09:00:00+02:00" }, NOW), {
      kind: "at",
      snoozedUntil: Date.parse("2026-10-22T07:00:00Z"),
    });
  });

  it("leaves the wake time to the sidebar when given neither", () => {
    assert.deepEqual(selfSnoozeWake({}, NOW), { kind: "adaptive" });
    assert.deepEqual(selfSnoozeWake({ pullRequestUrl: "https://github.com/a/b/pull/1" }, NOW), {
      kind: "adaptive",
    });
  });

  it("refuses both at once, an unreadable time, a past time, and more than 30 days", () => {
    const refused = (input: Parameters<typeof selfSnoozeWake>[0]) =>
      selfSnoozeWake(input, NOW).kind === "invalid";
    assert.ok(refused({ until: "2026-10-22T09:00:00Z", minutes: 5 }));
    assert.ok(refused({ until: "next tuesday" }));
    assert.ok(refused({ until: "2026-10-21T11:00:00Z" }));
    assert.ok(
      refused({ until: new Date(NOW + (MAX_SELF_SNOOZE_MINUTES + 1) * 60_000).toISOString() }),
    );
  });
});

describe("selfSnoozeStartsAt", () => {
  it("starts the snooze after the turn's last activity, so that activity cannot wake it", () => {
    const turnEnd = NOW + 30_000;
    const lastMessage = NOW + 31_000;
    const startsAt = selfSnoozeStartsAt(turnEnd, lastMessage);
    assert.equal(startsAt, lastMessage + SELF_SNOOZE_SETTLE_MS);
    const row = { threadId: "t", snoozedUntil: NOW + 3_600_000, snoozedAt: startsAt };
    const quiet = {
      hasPendingInteraction: false,
      isWorking: false,
      latestAttentionAt: lastMessage,
    };
    assert.equal(resolveShelf(row, quiet, turnEnd + 5_000), "snoozed");
    // Anything after that, such as the user writing, still wakes it.
    assert.equal(
      resolveShelf(row, { ...quiet, latestAttentionAt: startsAt + 1 }, turnEnd + 5_000),
      "active",
    );
  });
});

describe("selfSnoozeFamilyIds", () => {
  const family = ["parent", "waiting", "stale", "plain"];
  const rows: Record<string, number | undefined> = { waiting: NOW + 5, stale: NOW + 9 };
  const wakes = [
    { threadId: "waiting", snoozedUntil: NOW + 5 },
    // Its row moved on since: the wake is no longer owed.
    { threadId: "stale", snoozedUntil: NOW + 7 },
    { threadId: "parent", snoozedUntil: NOW + 3 },
  ];
  it("leaves out subthreads still owed a wake of their own, never the caller", () => {
    assert.deepEqual(
      selfSnoozeFamilyIds("parent", family, wakes, (id) => rows[id]),
      ["parent", "stale", "plain"],
    );
  });
});

describe("agentWakeVerdict", () => {
  const wake = { snoozedUntil: NOW };
  const lifecycle = { snoozedUntil: NOW, snoozedAt: NOW - 60 * 60_000 };
  const thread = { latestAttentionAt: NOW - 61 * 60_000, status: "idle", archivedAt: null };
  const verdict = (overrides: Partial<Parameters<typeof agentWakeVerdict>[0]>) =>
    agentWakeVerdict({ wake, lifecycle, thread, turnPending: false, now: NOW, ...overrides });

  it("wakes a snooze that ran its course", () => {
    assert.equal(verdict({}), "wake");
  });
  it("waits for the wake time and for the asking turn to end", () => {
    assert.equal(verdict({ now: NOW - 1 }), "wait");
    assert.equal(verdict({ turnPending: true }), "wait");
  });
  it("drops a snooze that was woken, replaced, or overtaken by activity", () => {
    assert.equal(verdict({ lifecycle: undefined }), "drop");
    assert.equal(verdict({ lifecycle: { ...lifecycle, snoozedUntil: NOW + 1 } }), "drop");
    assert.equal(verdict({ thread: { ...thread, latestAttentionAt: NOW - 1 } }), "drop");
    assert.equal(verdict({ thread: { ...thread, status: "active" } }), "drop");
    assert.equal(verdict({ thread: { ...thread, archivedAt: NOW } }), "drop");
    assert.equal(verdict({ thread: null }), "drop");
  });
});
