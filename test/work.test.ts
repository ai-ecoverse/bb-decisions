import { describe, expect, it } from "bun:test";
import { coordinatorOf, openedTimes, packSpans, packWork, workSince, type Span } from "../lib/work";
import type { WorkGroup } from "../lib/work-contract";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const NOW = Date.UTC(2026, 11, 27, 18, 30);

/** What an app makes of the pairs. */
function unpack(pairs: readonly number[], start: number): Span[] {
  let at = start;
  return pairs.flatMap((value, index) => {
    if (index % 2 === 1) return [];
    at += value * MINUTE;
    const lasted = pairs[index + 1]!;
    return [[at, lasted < 0 ? null : at + lasted * MINUTE] as Span];
  });
}
const openAt = (spans: readonly Span[], time: number) =>
  spans.filter(([opened, end]) => opened <= time && (end === null || end > time)).length;

/** Whole minutes, the same each time. */
function invented(count: number): Span[] {
  let seed = 7;
  const next = () => (seed = (seed * 48_271) % 2_147_483_647) / 2_147_483_647;
  return Array.from({ length: count }, () => {
    const opened = NOW - Math.floor(next() * 60 * 24 * 60) * MINUTE;
    const end = opened + Math.floor(next() * next() * 20 * 24 * 60) * MINUTE;
    return [opened, end > NOW ? null : end];
  });
}
const repo = (issues: Span[], pulls: Span[] = [], dropped: Span[] = []) => ({
  repo: "example-org/alpha",
  issues,
  pulls,
  dropped,
  readAt: NOW,
});

describe("the work of the last week", () => {
  it("packs pairs that give the same times again, the first opened first", () => {
    const spans: Span[] = [
      [NOW - HOUR, null],
      [NOW - 40 * DAY, NOW - 2 * DAY],
      [NOW - 3 * HOUR, NOW - 3 * HOUR],
    ];
    const start = NOW - 40 * DAY;
    expect(unpack(packSpans(spans, start), start)).toEqual([spans[1]!, spans[2]!, spans[0]!]);
  });

  it("has as many open at any moment of the week as there were", () => {
    const [issues, pulls] = [invented(900), invented(600)];
    const { work } = packWork([{ repo: repo(issues, pulls), coordinators: ["a"] }], ["a"], NOW);
    const group = work.groups[0]!;
    for (let time = workSince(NOW); time <= NOW; time += 97 * MINUTE) {
      expect(openAt(unpack(group.issues, work.start), time)).toBe(openAt(issues, time));
      expect(openAt(unpack(group.pulls, work.start), time)).toBe(openAt(pulls, time));
    }
  });

  it("keeps everything that's open, and nothing finished before the week", () => {
    const spans: Span[] = [
      [NOW - 300 * DAY, null],
      [NOW - 30 * DAY, NOW - 9 * DAY],
      [NOW - 30 * DAY, NOW - 6 * DAY],
      [NOW + DAY, null],
    ];
    const { work } = packWork([{ threads: spans, coordinators: [] }], [], NOW);
    expect(work.groups[0]!.threads.length).toBe(4);
    expect(work.start).toBe(NOW - 300 * DAY);
  });

  it("says which groups a coordinator has, and leaves out empty ones", () => {
    const sources = [
      { repo: repo([]), coordinators: ["a"] },
      { repo: repo([[NOW - DAY, null]]), coordinators: ["a", "b"] },
      { threads: [[NOW - DAY, null]] as Span[], coordinators: ["b"] },
    ];
    const { work } = packWork(sources, ["a", "b", "c"], NOW);
    expect(work.coordinators).toEqual([
      { threadId: "a", groups: [0] },
      { threadId: "b", groups: [0, 1] },
      { threadId: "c", groups: [] },
    ]);
  });

  it("has the same key until something happens", () => {
    const one = (spans: Span[], now: number) =>
      packWork([{ threads: spans, coordinators: [] }], [], now).key;
    const spans: Span[] = [[NOW - DAY, null]];
    expect(one(spans, NOW + HOUR)).toBe(one(spans, NOW));
    expect(one([[NOW - DAY, NOW]], NOW + HOUR)).not.toBe(one(spans, NOW));
  });

  it("stays small with 3,500 items", () => {
    const { work } = packWork(
      Array.from({ length: 45 }, (_, index) => ({
        repo: repo(invented(4_000).filter((_, item) => item % 45 === index)),
        coordinators: [`thr_${String(index).padStart(10, "0")}`],
      })),
      [],
      NOW,
    );
    const items = work.groups.reduce((sum, group: WorkGroup) => sum + group.issues.length / 2, 0);
    expect(JSON.stringify(work).length / items).toBeLessThan(12);
  });
});

describe("opening times of issues beyond the first two hundred", () => {
  const at = (id: number) => ({ id: `I_${id}`, openedAt: id * 10 });
  const list = (from: number, to: number) =>
    Array.from({ length: to - from }, (_, index) => at(from + index));

  it("counts an issue in both lists once", () => {
    expect(openedTimes(list(0, 5), list(0, 5), 5)).toEqual([0, 10, 20, 30, 40]);
    expect(openedTimes(list(0, 4), list(2, 6), 6)).toEqual([0, 10, 20, 30, 40, 50]);
  });

  it("puts those between the lists between them", () => {
    const times = openedTimes(list(0, 3), list(7, 10), 10);
    expect(times.length).toBe(10);
    expect(times.slice(3, 7).every((time) => time > 20 && time < 70)).toBe(true);
  });
});

describe("whom a thread belongs to", () => {
  const thread = (parentThreadId: string | null, projectId = "p") => ({
    id: "t",
    projectId,
    parentThreadId,
    openedAt: 0,
    finishedAt: null,
  });
  const parents = new Map<string, string | null>([
    ["worker", "coord"],
    ["loop", "loop"],
  ]);
  const owner = (item: ReturnType<typeof thread>) =>
    coordinatorOf(item, parents, new Set(["coord", "other"]), new Map([["p", "other"]]), "pm");

  it("goes by the coordinator it works for, then by its project, then to Personal", () => {
    expect(owner(thread("worker"))).toBe("coord");
    expect(owner(thread(null))).toBe("other");
    expect(owner(thread("loop"))).toBe("other");
    expect(owner(thread("gone", "q"))).toBe("pm");
  });
});
