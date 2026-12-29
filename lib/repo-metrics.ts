// The numbers behind coordinator rows. Each repository and each project's worker
// threads are read on their own (lib/repo-readings.ts), and `combineMetrics`
// turns any number of them into one row's metrics. It pools the raw resolutions
// and worker spans: medians and estimates can't be added up afterwards.
import { z } from "zod";
import {
  backlogEstimate,
  mttrSeries,
  workerConcurrency,
  type CoordinatorMetrics,
  type Resolution,
} from "./decisions.ts";

/** [openedAt, resolvedAt] in ms, compact because a busy repository stores hundreds. */
const resolvedPair = z.tuple([z.number(), z.number()]);

export const repoMeasurementSchema = z.object({
  /** owner/name as GitHub spells it now, so a renamed repository counts once. */
  repo: z.string(),
  prOpen: z.number(),
  prDraft: z.number(),
  prFailing: z.number(),
  /** Drafts whose checks failed, which are in both. Null as below. */
  prDraftFailing: z.number().nullable().default(null),
  /** Open ones, without drafts, whose checks passed. Null in what an older version stored. */
  prPassing: z.number().nullable().default(null),
  /** Merged in the day before this reading. Null if the search for them failed. */
  prMergedLastDay: z.number().nullable().default(null),
  /** Open issues, like the closed ones below without Renovate's dashboard. */
  issuesOpen: z.number(),
  /** Issues closed in the last MTTR_DAYS days. */
  issuesClosed: z.number(),
  resolutions: z.array(resolvedPair),
  computedAt: z.number(),
});
export type RepoMeasurement = z.output<typeof repoMeasurementSchema>;

/** A project's worker threads in the window: [createdAt, archivedAt or null while open]. */
export const projectWorkersSchema = z.object({
  spans: z.array(z.tuple([z.number(), z.number().nullable()])),
  computedAt: z.number(),
});
export type ProjectWorkers = z.output<typeof projectWorkersSchema>;

/** The sum, or null as soon as one part of it isn't known: a part would pass for all. */
export function sumKnown(counts: readonly (number | null)[]): number | null {
  return counts.length === 0 || counts.includes(null)
    ? null
    : counts.reduce<number>((total, count) => total + (count ?? 0), 0);
}

/** One row's metrics over the union of these repositories' and projects' work. */
export function combineMetrics(
  repo: string,
  measurements: readonly RepoMeasurement[],
  workers: readonly ProjectWorkers[],
): CoordinatorMetrics {
  const now = Math.max(
    0,
    ...measurements.map((m) => m.computedAt),
    ...workers.map((w) => w.computedAt),
  );
  const sum = (key: "prOpen" | "prDraft" | "prFailing" | "issuesOpen" | "issuesClosed") =>
    measurements.reduce((total, measurement) => total + measurement[key], 0);
  const spans = workers.flatMap((project) => project.spans);
  const resolutions: Resolution[] = [
    ...measurements.flatMap((measurement) => measurement.resolutions),
    ...spans.flatMap(([start, end]) => (end === null ? [] : [[start, end] as const])),
  ].map(([openedAt, resolvedAt]) => ({ openedAt, resolvedAt }));
  const concurrency = workerConcurrency(
    spans.map(([startedAt, endedAt]) => ({ startedAt, endedAt })),
    now,
  );
  const issuesOpen = sum("issuesOpen");
  return {
    repo,
    prOpen: sum("prOpen"),
    prDraft: sum("prDraft"),
    prFailing: sum("prFailing"),
    prDraftFailing: sumKnown(measurements.map(({ prDraftFailing }) => prDraftFailing)),
    prPassing: sumKnown(measurements.map(({ prPassing }) => prPassing)),
    prMergedLastDay: sumKnown(measurements.map(({ prMergedLastDay }) => prMergedLastDay)),
    issuesOpen,
    ...backlogEstimate(issuesOpen, sum("issuesClosed"), concurrency),
    mttr: mttrSeries(resolutions, now),
    computedAt: now,
  };
}

/** The last good value of something read on a schedule, and whether the latest read failed. */
export interface Reading<T> {
  value?: T | undefined;
  failedAt?: number | undefined;
}
