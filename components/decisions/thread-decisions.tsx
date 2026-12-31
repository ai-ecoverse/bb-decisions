// A thread's open decision card in the context row above its composer, so an
// open question or step stays in view however long ago the agent posted it.
// Reads the same cached `listDecisions` answer as the homepage list.
import {
  experimental_useRpcQuery as useRpcQuery,
  type ExperimentalThreadContextSegmentInput,
  type ExperimentalThreadContextSegmentProps,
} from "@get-bb/plugin-sdk/app";
import { TooltipProvider } from "../../vendor/ui/src/tooltip.tsx";
import { cn } from "../../vendor/ui/src/utils.ts";
import { gtdSidebarRpcContract } from "../../lib/rpc-contract";
import { useMinuteClock } from "../../hooks/use-minute-clock";
import { isWaiting } from "../../lib/decisions";
import { deviceOf, isForDevice } from "../../lib/devices";
import { ALL_PROJECTS } from "./decision-inbox";
import { CardItems } from "./card-items";
import { Icon, LinkedText } from "./decision-ui";

function useThreadCard(threadId: string) {
  const { data } = useRpcQuery({
    contract: gtdSidebarRpcContract,
    method: "listDecisions",
    input: ALL_PROJECTS,
  });
  return data?.cards.find((card) => card.threadId === threadId) ?? null;
}

export function useThreadDecisionsVisible({ threadId }: ExperimentalThreadContextSegmentInput) {
  const card = useThreadCard(threadId);
  const now = useMinuteClock();
  return card !== null && card.items.some((item) => isWaiting(item, now));
}

function openCounts(card: NonNullable<ReturnType<typeof useThreadCard>>, now: number) {
  const device = deviceOf(navigator);
  const open = card.items.filter((item) => isWaiting(item, now));
  const here = open.filter((item) => isForDevice(item, device));
  const questions = here.filter((item) => item.kind === "question").length;
  return { questions, rest: here.length - questions, elsewhere: open.length - here.length };
}

export function ThreadDecisionsSummary({
  threadId,
  isExpanded,
  onToggle,
  toggleRef,
}: ExperimentalThreadContextSegmentProps) {
  const card = useThreadCard(threadId);
  const now = useMinuteClock();
  if (card === null) return null;
  const { questions, rest, elsewhere } = openCounts(card, now);
  const label = [
    questions > 0 ? `${questions} question${questions === 1 ? "" : "s"}` : null,
    rest > 0 ? `${rest} open` : null,
    elsewhere > 0 ? `${elsewhere} on other devices` : null,
  ]
    .filter(Boolean)
    .join(" · ");
  return (
    <button
      ref={toggleRef}
      type="button"
      aria-expanded={isExpanded}
      onClick={onToggle}
      className={cn(
        "inline-flex h-6 min-w-0 items-center gap-1.5 rounded-md px-1.5 text-xs outline-none",
        "hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring aria-expanded:bg-accent",
      )}
    >
      <span
        aria-hidden
        className={cn(
          "size-1.5 shrink-0 rounded-full",
          questions + rest > 0 ? "bg-[color:var(--warning-text)]" : "bg-muted-foreground/50",
        )}
      />
      <span className="shrink-0 font-medium text-foreground">Decision</span>
      {label ? <span className="truncate text-muted-foreground">{label}</span> : null}
      <Icon
        name={isExpanded ? "ChevronUp" : "ChevronDown"}
        aria-hidden
        className="size-3 shrink-0 text-muted-foreground"
      />
    </button>
  );
}

// The summary above stays the toggle, so the details draw no second collapse
// control and focus stays on the summary.
export function ThreadDecisionsDetails({
  threadId,
  isExpanded,
}: ExperimentalThreadContextSegmentProps) {
  const card = useThreadCard(threadId);
  if (!isExpanded || card === null) return null;
  return (
    <TooltipProvider delayDuration={400}>
      <div className="flex min-w-0 flex-col gap-3 px-3 pt-1 pb-3 text-[13px] leading-5">
        <p className="min-w-0 text-muted-foreground">
          <LinkedText text={card.summary} links={card.summaryLinks} />
        </p>
        <CardItems threadId={threadId} items={card.items} postedAt={card.postedAt} />
      </div>
    </TooltipProvider>
  );
}
