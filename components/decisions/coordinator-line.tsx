// The second line of a coordinator's sidebar row: its status headline, the
// project's PR and issue counts, and the resolution-time sparkline.
import { memo } from "react";
import { Tooltip, TooltipContent, TooltipTrigger } from "../../vendor/ui/src/tooltip.tsx";
import { useCoordinatorRow } from "../../hooks/use-coordinators";
import { GithubCount } from "./github-counts";
import { MttrSparkline } from "./mttr-sparkline";
import { MTTR_DAYS, type CoordinatorMetrics } from "../../lib/decisions";
import type { CoordinatorRow } from "../../lib/decisions-contract";

export const CoordinatorLine = memo(function CoordinatorLine({
  threadId,
  isCoordinator,
  depth,
}: {
  threadId: string;
  isCoordinator: boolean;
  depth: number;
}) {
  // Only a top-level coordinator row draws the lines; other rows skip the
  // read entirely, so they never re-render with it.
  return isCoordinator && depth === 0 ? <CoordinatorDetails threadId={threadId} /> : null;
});

function CoordinatorDetails({ threadId }: { threadId: string }) {
  const row = useCoordinatorRow(threadId);
  if (row === undefined) return null;
  const { metrics, threadStats, openQuestions: asked } = row;
  const series = metrics?.mttr ?? threadStats?.mttr;
  return (
    <div className="gtd-coordinator-line pointer-events-none relative flex min-w-0 flex-col gap-0.5 pb-1.5 pr-1 text-[11.5px] leading-4">
      {/* Keep one line even while metrics load. The sparkline alone is 2px shorter than the badges. */}
      <div className="flex h-4 min-w-0 items-center gap-2">
        {asked > 0 ? <OpenQuestions count={asked} /> : null}
        {metrics ? <ProjectCounts metrics={metrics} /> : null}
        {row.archivedPulls ? <ArchivedPulls counts={row.archivedPulls} /> : null}
        {threadStats?.scope === "workers" ? <WorkerCount count={threadStats.resolved} /> : null}
        {series ? (
          <>
            <span className="flex-1" />
            <MttrSparkline series={series} />
          </>
        ) : null}
      </div>
      <span className="truncate text-muted-foreground" title={row.headline ?? undefined}>
        {row.headline || "No status yet"}
      </span>
    </div>
  );
}

function ProjectCounts({ metrics }: { metrics: CoordinatorMetrics }) {
  return (
    <>
      {metrics.prOpen > 0 ? <GithubCount kind="open" count={metrics.prOpen} /> : null}
      {metrics.prDraft > 0 ? <GithubCount kind="draft" count={metrics.prDraft} /> : null}
      {metrics.prFailing > 0 ? <GithubCount kind="failing" count={metrics.prFailing} /> : null}
      <IssuesCount metrics={metrics} />
    </>
  );
}

function ArchivedPulls({ counts }: { counts: NonNullable<CoordinatorRow["archivedPulls"]> }) {
  const total = counts.open + counts.draft + counts.merged + counts.closed;
  if (total === 0) return null;
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span className="pointer-events-auto inline-flex cursor-default items-center gap-1.5">
          {(["open", "draft", "merged", "closed"] as const).map((kind) =>
            counts[kind] > 0 ? <GithubCount key={kind} kind={kind} count={counts[kind]} /> : null,
          )}
        </span>
      </TooltipTrigger>
      <TooltipContent side="bottom" className="flex-col items-start gap-0 leading-4">
        <div className="font-medium">
          {total} linked PR{total === 1 ? "" : "s"} · Last {MTTR_DAYS} days of archives
        </div>
        <div>
          {counts.open} open · {counts.draft} draft · {counts.merged} merged · {counts.closed}{" "}
          closed
        </div>
      </TooltipContent>
    </Tooltip>
  );
}

function WorkerCount({ count }: { count: number }) {
  const label = `${count} ${count === 1 ? "worker" : "workers"} archived`;
  return (
    <span
      className="truncate text-muted-foreground tabular-nums"
      aria-label={`${label} in ${MTTR_DAYS} days`}
    >
      {label}
    </span>
  );
}

/** Open questions waiting on the user, in the sidebar's CI-pending yellow. */
function OpenQuestions({ count }: { count: number }) {
  const label = `${count} open question${count === 1 ? "" : "s"}`;
  return (
    <span
      className="inline-flex items-center gap-0.5 font-mono text-[10.5px] font-semibold tabular-nums text-[color:oklch(from_var(--warning-text)_l_c_102)]"
      aria-label={label}
      title={label}
    >
      <span aria-hidden>?</span>
      {count}
    </span>
  );
}

function IssuesCount({ metrics }: { metrics: CoordinatorMetrics }) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span className="pointer-events-auto inline-flex cursor-default">
          <GithubCount kind="issues" count={metrics.issuesOpen} />
        </span>
      </TooltipTrigger>
      <TooltipContent
        side="bottom"
        className="flex flex-col items-start gap-0 font-mono text-[11px] leading-4"
      >
        <div>
          {metrics.issuesOpen} open · {metrics.closedPerDay}/day closed
        </div>
        <div>
          {metrics.drainDays === null ? "No closes in 14 days" : `${metrics.drainDays}d to drain`}
        </div>
        {metrics.threadsForWeek !== null && metrics.issuesOpen > 0 ? (
          <div>
            {metrics.threadsForWeek} thread{metrics.threadsForWeek === 1 ? "" : "s"} to drain in a
            week
          </div>
        ) : null}
      </TooltipContent>
    </Tooltip>
  );
}
