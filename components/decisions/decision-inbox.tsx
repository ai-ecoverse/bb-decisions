// The homepage Decisions section: threads that need the user, with the
// actions to clear them in place. Rows, not cards: one hairline between
// entries, bb's own status glyphs, buttons and section headings.
import {
  createContext,
  memo,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import {
  experimental_InfoSection as InfoSection,
  experimental_ThreadStatusGlyph as ThreadStatusGlyph,
  experimental_ThreadTitleText as ThreadTitleText,
  experimental_useRpcMutation as useRpcMutation,
  experimental_useRpcQuery as useRpcQuery,
  experimental_useThread as useThread,
  useBbNavigate,
  type PluginHomepageSectionProps,
} from "@get-bb/plugin-sdk/app";
import { Skeleton } from "../../vendor/ui/src/skeleton.tsx";
import { TooltipProvider } from "../../vendor/ui/src/tooltip.tsx";
import { cn } from "../../vendor/ui/src/utils.ts";
import { toast } from "sonner";
import { gtdSidebarRpcContract } from "../../lib/rpc-contract";
import { splitByDevice } from "../../lib/decisions";
import type { Decisions } from "../../lib/decisions-contract";
import { deviceOf } from "../../lib/devices";
import { relativeTimeLabel } from "../../lib/relative-time";
import { snoozeWakeLabel, soonestWake } from "../../lib/lifecycle";
import { useMinuteClock } from "../../hooks/use-minute-clock";
import { CardItems } from "./card-items";
import { ActionButton, IconAction, Icon, LinkedText, ReplyBox } from "./decision-ui";
import { report } from "./report";
import { Icon as HugeIcon } from "../hugeicon";

export { CardItems };

const REFRESH_MS = 5 * 60_000;

type Base = Decisions["failed"][number];
type Question = Decisions["questions"][number];
/** `elsewhere` counts what else of the card waits on other devices. */
type CardRow = Decisions["cards"][number] & { elsewhere?: number };
type RowIdentity = Pick<Base, "threadId" | "projectId" | "projectName" | "title" | "at">;

/** False under a project's own heading, where each row repeating its name is noise. */
const ShowProject = createContext(true);

/** The one shared read behind every Decisions surface. */
export const ALL_PROJECTS = { projectId: null } as const;

/** The homepage section: the composer's project first, then everything else. */
export function DecisionInbox({ projectId }: PluginHomepageSectionProps) {
  // On a phone bb's composer fades out the last 6rem above it. As the last section, the
  // list ends above that, or its line for other devices could hardly be read.
  return (
    <div className="max-md:[section:last-child_&]:pb-20">
      <DecisionList focusProjectId={projectId} />
    </div>
  );
}

/** The same list in a thread's side panel, with the thread's project first. */
export function DecisionInboxThreadTab({ threadId }: { threadId: string }) {
  const state = useThread(threadId);
  return (
    <div className="gtd-decisions-panel h-full overflow-x-hidden overflow-y-auto px-3 py-3">
      <DecisionList focusProjectId={state.thread?.projectId ?? null} />
    </div>
  );
}

/** The same list in the New thread screen's side panel. */
export function DecisionInboxNewThreadTab({ projectId }: { projectId: string | null }) {
  return (
    <div className="gtd-decisions-panel h-full overflow-x-hidden overflow-y-auto px-3 py-3">
      <DecisionList focusProjectId={projectId} />
    </div>
  );
}

type Scoped = Omit<Decisions, "idleMinutes" | "generatedAt" | "fyi">;
const SCOPED_KEYS = ["failed", "questions", "approvals", "cards", "stalled", "unread"] as const;

function splitByProject(data: Decisions, projectId: string | null): [Scoped, Scoped] {
  const mine = {} as Record<(typeof SCOPED_KEYS)[number], unknown[]>;
  const rest = {} as Record<(typeof SCOPED_KEYS)[number], unknown[]>;
  for (const key of SCOPED_KEYS) {
    const rows = data[key] as Array<{ projectId: string }>;
    mine[key] = projectId === null ? [] : rows.filter((row) => row.projectId === projectId);
    rest[key] = projectId === null ? rows : rows.filter((row) => row.projectId !== projectId);
  }
  return [mine as unknown as Scoped, rest as unknown as Scoped];
}

const countOf = (scoped: Scoped) =>
  SCOPED_KEYS.reduce((sum, key) => sum + (scoped[key] as unknown[]).length, 0);

function DecisionList({ focusProjectId }: { focusProjectId: string | null }) {
  // One read for every project, shared by the homepage and every panel tab;
  // the selected project only changes the order.
  const { data, isLoading, refetch } = useRpcQuery({
    contract: gtdSidebarRpcContract,
    method: "listDecisions",
    input: ALL_PROJECTS,
  });
  // Unread turns join after an idle threshold, which no event announces.
  useEffect(() => {
    const timer = setInterval(() => {
      if (document.visibilityState === "visible") void refetch();
    }, REFRESH_MS);
    return () => clearInterval(timer);
  }, [refetch]);
  const cards = useMemo(
    () => splitByDevice(data?.cards ?? [], deviceOf(navigator), data?.generatedAt ?? 0),
    [data],
  );

  if (data === undefined) {
    return isLoading ? (
      <LoadingRows />
    ) : (
      <div className="flex items-center gap-2 py-2 text-[13px] text-muted-foreground">
        <span>Could not load decisions.</span>
        <ActionButton tone="outline" icon="RotateCcw" onClick={() => void refetch()}>
          Retry
        </ActionButton>
      </div>
    );
  }
  const [mine, rest] = splitByProject({ ...data, cards: cards.here }, focusProjectId);
  const mineCount = countOf(mine);
  const restCount = countOf(rest);
  const projectName =
    SCOPED_KEYS.flatMap((key) => mine[key] as Array<{ projectName: string | null }>)[0]
      ?.projectName ?? null;
  return (
    <TooltipProvider delayDuration={400}>
      <div className="gtd-decisions flex min-w-0 flex-col gap-5 text-[13px] leading-5">
        {mineCount + restCount === 0 ? (
          <p className="flex items-center gap-2 py-1 text-muted-foreground">
            <Icon name="CircleCheck" fallback="Check" aria-hidden className="size-4 text-success" />
            {cards.elsewhere > 0 ? "Nothing needs you on this device." : "Nothing needs you."}
          </p>
        ) : null}
        {mineCount > 0 ? (
          <Group label={projectName ?? "This project"} icon="Folder">
            <ShowProject.Provider value={false}>
              <Sections scoped={mine} idleMinutes={data.idleMinutes} />
            </ShowProject.Provider>
          </Group>
        ) : null}
        {restCount > 0 ? (
          <Group
            label={
              focusProjectId === null
                ? null
                : mineCount > 0
                  ? "Other projects"
                  : "Other projects · none in this one"
            }
            icon="Layers"
          >
            <Sections scoped={rest} idleMinutes={data.idleMinutes} />
          </Group>
        ) : null}
        {data.fyi.length > 0 ? <FyiLine fyi={data.fyi} /> : null}
        {data.snoozed.length > 0 ? <SnoozedSection snoozed={data.snoozed} /> : null}
        {cards.elsewhere > 0 ? <OtherDevices cards={cards.others} count={cards.elsewhere} /> : null}
      </div>
    </TooltipProvider>
  );
}

function Group({
  label,
  icon,
  children,
}: {
  label: string | null;
  icon: string;
  children: ReactNode;
}) {
  return (
    <div className="flex min-w-0 flex-col gap-1">
      {label ? (
        <h2 className="flex min-w-0 items-center gap-1.5 text-[13px] font-medium text-foreground">
          <Icon
            name={icon}
            fallback="Folder"
            aria-hidden
            className="size-3.5 text-muted-foreground"
          />
          <span className="truncate">{label}</span>
        </h2>
      ) : null}
      <div className="flex min-w-0 flex-col gap-3">{children}</div>
    </div>
  );
}

function Sections({ scoped, idleMinutes }: { scoped: Scoped; idleMinutes: number }) {
  return (
    <>
      <Section
        label="Failed"
        rows={scoped.failed}
        render={(row) => <FailedRow key={row.threadId} row={row} />}
      />
      <Section
        label="Questions"
        rows={[...scoped.questions, ...scoped.approvals]}
        render={(row) =>
          "interactionId" in row ? (
            <QuestionRow key={row.interactionId} row={row as Question} />
          ) : (
            <ApprovalRow
              key={`${row.threadId}-approval`}
              row={row as Decisions["approvals"][number]}
            />
          )
        }
      />
      <Section
        label="Decision cards"
        rows={scoped.cards}
        render={(row) => <CardRowView key={row.threadId} row={row} />}
      />
      <Section
        label="Stalled mid-turn"
        rows={scoped.stalled}
        render={(row) => <StalledRow key={row.threadId} row={row} />}
      />
      <Section
        label="Unread"
        accessory={<span className="text-xs text-muted-foreground">idle {idleMinutes}m+</span>}
        rows={scoped.unread}
        render={(row) => <UnreadRow key={row.threadId} row={row} />}
      />
    </>
  );
}

function LoadingRows() {
  return (
    <div className="flex flex-col gap-1 py-1" aria-busy="true">
      <Skeleton className="mb-2 h-3.5 w-28" />
      {[0, 1, 2].map((index) => (
        <div
          key={index}
          className="flex flex-col gap-2 border-t border-border py-3 first:border-t-0"
        >
          <div className="flex items-center gap-2">
            <Skeleton className="size-4 rounded-full" />
            <Skeleton className="h-4 w-2/5" />
            <Skeleton className="ml-auto h-3 w-16" />
          </div>
          <Skeleton className="ml-6 h-4 w-3/5" />
          <div className="ml-6 flex gap-1.5">
            <Skeleton className="h-6 w-16" />
            <Skeleton className="h-6 w-14" />
          </div>
        </div>
      ))}
    </div>
  );
}

function Section<T>({
  label,
  accessory,
  rows,
  render,
}: {
  label: string;
  accessory?: ReactNode;
  rows: readonly T[];
  render: (row: T) => ReactNode;
}) {
  if (rows.length === 0) return null;
  return (
    <InfoSection label={label} count={rows.length} {...(accessory ? { accessory } : {})}>
      <ul className="flex min-w-0 flex-col">{rows.map(render)}</ul>
    </InfoSection>
  );
}

// ── Shared pieces ───────────────────────────────────────────────────────────

function useActions() {
  const navigate = useBbNavigate();
  const quickSnooze = useRpcMutation({ contract: gtdSidebarRpcContract, method: "quickSnooze" });
  const open = useCallback((threadId: string) => navigate.toThread(threadId), [navigate]);
  const snooze = useCallback(
    (row: { threadId: string; projectId: string }) => {
      void quickSnooze
        .mutate({ threadId: row.threadId, projectId: row.projectId })
        .catch((error: unknown) => toast.error(`Snooze failed: ${String(error)}`));
    },
    [quickSnooze],
  );
  return { open, snooze, snoozing: quickSnooze.isPending };
}

/**
 * One thread that needs the user: its status glyph, title, project and age,
 * and Open/Snooze, with the row's own content and actions under the title.
 * The header wraps in a narrow panel, the meta and icons dropping under the title.
 */
function Row({
  glyph,
  row,
  actions,
  children,
}: {
  glyph: ReactNode;
  row: RowIdentity;
  /** Extra icon actions before Open and Snooze. */
  actions?: ReactNode;
  children?: ReactNode;
}) {
  const now = useMinuteClock();
  const showProject = useContext(ShowProject);
  const { open, snooze, snoozing } = useActions();
  return (
    <li className="flex min-w-0 flex-col gap-2 border-t border-border py-3 first:border-t-0">
      <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5">
        <span aria-hidden className="flex size-4 shrink-0 items-center justify-center">
          {glyph}
        </span>
        <button
          type="button"
          onClick={() => open(row.threadId)}
          className="min-w-[8rem] flex-1 rounded-sm text-left font-medium text-foreground outline-none hover:underline hover:underline-offset-4 focus-visible:ring-2 focus-visible:ring-ring"
        >
          <ThreadTitleText title={row.title} tooltip className="truncate" />
        </button>
        <span className="ml-auto flex min-w-0 shrink-0 items-center gap-1.5">
          <span className="truncate text-xs text-muted-foreground tabular-nums">
            {[showProject ? row.projectName : null, relativeTimeLabel(row.at, now)]
              .filter(Boolean)
              .join(" · ")}
          </span>
          <span className="flex shrink-0 items-center">
            {actions}
            <IconAction
              glyph={<HugeIcon name="AlarmClock" aria-hidden className="size-3.5" />}
              label="Snooze"
              disabled={snoozing}
              onClick={() => snooze(row)}
            />
            <IconAction
              icon="ArrowUpRight"
              label="Open thread"
              onClick={() => open(row.threadId)}
            />
          </span>
        </span>
      </div>
      {children ? <div className="flex min-w-0 flex-col gap-2.5 pl-6">{children}</div> : null}
    </li>
  );
}

function Context({ children }: { children: ReactNode }) {
  return <p className="max-w-[68ch] text-muted-foreground [overflow-wrap:anywhere]">{children}</p>;
}

function Actions({ children }: { children: ReactNode }) {
  return <div className="flex flex-wrap items-center gap-1.5">{children}</div>;
}

function CardGlyph() {
  return (
    <Icon
      name="ListTodo"
      fallback="Circle"
      className="size-3.5 text-[color:var(--warning-text)]"
      aria-hidden
    />
  );
}

// ── Rows ────────────────────────────────────────────────────────────────────

const FailedRow = memo(function FailedRow({ row }: { row: Decisions["failed"][number] }) {
  const dismiss = useRpcMutation({ contract: gtdSidebarRpcContract, method: "dismissFailure" });
  const retry = useRpcMutation({ contract: gtdSidebarRpcContract, method: "retryThread" });
  const origin = row.parentTitle ? `Worker of ${row.parentTitle}.` : null;
  const archived = row.archived ? "It was archived after it failed." : null;
  const context = [origin, row.detail, archived].filter(Boolean).join(" ");
  return (
    <Row glyph={<ThreadStatusGlyph indicator="unread-error" size="compact" />} row={row}>
      {context ? <Context>{context}</Context> : null}
      <Actions>
        <ActionButton
          tone="primary"
          icon="RotateCcw"
          disabled={retry.isPending}
          onClick={() => void report(retry.mutate({ threadId: row.threadId }), "Retry failed")}
        >
          Retry
        </ActionButton>
        <ActionButton
          disabled={dismiss.isPending}
          onClick={() => void report(dismiss.mutate({ threadId: row.threadId }), "Dismiss failed")}
        >
          Dismiss
        </ActionButton>
      </Actions>
    </Row>
  );
});

const RECOMMENDED = /\s*\(recommended\)\s*$/i;

const QuestionRow = memo(function QuestionRow({ row }: { row: Question }) {
  const answer = useRpcMutation({ contract: gtdSidebarRpcContract, method: "answerInteraction" });
  const [picked, setPicked] = useState<Record<string, { selected: string[]; freeText?: string }>>(
    {},
  );
  const [replying, setReplying] = useState<string | null>(null);
  const single = row.questions.length === 1 && !row.questions[0]!.multiSelect;
  const submit = (answers: typeof picked) =>
    void report(
      answer.mutate({
        threadId: row.threadId,
        interactionId: row.interactionId,
        via: row.via,
        answers,
      }),
      "Answer failed",
    );
  const choose = (questionId: string, value: string, multi: boolean) => {
    const current = picked[questionId]?.selected ?? [];
    const selected = multi
      ? current.includes(value)
        ? current.filter((item) => item !== value)
        : [...current, value]
      : [value];
    const next = { ...picked, [questionId]: { selected } };
    if (single) submit(next);
    else setPicked(next);
  };
  const complete = row.questions.every(
    (question) => (picked[question.id]?.selected.length ?? 0) > 0 || picked[question.id]?.freeText,
  );
  return (
    <Row glyph={<ThreadStatusGlyph indicator="waiting-for-input" size="compact" />} row={row}>
      {row.questions.map((question) => {
        const freeText = picked[question.id]?.freeText;
        return (
          <div key={question.id} className="flex min-w-0 flex-col gap-2">
            <span className="max-w-[68ch] font-medium text-foreground">{question.prompt}</span>
            <Actions>
              {question.options.map((option) => {
                const selected = picked[question.id]?.selected.includes(option.value) ?? false;
                const recommended = RECOMMENDED.test(option.label);
                // One click answers a single question, so the suggestion gets the
                // fill; with several, the fill marks what is picked so far.
                const tone = single
                  ? recommended
                    ? "primary"
                    : "outline"
                  : selected
                    ? "primary"
                    : "outline";
                return (
                  <ActionButton
                    key={option.value}
                    tone={tone}
                    {...(selected && !single ? { icon: "Check" } : {})}
                    hint={
                      [recommended ? "Recommended" : null, option.description]
                        .filter(Boolean)
                        .join(" · ") || undefined
                    }
                    {...(single ? {} : { "aria-pressed": selected })}
                    disabled={answer.isPending}
                    onClick={() => choose(question.id, option.value, question.multiSelect)}
                  >
                    {option.label.replace(RECOMMENDED, "")}
                  </ActionButton>
                );
              })}
              {question.allowFreeText ? (
                <ActionButton
                  aria-expanded={replying === question.id}
                  onClick={() => setReplying(replying === question.id ? null : question.id)}
                >
                  Reply…
                </ActionButton>
              ) : null}
            </Actions>
            {freeText && replying !== question.id ? (
              <span className="inline-flex items-center gap-1.5 text-foreground/90">
                <Icon name="Check" aria-hidden className="size-3.5 shrink-0 text-success" />
                {freeText}
              </span>
            ) : null}
            {replying === question.id ? (
              <ReplyBox
                disabled={answer.isPending}
                onCancel={() => setReplying(null)}
                onSend={(text) => {
                  const next = { ...picked, [question.id]: { selected: [], freeText: text } };
                  setReplying(null);
                  if (row.questions.length === 1) submit(next);
                  else setPicked(next);
                }}
              />
            ) : null}
          </div>
        );
      })}
      {!single && row.questions.length > 1 ? (
        <Actions>
          <ActionButton
            tone="primary"
            disabled={!complete || answer.isPending}
            onClick={() => submit(picked)}
          >
            Send answers
          </ActionButton>
        </Actions>
      ) : null}
    </Row>
  );
});

function ApprovalRow({ row }: { row: Decisions["approvals"][number] }) {
  return (
    <Row glyph={<ThreadStatusGlyph indicator="waiting-for-input" size="compact" />} row={row}>
      <Context>
        Waiting for your approval{row.detail ? ": " : "."}
        {row.detail ? (
          <span className="font-mono text-xs text-foreground/80">{row.detail}</span>
        ) : null}
      </Context>
    </Row>
  );
}

const CardRowView = memo(function CardRowView({ row }: { row: CardRow }) {
  return (
    <Row glyph={<CardGlyph />} row={row}>
      <Context>
        <LinkedText text={row.summary} links={row.summaryLinks} />
      </Context>
      <CardItems
        threadId={row.threadId}
        items={row.items}
        postedAt={row.postedAt}
        elsewhere={row.elsewhere ?? 0}
      />
    </Row>
  );
});

function useMarkReadAction(threadId: string) {
  const read = useRpcMutation({ contract: gtdSidebarRpcContract, method: "markThreadsRead" });
  return (
    <IconAction
      icon="MailOpen"
      label="Mark read"
      disabled={read.isPending}
      onClick={() => void report(read.mutate({ threadIds: [threadId] }), "Could not mark read")}
    />
  );
}

function StalledRow({ row }: { row: Decisions["stalled"][number] }) {
  const resume = useRpcMutation({ contract: gtdSidebarRpcContract, method: "continueThread" });
  const markRead = useMarkReadAction(row.threadId);
  return (
    <Row
      glyph={
        <Icon
          name="CirclePause"
          fallback="Circle"
          aria-hidden
          className="size-3.5 text-muted-foreground"
        />
      }
      row={row}
      actions={markRead}
    >
      <Context>
        {row.excerpt ? <>Ended mid-task: “{row.excerpt}”</> : "The turn ended without a message."}
      </Context>
      <Actions>
        <ActionButton
          tone="primary"
          icon="Play"
          disabled={resume.isPending}
          onClick={() =>
            void report(resume.mutate({ threadId: row.threadId }), "Could not continue")
          }
        >
          Continue
        </ActionButton>
      </Actions>
    </Row>
  );
}

function UnreadRow({ row }: { row: Decisions["unread"][number] }) {
  const markRead = useMarkReadAction(row.threadId);
  return (
    <Row
      glyph={<ThreadStatusGlyph indicator="unread-success" size="compact" />}
      row={row}
      actions={markRead}
    >
      {row.excerpt ? <Context>{row.excerpt}</Context> : null}
    </Row>
  );
}

/**
 * The parked threads, counted at the foot of the list and outside the
 * per-project split: a snoozed thread is not work waiting on the user, so it
 * gets a count and a next wake rather than a row with actions. It draws even
 * when nothing else does, so "Nothing needs you." says where the rest went
 * instead of implying there is nothing else.
 */
function SnoozedSection({ snoozed }: { snoozed: Decisions["snoozed"] }) {
  const now = useMinuteClock();
  const names = snoozed.map((row) => row.title);
  const shown = names.slice(0, 6).join(", ");
  const nextWake = soonestWake(snoozed.map((row) => row.snoozedUntil));
  return (
    <InfoSection label="Snoozed" count={snoozed.length}>
      <p
        className="min-w-0 text-xs text-muted-foreground [overflow-wrap:anywhere]"
        title={names.join("\n")}
      >
        {nextWake === null ? null : `Next wakes in ${snoozeWakeLabel(nextWake, now)} · `}
        {shown}
        {names.length > 6 ? `, and ${names.length - 6} more` : ""}
      </p>
    </InfoSection>
  );
}

/**
 * What can only be done on other devices: one line at the end, outside every count, that
 * unfolds it. An item can be ticked off here too, for one that was done over there.
 */
function OtherDevices({ cards, count }: { cards: readonly CardRow[]; count: number }) {
  const [isOpen, setOpen] = useState(false);
  return (
    <div className="flex min-w-0 flex-col gap-1 border-t border-border pt-3">
      <button
        type="button"
        aria-expanded={isOpen}
        onClick={() => setOpen((open) => !open)}
        className="-mx-1.5 inline-flex h-6 items-center gap-1.5 self-start rounded-md px-1.5 text-xs text-muted-foreground outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring"
      >
        {count} on other devices
        <Icon name={isOpen ? "ChevronUp" : "ChevronDown"} aria-hidden className="size-3 shrink-0" />
      </button>
      {isOpen ? (
        <ul className="flex min-w-0 flex-col">
          {cards.map((row) => (
            <Row key={row.threadId} glyph={<CardGlyph />} row={row}>
              <CardItems threadId={row.threadId} items={row.items} postedAt={row.postedAt} isPart />
            </Row>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

function FyiLine({ fyi }: { fyi: Decisions["fyi"] }) {
  const read = useRpcMutation({ contract: gtdSidebarRpcContract, method: "markThreadsRead" });
  const names = fyi.map((row) => row.title);
  const shown = names.slice(0, 6).join(", ");
  return (
    <div
      className={cn(
        "flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 border-t border-border pt-3",
        "text-xs text-muted-foreground",
      )}
    >
      <Icon name="Info" fallback="Circle" aria-hidden className="size-3.5 shrink-0" />
      <span className="min-w-0 flex-1" title={names.join("\n")}>
        {fyi.length} turn{fyi.length === 1 ? "" : "s"} had nothing for you: {shown}
        {names.length > 6 ? `, and ${names.length - 6} more` : ""}
      </span>
      <ActionButton
        icon="MailOpen"
        disabled={read.isPending}
        onClick={() =>
          void report(
            read.mutate({ threadIds: fyi.map((row) => row.threadId).slice(0, 200) }),
            "Could not mark read",
          )
        }
      >
        Mark read
      </ActionButton>
    </div>
  );
}
