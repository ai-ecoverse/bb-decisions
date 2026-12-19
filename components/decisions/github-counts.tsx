// PR and issue counts in bb's own pull-request colours: open green, draft
// grey, failing red, merged purple. Counts only, no `#`.
import {
  Cancel01Icon,
  GitMergeIcon,
  GitPullRequestClosedIcon,
  GitPullRequestDraftIcon,
  GitPullRequestIcon,
  RecordIcon,
} from "@hugeicons/core-free-icons";
import { HugeiconsIcon, type IconSvgElement } from "@hugeicons/react";
import { cn } from "../../vendor/ui/src/utils.ts";

export type GithubCountKind = "open" | "draft" | "failing" | "issues" | "merged" | "closed";

const KINDS: Record<GithubCountKind, { icon: IconSvgElement; className: string; label: string }> = {
  open: { icon: GitPullRequestIcon, className: "text-success", label: "open pull requests" },
  draft: {
    icon: GitPullRequestDraftIcon,
    className: "text-muted-foreground",
    label: "draft pull requests",
  },
  failing: {
    icon: Cancel01Icon,
    className: "text-destructive-text",
    label: "pull requests with failing checks",
  },
  issues: { icon: RecordIcon, className: "text-success", label: "open issues" },
  merged: {
    icon: GitMergeIcon,
    className: "text-[color:var(--pr-merged)]",
    label: "merged pull requests",
  },
  closed: {
    icon: GitPullRequestClosedIcon,
    className: "text-destructive-text",
    label: "closed unmerged pull requests",
  },
};

export function GithubCount({
  kind,
  count,
  className,
}: {
  kind: GithubCountKind;
  count: number | string;
  className?: string;
}) {
  const { icon, className: tone, label } = KINDS[kind];
  return (
    <span
      className={cn(
        "inline-flex items-center gap-0.5 font-mono text-[10.5px] tabular-nums",
        tone,
        className,
      )}
      aria-label={`${count} ${Number(count) === 1 ? label.replace(/(request|issue)s\b/, "$1") : label}`}
    >
      <HugeiconsIcon icon={icon} className="size-3" strokeWidth={2} aria-hidden />
      {count}
    </span>
  );
}
