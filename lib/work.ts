// Sorts issues, pull requests and threads into groups that add up, and packs them.
import { createHash } from "node:crypto";
import { z } from "zod";
import { WORK_DAYS, type Work, type WorkGroup } from "./work-contract.ts";

const DAY_MS = 86_400_000;
const MINUTE_MS = 60_000;

/** When something opened and when it was finished, or null while it's open; in ms. */
const spanSchema = z.tuple([z.number(), z.number().nullable()]);
export type Span = z.output<typeof spanSchema>;

/** One repository's issues and pull requests, without those of Renovate. */
export const repoWorkSchema = z.object({
  /** owner/name as GitHub spells it now, so a renamed repository counts once. */
  repo: z.string(),
  issues: z.array(spanSchema),
  pulls: z.array(spanSchema),
  dropped: z.array(spanSchema),
  /** The user can't push or triage there. Absent where GitHub didn't say. */
  isReadOnly: z.boolean().optional(),
  readAt: z.number(),
});
export type RepoWork = z.output<typeof repoWorkSchema>;

export type Opened = { id: string; openedAt: number };

/**
 * When all open ones opened, from the first and the last hundred that one query returns.
 * Those between have no date there: they get even steps from the one before to the one
 * after, so that their number is right.
 */
export function openedTimes(
  oldest: readonly Opened[],
  newest: readonly Opened[],
  total: number,
): number[] {
  const all = new Map([...oldest, ...newest].map(({ id, openedAt }) => [id, openedAt]));
  const known = [...all.values()].sort((a, b) => a - b);
  const missing = total - known.length;
  if (missing <= 0 || oldest.length === 0 || newest.length === 0) return known;
  const from = Math.max(...oldest.map(({ openedAt }) => openedAt));
  const to = Math.min(...newest.map(({ openedAt }) => openedAt));
  const between = Array.from(
    { length: missing },
    (_, index) => from + ((to - from) * (index + 1)) / (missing + 1),
  );
  return [...known, ...between].sort((a, b) => a - b);
}

export interface WorkThread {
  id: string;
  projectId: string;
  parentThreadId: string | null;
  openedAt: number;
  finishedAt: number | null;
}

/**
 * The coordinator a thread belongs to: the one it works for, else the one that looks after
 * its project, else Personal. Undefined for a thread nobody looks after.
 */
export function coordinatorOf(
  thread: WorkThread,
  parents: ReadonlyMap<string, string | null>,
  coordinators: ReadonlySet<string>,
  byProject: ReadonlyMap<string, string>,
  personal: string | undefined,
): string | undefined {
  const seen = new Set<string>();
  let id: string | null | undefined = thread.parentThreadId;
  while (id && !seen.has(id)) {
    if (coordinators.has(id)) return id;
    seen.add(id);
    id = parents.get(id);
  }
  return byProject.get(thread.projectId) ?? personal;
}

/** From midnight on, so that an answer stays the same for as long as nothing happens. */
export const workSince = (now: number) => Math.floor(now / DAY_MS - WORK_DAYS) * DAY_MS;

const minute = (time: number) => Math.floor(time / MINUTE_MS);

export function packSpans(spans: readonly Span[], start: number): number[] {
  let last = minute(start);
  return spans
    .map(([opened, finished]) => [minute(opened), finished === null ? null : minute(finished)])
    .sort(([a, aEnd], [b, bEnd]) => a! - b! || (aEnd ?? Infinity) - (bEnd ?? Infinity))
    .flatMap(([opened, finished]) => {
      const step = opened! - last;
      last = opened!;
      return [step, finished === null ? -1 : Math.max(0, finished! - opened!)];
    });
}

export interface WorkSource {
  /** Threads have no repository. */
  repo?: RepoWork;
  threads?: readonly Span[];
  coordinators: readonly string[];
}

export function packWork(
  sources: readonly WorkSource[],
  coordinators: readonly string[],
  now: number,
): { key: string; work: Work } {
  const since = workSince(now);
  const recent = (spans: readonly Span[] = []) =>
    spans.filter(
      ([opened, end]) => opened <= now && (end === null || (end >= since && end >= opened)),
    );
  const kept = sources
    .map(({ repo, threads, coordinators: owners }) => ({
      owners,
      issues: recent(repo?.issues),
      pulls: recent(repo?.pulls),
      dropped: recent(repo?.dropped),
      threads: recent(threads),
    }))
    .filter((group) =>
      [group.issues, group.pulls, group.dropped, group.threads].some((spans) => spans.length > 0),
    );
  const start = kept
    .flatMap((group) => [group.issues, group.pulls, group.dropped, group.threads].flat())
    .reduce((first, [opened]) => Math.min(first, opened), since);
  const groups = kept.map((group): WorkGroup => ({
    issues: packSpans(group.issues, start),
    pulls: packSpans(group.pulls, start),
    dropped: packSpans(group.dropped, start),
    threads: packSpans(group.threads, start),
  }));
  const work = {
    start: minute(start) * MINUTE_MS,
    since,
    groups,
    coordinators: coordinators.map((threadId) => ({
      threadId,
      groups: kept.flatMap(({ owners }, index) => (owners.includes(threadId) ? [index] : [])),
    })),
  };
  const key = createHash("sha256").update(JSON.stringify(work)).digest("base64url").slice(0, 16);
  return { key, work };
}
