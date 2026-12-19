// The second line of a coordinator's sidebar row: its status headline, the
// project's PR and issue counts, and the resolution-time sparkline.
import { memo } from "react";
import { Tooltip, TooltipContent, TooltipTrigger } from "../../vendor/ui/src/tooltip.tsx";
import { useCoordinatorRow } from "../../hooks/use-coordinators";
import { GithubCount } from "./github-counts";
import { MttrSparkline } from "./mttr-sparkline";
import type { CoordinatorMetrics } from "../../lib/decisions";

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
  const metrics = row.metrics;
  if (row.headline === null && metrics === null) return null;
  return (
    <div className="gtd-coordinator-line pointer-events-none relative flex min-w-0 flex-col gap-0.5 pb-1.5 pr-1 text-[11.5px] leading-4">
      {metrics ? (
        <div className="flex min-w-0 items-center gap-2">
          {metrics.prOpen > 0 ? <GithubCount kind="open" count={metrics.prOpen} /> : null}
          {metrics.prDraft > 0 ? <GithubCount kind="draft" count={metrics.prDraft} /> : null}
          {metrics.prFailing > 0 ? <GithubCount kind="failing" count={metrics.prFailing} /> : null}
          <IssuesCount metrics={metrics} />
          <span className="flex-1" />
          <MttrSparkline series={metrics.mttr} />
        </div>
      ) : null}
      {row.headline ? (
        <span className="truncate text-muted-foreground" title={row.headline}>
          {row.headline}
        </span>
      ) : null}
    </div>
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
