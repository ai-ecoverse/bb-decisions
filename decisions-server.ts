// The homepage Decisions inbox and the coordinator metrics, server side.
//
// Decision cards and coordinator headlines live in each thread's plugin
// metadata, so they travel with the thread and go when it is deleted. GitHub
// metrics and dismissed failures are plugin KV state.
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import {
  applyCardAction,
  cardFromInput,
  COORDINATOR_STATUS_KEY,
  coordinatorMetricsSchema,
  coordinatorStatusInputSchema,
  DECISION_CARD_KEY,
  decisionCardInputSchema,
  endsMidTask,
  excerpt,
  isWaiting,
  nextReturn,
  firstSentence,
  githubRepoFromRemote,
  keepLearnedQuestion,
  openItemCount,
  POST_DECISION_CARD_TOOL,
  saysNothingForUser,
  SET_COORDINATOR_STATUS_TOOL,
  storedCardSchema,
  storedStatusSchema,
  type CardAction,
  type CardItem,
  type CoordinatorMetrics,
  type StoredCard,
  isImageUrl,
  withLearnedQuestion,
} from "./lib/decisions.ts";
import {
  CHECKED_OFF_KEY,
  confirmedItems,
  filledInDevices,
  FINISHED_ITEMS_KEY,
  findRepeats,
  forgetFinished,
  isUnchangedRepost,
  keepIds,
  keepPutOff,
  markTold,
  newlyCheckedOff,
  readFinished,
  REJECTED_CARD_KEY,
  rejectedCard,
  rememberFinished,
  unmatchedQuotes,
  withRelisted,
  type FinishedItem,
  type FinishedState,
  type Repeat,
} from "./lib/finished-items.ts";
import {
  PICTURES_ONLY_WITH_ANSWER,
  DECISION_TAGS,
  type AnswerPictures,
  type CoordinatorRow,
  type Decisions,
} from "./lib/decisions-contract.ts";
import {
  nextWakeDelayMs,
  snoozedFamilyIds,
  type ThreadActivitySignals,
  type ThreadLifecycleRow,
} from "./lib/lifecycle.ts";
import { createAutomationReader } from "./lib/automations.ts";
import type { GhRunner } from "./lib/gh-cli.ts";
import {
  combineMetrics,
  projectWorkersSchema,
  repoMeasurementSchema,
  type ProjectWorkers,
} from "./lib/repo-metrics.ts";
import {
  createReadings,
  measureRepo,
  readProjectWorkers,
  stopOnRateLimit,
} from "./lib/repo-readings.ts";
import {
  COORDINATOR_PROJECTS_KEY,
  coveredProjects,
  describeProjects,
  groupProjects,
  parseProjectList,
  repoKey,
  rollUp,
  storedProjectsSchema,
} from "./lib/coordinator-projects.ts";
import { createStatusLabeler, type StatusModel } from "./lib/status-labeler.ts";
import {
  holdsCoordinator,
  MIN_AGE_DAYS,
  namesRole,
  promptSignals,
  scoreCoordinator,
  type StoredVerdict,
} from "./lib/coordinator-classifier.ts";
import {
  createCoordinatorHistory,
  coordinatorThreadTotals,
  listOpenThreads,
  type ThreadScope,
} from "./lib/coordinator-threads.ts";
import {
  createArchivedPullCounts,
  reportPullLinks,
  resolveArchivedPulls,
} from "./lib/archived-pulls.ts";
import { hasLiveWork, threadFamilies } from "./lib/thread-families.ts";
import { MEDIA_LIMITS, registerCardMedia } from "./card-media-server.ts";
import { registerCoordinatorSetup } from "./coordinator-setup-server.ts";
import { registerDecisionHistory } from "./decision-history-server.ts";
import { registerLearnedRules } from "./learned-rules-server.ts";
import { registerWeeklyReview } from "./weekly-review-server.ts";
import { registerCovers, type CoverDeps } from "./covers-server.ts";
import { registerProjectPictures } from "./project-pictures-server.ts";
import { registerProjectStates } from "./project-states-server.ts";
import { registerQueue, type RepoCounts } from "./queue-server.ts";
import { registerSearch } from "./search-server.ts";
import { registerTopics } from "./topics-server.ts";
import { registerSinceRead } from "./since-read-server.ts";
import { registerUpNext } from "./up-next-server.ts";
import { registerWork } from "./work-server.ts";
import type { TopicNamer } from "./lib/topic-names.ts";
import type { ReviewPlan } from "./lib/weekly-review.ts";
import type { InstructionFiles } from "./vendor/instructions/src/instructions.ts";
import { z } from "zod";

type Thread = Awaited<ReturnType<BbPluginApi["sdk"]["threads"]["list"]>>[number];
type Interaction = Awaited<
  ReturnType<BbPluginApi["sdk"]["threads"]["interactions"]["list"]>
>[number];

export interface DecisionDeps {
  /** The plugin's own snooze row for a thread, or undefined when it is not snoozed. */
  snoozeRow(threadId: string): ThreadLifecycleRow | undefined;
  /** Threads whose current snooze the agent asked for itself. */
  agentSnoozedIds(): Promise<ReadonlySet<string>>;
  /** Wake a snoozed thread, then send it a message. */
  unsnoozeThenSend(threadId: string, send: () => Promise<void>): Promise<void>;
  settings(): Promise<{
    idleMinutes: number;
    statusModel: StatusModel;
    topicNamer: TopicNamer;
    brief: string;
    reminder: string;
    weeklyReview: { isOn: boolean; plan: ReviewPlan; prompt: string };
    /** How long the rules learned from decisions may be. */
    learnedLimit: number;
  }>;
  text: Pick<InstructionFiles, "read">;
  gh(): Promise<GhRunner | null>;
  database: ReturnType<BbPluginApi["storage"]["database"]>;
  automationIds(): Promise<readonly string[]>;
  signal: AbortSignal;
  host: CoverDeps["host"];
}

const DISMISSED_KEY = "decisions:dismissed-failures";
// v2 leaves out Renovate's dashboard. Numbers stored before are read afresh, not shown.
const METRICS_KEY = "decisions:coordinator-metrics:v2";
/** Per-repository and per-project readings, kept only for coordinators with a project list. */
const REPO_READINGS_PREFIX = "decisions:repo-metrics:v2:";
const OUTDATED_METRICS = ["decisions:coordinator-metrics:v1", "decisions:repo-metrics:v1:"];
const WORKER_READINGS_PREFIX = "decisions:project-workers:v1:";
const LABELS_KEY = "decisions:status-labels:v1";
const VERDICTS_KEY = "decisions:coordinator-verdicts:v1";
/** Thread metadata: "on" or "off" overrides the classifier for that thread. */
const COORDINATOR_OVERRIDE_KEY = "coordinatorOverride";
const FAILED_WINDOW_MS = 3 * 86_400_000;
const ARCHIVED_FAILED_WINDOW_MS = 2 * 86_400_000;
const MAX_UNREAD_LOOKUPS = 60;
const DAY_MS = 86_400_000;
/** Checked-off items named in one tool reply. */
const MAX_NEWS = 10;
/** The instruction file that tells an agent how the user finished an item. */
const REPEAT_TEXTS: Readonly<Record<FinishedState, string>> = {
  answered: "decision-card-repeat-answered",
  sent: "decision-card-repeat-sent",
  done: "decision-card-repeat-done",
  handedBack: "decision-card-repeat-handed-back",
};

const QUEUE_CHANGES: ReadonlySet<string> = new Set([
  "status-changed",
  "queue-changed",
  "archived-changed",
  "title-changed",
  "parent-changed",
  "thread-created",
  "thread-deleted",
]);

const dismissedSchema = z.record(z.string(), z.number());
const metricsStoreSchema = z.record(z.string(), coordinatorMetricsSchema);
const verdictsSchema = z.record(
  z.string(),
  z.object({
    score: z.number(),
    positiveAt: z.number().nullable(),
    checkedAt: z.number(),
    attentionAt: z.number(),
    title: z.string().nullable().optional(),
    reasons: z.array(z.string()),
  }),
);
const labelsSchema = z.record(z.string(), z.object({ at: z.number(), label: z.string() }));

const isUnread = (thread: Thread) => thread.latestAttentionAt > (thread.lastReadAt ?? 0);
const isFailed = (thread: Thread) =>
  thread.status === "error" || thread.runtime.displayStatus === "error";
const titleOf = (thread: Pick<Thread, "title" | "titleFallback">) =>
  thread.title ?? thread.titleFallback ?? "Untitled thread";

/**
 * The parking signals for one thread, the server's counterpart to the
 * sidebar's `isThreadWorking`.
 *
 * The sidebar reads live work from a richer picture than the server has: it
 * rolls up hidden worker subthreads and stops counting background commands
 * that have outlived their wait. Reproducing either here would cost a read per
 * thread, so the snoozed count can disagree with the Snoozed shelf by a thread
 * that is both snoozed and running something — a thread the shelves already
 * show under Waiting, never one that vanishes from both.
 */
const parkingSignals = (thread: Thread): ThreadActivitySignals => ({
  hasPendingInteraction: thread.hasPendingInteraction,
  isWorking: hasLiveWork(thread.activity),
  latestAttentionAt: thread.latestAttentionAt,
});

/**
 * The threads on the Snoozed shelf, one per family, newest snooze first.
 * Shared by the inbox read and the CLI's count so the two cannot disagree.
 */
export function parkedThreads(
  threads: readonly Thread[],
  snoozeRow: (threadId: string) => ThreadLifecycleRow | undefined,
  now: number,
): Array<{ thread: Thread; snoozedUntil: number; snoozedAt: number }> {
  const live = threads.filter(
    (thread) =>
      thread.archivedAt === null && thread.visibility === "visible" && thread.deletedAt === null,
  );
  const byId = new Map(live.map((thread) => [thread.id, thread]));
  return snoozedFamilyIds(
    live.map((thread) => ({
      id: thread.id,
      parentThreadId: thread.parentThreadId,
      signals: parkingSignals(thread),
    })),
    snoozeRow,
    now,
  )
    .flatMap((threadId) => {
      const thread = byId.get(threadId);
      const row = snoozeRow(threadId);
      return thread === undefined || row === undefined
        ? []
        : [{ thread, snoozedUntil: row.snoozedUntil, snoozedAt: row.snoozedAt }];
    })
    .sort((a, b) => b.snoozedAt - a.snoozedAt);
}

async function mapLimit<T, R>(items: readonly T[], limit: number, run: (item: T) => Promise<R>) {
  const results: R[] = Array.from({ length: items.length });
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (next < items.length) {
        const index = next++;
        results[index] = await run(items[index]!);
      }
    }),
  );
  return results;
}

type CardChange = {
  threadId: string;
  itemId: string;
  action: CardAction["kind"];
  answer?: string;
  pictures?: AnswerPictures;
  until?: number;
};

function actionOf({ action, answer, until }: CardChange): CardAction {
  if (action === "answer") return { kind: action, answer: answer ?? "" };
  if (action === "later") return { kind: action, until: until ?? 0 };
  return action === "done" || action === "handBack"
    ? { kind: action, words: answer }
    : { kind: action };
}

/** What the user finished, once they did this about an item. */
function finishedAfter(
  finished: readonly FinishedItem[],
  item: CardItem,
  { kind }: CardAction,
): readonly FinishedItem[] {
  if (kind === "reopen") return forgetFinished(finished, item.text);
  // Words about a next step may ask something, so the agent can offer it again.
  const mayComeBack =
    ["notNow", "later", "now"].includes(kind) || (kind === "answer" && item.kind === "next");
  return mayComeBack ? finished : rememberFinished(finished, item, Date.now());
}

export function registerDecisions(bb: BbPluginApi, deps: DecisionDeps) {
  const invalidateDecisions = () =>
    bb.rpc.experimental_invalidate([DECISION_TAGS.decisions, DECISION_TAGS.queue]);
  const invalidateCoordinators = () =>
    bb.rpc.experimental_invalidate([DECISION_TAGS.coordinators, DECISION_TAGS.queue]);
  const invalidateQueue = () => bb.rpc.experimental_invalidate([DECISION_TAGS.queue]);

  // ── Shared reads ──────────────────────────────────────────────────────────
  let projectCache: {
    at: number;
    byId: Map<string, { name: string; remote: string | null; kind: string }>;
  } | null = null;
  /** Projects by id; a project created since the last read refetches the list. */
  const projects = async (needed: readonly string[] = []) => {
    const cache = projectCache;
    if (
      cache !== null &&
      Date.now() - cache.at < 5 * 60_000 &&
      needed.every((id) => cache.byId.has(id))
    ) {
      return cache.byId;
    }
    const list = await bb.sdk.projects.list({ includePersonal: true });
    const byId = new Map(
      list.map((project) => [
        project.id,
        { name: project.name, remote: project.gitRemoteUrl ?? null, kind: project.kind },
      ]),
    );
    projectCache = { at: Date.now(), byId };
    return byId;
  };

  /** Last agent message per thread, kept while the thread's turn is unchanged. */
  const outputs = new Map<string, { at: number; output: string | null }>();
  const lastOutput = async (thread: Thread): Promise<string | null> => {
    const cached = outputs.get(thread.id);
    if (cached !== undefined && cached.at === thread.latestAttentionAt) return cached.output;
    let output: string | null = null;
    try {
      output = (await bb.sdk.threads.output({ threadId: thread.id })).output;
    } catch {
      output = null;
    }
    outputs.set(thread.id, { at: thread.latestAttentionAt, output });
    if (outputs.size > 600) outputs.delete(outputs.keys().next().value!);
    return output;
  };

  const readMetadata = async function* (threadIds: readonly string[]) {
    for (let index = 0; index < threadIds.length; index += 200) {
      const { threads } = await bb.sdk.threads.experimental_listPluginMetadata({
        threadIds: threadIds.slice(index, index + 200),
      });
      yield* threads;
    }
  };

  let comeback: { at: number; timer: ReturnType<typeof setTimeout> } | null = null;
  deps.signal.addEventListener("abort", () => clearTimeout(comeback?.timer), { once: true });
  /** Has every list read again when the next item that was put off is back. */
  const expectComeback = (cards: Iterable<StoredCard>) => {
    const now = Date.now();
    const at = nextReturn(cards, now);
    if (at === null || deps.signal.aborted || (comeback !== null && comeback.at <= at)) return;
    clearTimeout(comeback?.timer);
    const timer = setTimeout(
      () => {
        comeback = null;
        invalidateDecisions();
        invalidateCoordinators();
      },
      nextWakeDelayMs([at], now)!,
    );
    timer.unref?.();
    comeback = { at, timer };
  };

  const readCards = async (threadIds: readonly string[]) => {
    const cards = new Map<string, StoredCard>();
    for await (const { threadId, metadata } of readMetadata(threadIds)) {
      const parsed = storedCardSchema.safeParse(metadata[DECISION_CARD_KEY]);
      if (parsed.success) cards.set(threadId, parsed.data);
    }
    expectComeback(cards.values());
    return cards;
  };

  const readCard = async (threadId: string): Promise<StoredCard | null> =>
    (await readCards([threadId])).get(threadId) ?? null;

  /** A thread's card, what its user finished on any card, and the last rejected post. */
  const readCardState = async (threadId: string) => {
    let stored: Readonly<Record<string, unknown>> = {};
    for await (const { metadata } of readMetadata([threadId])) stored = metadata;
    const card = storedCardSchema.safeParse(stored[DECISION_CARD_KEY]).data ?? null;
    return {
      card,
      finished: readFinished(stored, card, Date.now()),
      rejected: stored[REJECTED_CARD_KEY],
    };
  };

  const writeCard = async (
    threadId: string,
    card: StoredCard | null,
    finished: readonly FinishedItem[],
    remove: readonly string[] = [],
  ) => {
    await bb.sdk.threads.updatePluginMetadata({
      threadId,
      set: {
        ...(card === null ? {} : { [DECISION_CARD_KEY]: card }),
        [FINISHED_ITEMS_KEY]: [...finished],
      },
      remove: [CHECKED_OFF_KEY, ...(card === null ? [DECISION_CARD_KEY] : []), ...remove],
    });
    invalidateDecisions();
    // A coordinator row shows its card's open questions.
    invalidateCoordinators();
  };

  const sendToThread = async (threadId: string, text: string, pictures: AnswerPictures = []) => {
    await deps.unsnoozeThenSend(threadId, async () => {
      await bb.sdk.threads.send({
        threadId,
        mode: "auto",
        input: [
          { type: "text", text, mentions: [] },
          ...pictures.map((picture) => ({ type: "localImage" as const, ...picture })),
        ],
      });
    });
  };

  const history = registerDecisionHistory(bb, {
    signal: deps.signal,
    database: deps.database,
    projects,
    titleOf,
  });

  // ── Decisions ─────────────────────────────────────────────────────────────
  const pendingInteractions = async (threadId: string): Promise<Interaction[]> =>
    (await bb.sdk.threads.interactions.list({ threadId })).filter(
      (interaction) => interaction.status === "pending",
    );

  const readSnoozes = async () => {
    const agentSnoozed = await deps.agentSnoozedIds();
    return {
      agentSnoozed,
      snoozed: (thread: Thread, now: number) =>
        (deps.snoozeRow(thread.id)?.snoozedUntil ?? 0) > now,
      userSnoozed: (thread: Thread, now: number) =>
        (deps.snoozeRow(thread.id)?.snoozedUntil ?? 0) > now && !agentSnoozed.has(thread.id),
    };
  };

  const readDismissed = async () =>
    dismissedSchema.safeParse(await bb.storage.kv.get(DISMISSED_KEY)).data ?? {};

  const isOpenFailure = (
    thread: Thread,
    now: number,
    dismissed: Readonly<Record<string, number>>,
  ) =>
    isFailed(thread) &&
    thread.updatedAt >= now - FAILED_WINDOW_MS &&
    (dismissed[thread.id] ?? 0) < thread.updatedAt;

  const listDecisions = async ({ projectId }: { projectId: string | null }): Promise<Decisions> => {
    const now = Date.now();
    const { idleMinutes } = await deps.settings();
    const scope = projectId === null ? {} : { projectId };
    const [live, archived, snoozes, dismissed] = await Promise.all([
      bb.sdk.threads.list({ ...scope, archived: false, limit: 500 }),
      bb.sdk.threads.list({ ...scope, archived: true, limit: 100 }),
      readSnoozes(),
      readDismissed(),
    ]);
    const byProject = await projects([...new Set(live.map((thread) => thread.projectId))]);
    const visible = live.filter(
      (thread) => thread.visibility === "visible" && thread.deletedAt === null,
    );
    const byId = new Map([...visible, ...archived].map((thread) => [thread.id, thread]));
    const snoozed = (thread: Thread) => snoozes.snoozed(thread, now);
    const userSnoozed = (thread: Thread) => snoozes.userSnoozed(thread, now);
    const base = (thread: Thread, at: number) => ({
      threadId: thread.id,
      projectId: thread.projectId,
      projectName: byProject.get(thread.projectId)?.name ?? null,
      title: titleOf(thread),
      at,
    });

    const failed: Decisions["failed"] = [];
    const failedCandidates = [
      ...visible.filter((thread) => thread.archivedAt === null),
      ...archived.filter(
        (thread) =>
          thread.visibility === "visible" &&
          thread.parentThreadId !== null &&
          thread.archivedAt !== null &&
          thread.archivedAt > now - ARCHIVED_FAILED_WINDOW_MS,
      ),
    ];
    for (const thread of failedCandidates) {
      if (!isOpenFailure(thread, now, dismissed) || userSnoozed(thread)) continue;
      const parent = thread.parentThreadId ? byId.get(thread.parentThreadId) : undefined;
      failed.push({
        ...base(thread, thread.statusChangedAt ?? thread.updatedAt),
        detail:
          thread.runtime.failure === "provisioning" ? "The environment could not be set up." : null,
        archived: thread.archivedAt !== null,
        parentTitle: parent ? titleOf(parent) : null,
      });
    }

    const questions: Decisions["questions"] = [];
    const approvals: Decisions["approvals"] = [];
    const asking = visible.filter(
      (thread) => thread.hasPendingInteraction && thread.archivedAt === null,
    );
    await mapLimit(asking, 6, async (thread) => {
      let pending: Interaction[] = [];
      try {
        pending = await pendingInteractions(thread.id);
      } catch (error) {
        bb.log.warn(`decisions: interactions for ${thread.id} failed: ${String(error)}`);
      }
      for (const interaction of pending) {
        const parsed = parseQuestions(interaction);
        if (parsed !== null) {
          questions.push({
            ...base(thread, interaction.createdAt),
            interactionId: interaction.id,
            via: parsed.via,
            questions: parsed.questions,
          });
        } else {
          approvals.push({
            ...base(thread, interaction.createdAt),
            detail: approvalDetail(interaction),
          });
        }
      }
    });

    const cardMap = await readCards(visible.map((thread) => thread.id));
    const cards: Decisions["cards"] = [];
    const shownIds = new Set<string>([
      ...failed.map((row) => row.threadId),
      ...questions.map((row) => row.threadId),
      ...approvals.map((row) => row.threadId),
    ]);
    for (const [threadId, card] of cardMap) {
      const thread = byId.get(threadId);
      if (thread === undefined || thread.archivedAt !== null) continue;
      if (openItemCount(card) === 0 || userSnoozed(thread)) continue;
      if (!card.items.some((item) => isWaiting(item, now))) {
        shownIds.add(threadId);
        continue;
      }
      // The contract leaves out what only the server needs of a card.
      cards.push({ ...base(thread, card.postedAt), ...card });
      shownIds.add(threadId);
    }

    const idleMs = idleMinutes * 60_000;
    const quiet = visible
      .filter(
        (thread) =>
          thread.archivedAt === null &&
          thread.status === "idle" &&
          isUnread(thread) &&
          !shownIds.has(thread.id) &&
          !snoozed(thread) &&
          now - thread.latestAttentionAt >= idleMs,
      )
      .sort((a, b) => b.latestAttentionAt - a.latestAttentionAt)
      .slice(0, MAX_UNREAD_LOOKUPS);
    const stalled: Decisions["stalled"] = [];
    const unread: Decisions["unread"] = [];
    const fyi: Decisions["fyi"] = [];
    await mapLimit(quiet, 6, async (thread) => {
      const output = await lastOutput(thread);
      if (output !== null && saysNothingForUser(output)) {
        fyi.push({ threadId: thread.id, title: titleOf(thread) });
      } else if (endsMidTask(output)) {
        stalled.push({
          ...base(thread, thread.latestAttentionAt),
          excerpt: output ? excerpt(output) : "",
        });
      } else {
        unread.push({ ...base(thread, thread.latestAttentionAt), excerpt: excerpt(output ?? "") });
      }
    });

    // Context rather than work: the parked threads, so an inbox that has
    // nothing for the user still accounts for where the rest of them went.
    const snoozedRows: Decisions["snoozed"] = [];
    for (const parked of parkedThreads(visible, (threadId) => deps.snoozeRow(threadId), now)) {
      snoozedRows.push({
        ...base(parked.thread, parked.snoozedAt),
        snoozedUntil: parked.snoozedUntil,
      });
    }

    const newest = <T extends { at: number }>(rows: T[]) => rows.sort((a, b) => b.at - a.at);
    return {
      failed: newest(failed),
      questions: newest(questions),
      approvals: newest(approvals),
      cards: newest(cards),
      stalled: newest(stalled),
      unread: newest(unread),
      fyi,
      // Already newest snooze first, from `parkedThreads`.
      snoozed: snoozedRows,
      idleMinutes,
      generatedAt: now,
    };
  };

  // ── Coordinators ──────────────────────────────────────────────────────────
  // Scored from behaviour (lib/coordinator-classifier.ts): long-running,
  // dispatching worker threads, and woken by automations and snoozes. Scores
  // are cached per thread and redone only after a new turn, at most hourly.
  let verdicts: Record<string, StoredVerdict> | null = null;
  let overrides = new Map<string, "on" | "off">();
  /** Coordinator ids as last decided, for the synchronous agent configure. */
  let coordinatorIdSet: ReadonlySet<string> = new Set();

  const readVerdicts = async () =>
    (verdicts ??= verdictsSchema.safeParse(await bb.storage.kv.get(VERDICTS_KEY)).data ?? {});

  const rootCandidates = (open: Thread[]) =>
    open.filter(
      (thread) =>
        thread.parentThreadId === null &&
        thread.visibility === "visible" &&
        thread.archivedAt === null &&
        thread.deletedAt === null,
    );

  const scoreThread = async (thread: Thread, now: number): Promise<StoredVerdict> => {
    const [workers, history] = await Promise.all([
      bb.sdk.threads.count({
        parentThreadId: thread.id,
        includeArchived: true,
        includeHidden: true,
      }),
      bb.sdk.threads.promptHistory({ threadId: thread.id, limit: 200 }),
    ]);
    const prompts = history.map((entry) => ({
      createdAt: entry.createdAt,
      text: entry.input.map((part) => ("text" in part ? String(part.text) : "")).join(""),
    }));
    const verdict = scoreCoordinator({
      ageDays: (now - thread.createdAt) / DAY_MS,
      workers: workers.total,
      ...promptSignals(prompts, now),
      namesRole: namesRole(thread.title, thread.titleFallback),
    });
    const previous = verdicts?.[thread.id];
    return {
      score: verdict.score,
      positiveAt: verdict.isCoordinator ? now : (previous?.positiveAt ?? null),
      checkedAt: now,
      attentionAt: thread.latestAttentionAt,
      title: thread.title,
      reasons: verdict.reasons,
    };
  };

  const decide = (threads: readonly Thread[], store: Record<string, StoredVerdict>, now: number) =>
    threads.filter((thread) => {
      const override = overrides.get(thread.id);
      return override === undefined ? holdsCoordinator(store[thread.id], now) : override === "on";
    });

  let classifying: Promise<void> | null = null;
  /** Rescore threads whose turn changed since their last score; one pass at a time. */
  const classify = (threads: readonly Thread[], force = false): Promise<void> => {
    classifying ??= (async () => {
      try {
        const now = Date.now();
        const store = { ...(await readVerdicts()) };
        const live = new Set(threads.map((thread) => thread.id));
        for (const id of Object.keys(store)) if (!live.has(id)) delete store[id];
        const stale = threads.filter((thread) => {
          if ((now - thread.createdAt) / DAY_MS < MIN_AGE_DAYS) return false;
          const known = store[thread.id];
          if (known === undefined || force) return true;
          // A rename changes the role-name signal: rescore at once.
          if ((known.title ?? null) !== thread.title) return true;
          return (
            known.attentionAt !== thread.latestAttentionAt && now - known.checkedAt > 3_600_000
          );
        });
        await mapLimit(stale, 4, async (thread) => {
          if (deps.signal.aborted) return;
          try {
            store[thread.id] = await scoreThread(thread, now);
          } catch (error) {
            bb.log.warn(`decisions: scoring ${thread.id} failed: ${String(error)}`);
          }
        });
        if (deps.signal.aborted) return;
        verdicts = store;
        await bb.storage.kv.set(VERDICTS_KEY, store);
        const before = [...coordinatorIdSet].sort().join(",");
        coordinatorIdSet = new Set(decide(threads, store, now).map((thread) => thread.id));
        if ([...coordinatorIdSet].sort().join(",") !== before || stale.length > 0) {
          invalidateCoordinators();
        }
      } finally {
        classifying = null;
      }
    })();
    return classifying;
  };

  const readOverrides = async (threads: readonly Thread[]) => {
    const next = new Map<string, "on" | "off">();
    const lists = new Map<string, string[]>();
    for await (const { threadId, metadata } of readMetadata(threads.map((thread) => thread.id))) {
      const value = metadata[COORDINATOR_OVERRIDE_KEY];
      if (value === "on" || value === "off") next.set(threadId, value);
      const list = storedProjectsSchema.safeParse(metadata[COORDINATOR_PROJECTS_KEY]);
      if (list.success) lists.set(threadId, list.data);
    }
    overrides = next;
    projectLists = lists;
  };

  /** Coordinators now: cached scores at once, with stale ones rescored in the background. */
  const coordinatorThreads = async (open?: Thread[]): Promise<Thread[]> => {
    const threads = rootCandidates(open ?? (await listOpenThreads(bb, deps.signal)));
    const [store] = await Promise.all([readVerdicts(), readOverrides(threads)]);
    const decided = decide(threads, store, Date.now());
    coordinatorIdSet = new Set(decided.map((thread) => thread.id));
    void classify(threads).catch((error: unknown) =>
      bb.log.warn(`decisions: classification failed: ${String(error)}`),
    );
    return decided;
  };

  /** Score one thread now, for the CLI, and report why. */
  const explainCoordinator = async (threadId: string) => {
    const [thread] = await bb.sdk.threads.list({
      threadIds: [threadId],
      archived: false,
      includeHidden: true,
      limit: 1,
    });
    if (thread === undefined) throw new Error(`No open thread ${threadId}.`);
    const verdict = await scoreThread(thread, Date.now());
    const store = { ...(await readVerdicts()), [threadId]: verdict };
    verdicts = store;
    await bb.storage.kv.set(VERDICTS_KEY, store);
    const { threads: rows } = await bb.sdk.threads.experimental_listPluginMetadata({
      threadIds: [threadId],
    });
    const value = rows[0]?.metadata[COORDINATOR_OVERRIDE_KEY];
    const next = new Map(overrides);
    if (value === "on" || value === "off") next.set(threadId, value);
    else next.delete(threadId);
    overrides = next;
    const override = overrides.get(threadId) ?? null;
    const isCoordinator =
      override === null ? holdsCoordinator(verdict, Date.now()) : override === "on";
    // The agent configure reads this set synchronously: a thread made a
    // coordinator gets its status tool from its next turn on.
    const ids = new Set(coordinatorIdSet);
    if (isCoordinator) ids.add(threadId);
    else ids.delete(threadId);
    coordinatorIdSet = ids;
    invalidateCoordinators();
    work.invalidate();
    return { verdict, override, isCoordinator };
  };

  const setCoordinatorOverride = async (threadId: string, value: "on" | "off" | "auto") => {
    await bb.sdk.threads.updatePluginMetadata(
      value === "auto"
        ? { threadId, remove: [COORDINATOR_OVERRIDE_KEY] }
        : { threadId, set: { [COORDINATOR_OVERRIDE_KEY]: value } },
    );
    if (value === "off") {
      // The next run of the check ends it too, so a failure here can wait.
      await setup
        .removeCheck(threadId)
        .catch((error: unknown) =>
          bb.log.warn(`decisions: ending the check of ${threadId} failed: ${String(error)}`),
        );
    }
    return explainCoordinator(threadId);
  };

  /**
   * The projects a coordinator looks after instead of its own, by thread id.
   * Thread metadata like the override, so it goes when the thread does.
   */
  let projectLists: ReadonlyMap<string, string[]> = new Map();
  const repoReadings = createReadings(bb.storage.kv, REPO_READINGS_PREFIX, repoMeasurementSchema);
  const workerReadings = createReadings(
    bb.storage.kv,
    WORKER_READINGS_PREFIX,
    projectWorkersSchema,
  );

  /** A list's groups, from what is known about each repository so far. */
  const groupsFor = async (entries: readonly string[]) => {
    const byProject = await projects();
    const remotes = [...byProject.values()].flatMap(
      ({ remote }) => githubRepoFromRemote(remote) ?? [],
    );
    const named = entries.filter((entry) => entry.includes("/"));
    const repos = await repoReadings.read([...remotes, ...named].map(repoKey));
    return { groups: groupProjects(entries, byProject, repos), repos };
  };

  const rollUpList = async (entries: readonly string[]) => {
    const { groups, repos } = await groupsFor(entries);
    const projectIds = groups.flatMap((group) => group.projectIds);
    const workers = await workerReadings.read(projectIds);
    return {
      ...rollUp(groups, repos, workers, Date.now()),
      projectIds,
      // A failed read waits for the hour; only one never tried is worth a catch-up.
      unread:
        groups.some((group) => group.repos.some((repo) => !repos.has(repoKey(repo)))) ||
        projectIds.some((id) => !workers.has(id)),
    };
  };
  type RollUp = Awaited<ReturnType<typeof rollUpList>>;

  const rollUpCoordinators = async (threads: readonly Thread[]) => {
    const rollUps = new Map<string, RollUp>();
    for (const thread of threads) {
      const entries = projectLists.get(thread.id);
      if (entries === undefined) continue;
      try {
        rollUps.set(thread.id, await rollUpList(entries));
      } catch (error) {
        bb.log.warn(`decisions: projects of ${thread.id} failed: ${String(error)}`);
        rollUps.set(thread.id, { metrics: null, projects: [], projectIds: [], unread: false });
      }
    }
    if ([...rollUps.values()].some(({ unread }) => unread)) catchUpUnread();
    return rollUps;
  };
  // A refresh under way may have started before the list was set. It
  // invalidates the rows when it ends, and that read asks again.
  const catchUpUnread = () => {
    if (refreshing === null) scheduleCatchUp();
  };

  /** Which bb projects each of these coordinators looks after, by thread id. */
  const coverageOf = async (threads: readonly Thread[]) => {
    const byProject = await projects(threads.map((thread) => thread.projectId));
    const lists = new Map(
      threads.map((thread) => {
        const isPersonal = byProject.get(thread.projectId)?.kind === "personal";
        return [thread.id, projectLists.get(thread.id) ?? (isPersonal ? [] : [thread.projectId])];
      }),
    );
    const remotes = [...byProject.values()].flatMap(
      ({ remote }) => githubRepoFromRemote(remote) ?? [],
    );
    const named = [...lists.values()].flat().filter((entry) => entry.includes("/"));
    const repos = await repoReadings.read([...remotes, ...named].map(repoKey));
    return coveredProjects(lists, byProject, repos);
  };

  /** Resolve a list for the CLI against the projects as they are now. */
  const parseCoordinatorProjects = async (text: string) => {
    projectCache = null;
    return parseProjectList(text, await projects());
  };

  const setCoordinatorProjects = async (threadId: string, entries: readonly string[] | null) => {
    await bb.sdk.threads.updatePluginMetadata(
      entries === null
        ? { threadId, remove: [COORDINATOR_PROJECTS_KEY] }
        : { threadId, set: { [COORDINATOR_PROJECTS_KEY]: [...entries] } },
    );
  };

  /** What one thread's metadata says about it as a coordinator, read now. */
  const readCoordinatorMarks = async (threadId: string) => {
    let marks: { override?: unknown; projects?: string[] | undefined } = {};
    for await (const { metadata } of readMetadata([threadId])) {
      marks = {
        override: metadata[COORDINATOR_OVERRIDE_KEY],
        projects: storedProjectsSchema.safeParse(metadata[COORDINATOR_PROJECTS_KEY]).data,
      };
    }
    return marks;
  };

  /** What `bb decisions coordinator` says about a thread's list; nothing without one. */
  const describeCoordinatorProjects = async (threadId: string): Promise<string[]> => {
    const { projects: entries } = await readCoordinatorMarks(threadId);
    if (entries === undefined) return [];
    const { projects: rows, projectIds, unread } = await rollUpList(entries);
    const isCoordinator = coordinatorIdSet.has(threadId);
    if (unread && isCoordinator) catchUpUnread();
    const own = (await bb.sdk.threads.get({ threadId })).projectId;
    const lines = describeProjects(rows);
    if (!projectIds.includes(own)) {
      const name = (await projects()).get(own)?.name ?? own;
      lines.push(`  Its own project, ${name}, is not on the list and does not count.`);
    }
    if (!isCoordinator) lines.push("  The list takes effect once the thread is a coordinator.");
    return lines;
  };

  const readMetrics = async () =>
    metricsStoreSchema.safeParse(await bb.storage.kv.get(METRICS_KEY)).data ?? {};

  const threadHistory = createCoordinatorHistory(bb, deps.signal, () => {
    invalidateCoordinators();
    work.invalidate();
  });
  const work = registerWork(bb, {
    openThreads: () => listOpenThreads(bb, deps.signal),
    archive: () => threadHistory.read(),
    coordinators: (open) => coordinatorThreads(open),
    projects: (needed) => projects(needed),
    coverage: (threads) => coverageOf(threads),
    listedRepos: async (threadId) => {
      const entries = projectLists.get(threadId);
      return entries ? (await groupsFor(entries)).groups.flatMap((group) => group.repos) : null;
    },
    readSoon: () => catchUpUnread(),
  });

  // ── Status lines from a small model ───────────────────────────────────────
  const labeler = createStatusLabeler(deps.signal, (message) => bb.log.warn(message));
  const labelQueue = new Map<string, { at: number; message: string }>();
  let labeling = false;
  const drainLabels = async () => {
    if (labeling) return;
    labeling = true;
    try {
      while (labelQueue.size > 0 && !deps.signal.aborted) {
        const [threadId, job] = labelQueue.entries().next().value!;
        labelQueue.delete(threadId);
        const { statusModel } = await deps.settings();
        const label = await labeler(statusModel, job.message).catch(() => null);
        if (label === null) continue;
        const labels = labelsSchema.safeParse(await bb.storage.kv.get(LABELS_KEY)).data ?? {};
        labels[threadId] = { at: job.at, label };
        await bb.storage.kv.set(LABELS_KEY, labels);
        invalidateCoordinators();
      }
    } finally {
      labeling = false;
    }
  };

  const coordinatorMetrics = async (threads: Thread[]) => {
    const metrics = await readMetrics();
    const missing = threads.filter((thread) => !metrics[thread.projectId]);
    const scopes = new Map<string, ThreadScope>();
    if (missing.length === 0) return { metrics, scopes };
    try {
      const byProject = await projects(missing.map((thread) => thread.projectId));
      for (const { projectId } of missing) {
        const project = byProject.get(projectId);
        if (project?.kind === "personal") scopes.set(projectId, "personal");
        else if (githubRepoFromRemote(project?.remote) === null) scopes.set(projectId, "workers");
      }
      // Only a missing repository measurement needs a GitHub catch-up.
      if (missing.some((thread) => !scopes.has(thread.projectId))) scheduleCatchUp();
    } catch (error) {
      bb.log.warn(`decisions: coordinator projects failed: ${String(error)}`);
    }
    return { metrics, scopes };
  };

  const archivedPullCounts = createArchivedPullCounts(
    async (entries) => {
      const byProject = await projects();
      const sources = await mapLimit(entries, 6, async (entry) => {
        deps.signal.throwIfAborted();
        const output = await bb.sdk.threads.output({ threadId: entry.id }).catch(() => null);
        return {
          entry,
          links: reportPullLinks(output?.output ?? null),
          repo: githubRepoFromRemote(byProject.get(entry.projectId)?.remote),
        };
      });
      return resolveArchivedPulls(sources, deps.gh, deps.signal);
    },
    invalidateCoordinators,
    deps.signal,
    (error) => bb.log.warn(`decisions: archived PRs failed: ${String(error)}`),
  );

  const coordinatorDetails = async (threads: Thread[], personalOpen: Thread[]) => {
    const targets = [...threads, ...personalOpen];
    const statuses = new Map<string, z.output<typeof storedStatusSchema>>();
    const asked = new Map<string, number>();
    const now = Date.now();
    for await (const { threadId, metadata } of readMetadata(targets.map((thread) => thread.id))) {
      const status = storedStatusSchema.safeParse(metadata[COORDINATOR_STATUS_KEY]);
      if (status.success) statuses.set(threadId, status.data);
      const card = storedCardSchema.safeParse(metadata[DECISION_CARD_KEY]);
      if (card.success) {
        asked.set(
          threadId,
          card.data.items.filter((item) => item.kind === "question" && isWaiting(item, now)).length,
        );
      }
    }
    await mapLimit(
      targets.filter((thread) => thread.hasPendingInteraction),
      6,
      async ({ id }) => {
        try {
          const pending = await bb.sdk.threads.interactions.list({ threadId: id });
          for (const interaction of pending) {
            if (interaction.status !== "pending") continue;
            const count = parseQuestions(interaction)?.questions.length ?? 0;
            asked.set(id, (asked.get(id) ?? 0) + count);
          }
        } catch (error) {
          bb.log.warn(`decisions: interactions for ${id} failed: ${String(error)}`);
        }
      },
    );
    const personalQuestions = personalOpen.reduce(
      (sum, thread) => sum + (asked.get(thread.id) ?? 0),
      0,
    );
    return { statuses, asked, personalQuestions };
  };

  const coordinatorIds: CoverDeps["coordinatorIds"] = async (open) =>
    new Set((await coordinatorThreads([...open])).map((thread) => thread.id));
  const covers = registerCovers(bb, {
    host: deps.host,
    database: deps.database,
    coordinatorIds,
    signal: deps.signal,
  });
  const projectPictures = registerProjectPictures(bb, {
    host: deps.host,
    gh: deps.gh,
    store: covers.store,
    signal: deps.signal,
  });
  const projectStates = registerProjectStates(bb, {
    archived: projectPictures.archived,
    signal: deps.signal,
  });
  const topics = registerTopics(bb, {
    host: deps.host,
    database: deps.database,
    coordinatorIds,
    namer: async () => (await deps.settings()).topicNamer,
    text: deps.text,
    signal: deps.signal,
  });

  const listCoordinators = async (): Promise<{ coordinators: CoordinatorRow[] }> => {
    const open = await listOpenThreads(bb, deps.signal);
    const threads = await coordinatorThreads(open);
    const [rollUps, coverage] = await Promise.all([
      rollUpCoordinators(threads),
      coverageOf(threads),
    ]);
    const [{ metrics, scopes }, labelsRaw, { statusModel }] = await Promise.all([
      coordinatorMetrics(threads.filter((thread) => !rollUps.has(thread.id))),
      bb.storage.kv.get(LABELS_KEY),
      deps.settings(),
    ]);
    const labels = labelsSchema.safeParse(labelsRaw).data ?? {};
    const { isFamilyRunning } = threadFamilies(open);
    const archive = scopes.size > 0 ? await threadHistory.read() : undefined;
    const { totalsFor, personalOpen, personalArchive } = coordinatorThreadTotals(
      threads,
      scopes,
      open,
      archive,
      Date.now(),
      new Map([...rollUps].map(([id, { projectIds }]) => [id, projectIds])),
    );
    const archivedPulls = personalArchive && archivedPullCounts(personalArchive);
    const { statuses, asked, personalQuestions } = await coordinatorDetails(threads, personalOpen);
    // A row without its cover is better than no rows.
    const coverOf = await covers.coversOfCoordinators(threads).catch((error: unknown) => {
      bb.log.warn(`decisions: covers failed: ${String(error)}`);
      return null;
    });
    /** The total over a coordinator's list, or its own project's numbers. */
    const numbersFor = (thread: Thread) => {
      const rolledUp = rollUps.get(thread.id);
      if (rolledUp) {
        return { personal: false, projects: rolledUp.projects, metrics: rolledUp.metrics };
      }
      return {
        personal: scopes.get(thread.projectId) === "personal",
        metrics: metrics[thread.projectId] ?? null,
      };
    };
    const coordinators = await mapLimit(threads, 6, async (thread): Promise<CoordinatorRow> => {
      const status = statuses.get(thread.id);
      // A status older than the last turn is stale; the last message wins then.
      let headline = status?.headline ?? null;
      let headlineAt = status?.updatedAt ?? null;
      if (status === undefined || status.updatedAt < thread.latestAttentionAt - 60_000) {
        const label = labels[thread.id];
        if (label !== undefined && label.at === thread.latestAttentionAt && statusModel !== "off") {
          headline = label.label;
          headlineAt = label.at;
        } else {
          const output = await lastOutput(thread);
          if (output !== null && output.trim().length > 0) {
            headline = label?.label ?? firstSentence(output);
            headlineAt = thread.latestAttentionAt;
            if (statusModel !== "off") {
              labelQueue.set(thread.id, { at: thread.latestAttentionAt, message: output });
            } else {
              headline = firstSentence(output);
            }
          }
        }
      }
      const { personal, ...numbers } = numbersFor(thread);
      return {
        threadId: thread.id,
        projectId: thread.projectId,
        projectIds: coverage.get(thread.id) ?? [],
        title: titleOf(thread),
        isWorking: isFamilyRunning(thread),
        headline,
        headlineAt,
        ...totalsFor(thread),
        openQuestions: (asked.get(thread.id) ?? 0) + (personal ? personalQuestions : 0),
        ...(personal && archivedPulls && { archivedPulls }),
        ...numbers,
        ...(coverOf?.has(thread.id) && { cover: coverOf.get(thread.id)! }),
      };
    });
    if (labelQueue.size > 0) void drainLabels();
    return { coordinators };
  };

  let lastCatchUp = 0;
  const scheduleCatchUp = () => {
    if (Date.now() - lastCatchUp < 10 * 60_000 || deps.signal.aborted) return;
    lastCatchUp = Date.now();
    void refreshMetrics().catch((error: unknown) =>
      bb.log.warn(`decisions: metrics catch-up failed: ${String(error)}`),
    );
  };

  let refreshing: Promise<void> | null = null;
  /** A repository's numbers. What the backlog is drawn from is kept on the way. */
  const readRepo = async (github: GhRunner, repo: string) => {
    const read = await measureRepo(github, repo, deps.signal);
    if (!deps.signal.aborted) await work.keep(repo, read?.complete ? read.work : null);
    return read;
  };
  /**
   * Read GitHub and the worker threads for one refresh. However many rows ask
   * for a repository or a project, it is read once.
   */
  const refreshReads = (gh: GhRunner) => {
    const github = stopOnRateLimit(gh);
    const repos = new Map<string, ReturnType<typeof measureRepo>>();
    const workers = new Map<string, Promise<ProjectWorkers>>();
    return {
      repo(repo: string) {
        const key = repoKey(repo);
        const read = repos.get(key) ?? readRepo(github, repo);
        repos.set(key, read);
        return read;
      },
      workers(projectId: string) {
        const read = workers.get(projectId) ?? readProjectWorkers(bb, projectId);
        workers.set(projectId, read);
        return read;
      },
      repoKeys: () => repos.keys(),
    };
  };
  type RefreshReads = ReturnType<typeof refreshReads>;

  /** The rows without a list: one project, one repository each. */
  const refreshOwnProjects = async (threads: readonly Thread[], reads: RefreshReads) => {
    const byProject = await projects([...new Set(threads.map((thread) => thread.projectId))]);
    const targets = [
      ...new Map(
        threads.flatMap((thread) => {
          const repo = githubRepoFromRemote(byProject.get(thread.projectId)?.remote);
          return repo === null ? [] : [[thread.projectId, repo] as const];
        }),
      ),
    ];
    const current = await readMetrics();
    const next: Record<string, CoordinatorMetrics> = {};
    await mapLimit(targets, 2, async ([projectId, repo]) => {
      if (deps.signal.aborted) return;
      try {
        const read = await reads.repo(repo);
        if (read !== null) {
          const workers = await reads.workers(projectId);
          next[projectId] = combineMetrics(repo, [read.measurement], [workers]);
        } else if (current[projectId]) next[projectId] = current[projectId]!;
      } catch (error) {
        bb.log.warn(`decisions: metrics for ${repo} failed: ${String(error)}`);
        if (current[projectId]) next[projectId] = current[projectId]!;
      }
    });
    if (!deps.signal.aborted) await bb.storage.kv.set(METRICS_KEY, next);
  };

  /** The repositories and projects on coordinators' lists, each kept on its own. */
  const refreshListed = async (threads: readonly Thread[], reads: RefreshReads) => {
    const lists = threads.flatMap((thread) => projectLists.get(thread.id) ?? []);
    const { groups } = await groupsFor(lists);
    const repos = new Map(
      groups.flatMap((group) => group.repos.map((repo) => [repoKey(repo), repo] as const)),
    );
    const projectIds = new Set(groups.flatMap((group) => group.projectIds));
    const keep = async <T>(
      store: ReturnType<typeof createReadings<T>>,
      key: string,
      read: () => Promise<T | null>,
    ) => {
      if (deps.signal.aborted) return;
      const value = await read().catch(() => null);
      if (deps.signal.aborted) return;
      if (value !== null) return store.write(key, { value });
      bb.log.warn(`decisions: metrics for ${key} failed`);
      const last = (await store.read([key])).get(key)?.value;
      await store.write(key, { value: last, failedAt: Date.now() });
    };
    await mapLimit([...repos], 2, ([key, repo]) =>
      keep(repoReadings, key, async () => {
        const read = await reads.repo(repo);
        // Half a measurement would leave closed issues out of a total unseen.
        return read?.complete ? read.measurement : null;
      }),
    );
    await mapLimit([...projectIds], 2, (id) => keep(workerReadings, id, () => reads.workers(id)));
    if (deps.signal.aborted) return;
    await repoReadings.keepOnly(new Set(repos.keys()));
    await workerReadings.keepOnly(projectIds);
  };

  const refreshMetrics = (): Promise<void> => {
    refreshing ??= (async () => {
      try {
        const gh = await deps.gh();
        if (gh === null) return;
        const threads = await coordinatorThreads();
        const reads = refreshReads(gh);
        const listed = threads.filter((thread) => projectLists.has(thread.id));
        await refreshOwnProjects(
          threads.filter((thread) => !projectLists.has(thread.id)),
          reads,
        );
        await refreshListed(listed, reads);
        if (!deps.signal.aborted) await work.keepOnly(reads.repoKeys());
        for (const prefix of OUTDATED_METRICS) {
          for (const key of await bb.storage.kv.list(prefix)) await bb.storage.kv.delete(key);
        }
      } finally {
        refreshing = null;
      }
      if (deps.signal.aborted) return;
      invalidateCoordinators();
      work.invalidate();
    })();
    return refreshing;
  };

  bb.background.schedule("coordinator-metrics", "23 * * * *", () => {
    threadHistory.reset();
    return refreshMetrics();
  });
  // First install: fill the sidebar without waiting for the hour.
  const firstFill = setTimeout(() => {
    void readMetrics().then((metrics) =>
      Object.keys(metrics).length === 0 && !deps.signal.aborted ? refreshMetrics() : undefined,
    );
  }, 15_000);
  firstFill.unref?.();
  deps.signal.addEventListener("abort", () => clearTimeout(firstFill), { once: true });

  // ── Events ────────────────────────────────────────────────────────────────
  bb.events.on("thread.idle", () => {
    invalidateDecisions();
    invalidateCoordinators();
  });
  bb.events.on("thread.failed", () => invalidateDecisions());
  bb.background.service("decisions-watch", {
    async start(signal) {
      const unsubscribe = bb.sdk.subscribe({
        event: "thread:changed",
        callback: (event) => {
          if (event.changes.includes("interactions-changed")) {
            invalidateDecisions();
            invalidateCoordinators();
          }
          if (event.changes.some((change) => QUEUE_CHANGES.has(change))) invalidateQueue();
          // A rename or a new parent can make or unmake a coordinator; the
          // sidebar's refetch rescores the thread.
          if (event.changes.includes("title-changed") || event.changes.includes("parent-changed")) {
            invalidateCoordinators();
          }
        },
      });
      await new Promise<void>((resolve) => {
        if (signal.aborted) return resolve();
        signal.addEventListener("abort", () => resolve(), { once: true });
      });
      unsubscribe();
    },
  });

  // ── Card images ───────────────────────────────────────────────────────────
  const media = registerCardMedia(bb, { host: deps.host, signal: deps.signal, readCard });

  // ── Agent tools ───────────────────────────────────────────────────────────
  const registerTools = (text: Pick<InstructionFiles, "tool" | "read">) => {
    const postReply = (
      card: StoredCard,
      news: readonly string[],
      filledIn: readonly CardItem[],
    ): string => {
      const lines = [
        card.items.length === 0
          ? "Cleared this thread's decision card: it lists nothing for the user, so it is not on their homepage."
          : "Posted. The card is on the user's homepage Decisions list; each answer, step or hand-back arrives here as a new message.",
      ];
      if (news.length > 0) {
        const shown = news.slice(0, MAX_NEWS).map((end) => `“${end}”`);
        const more = news.length > shown.length ? ` (and ${news.length - shown.length} more)` : "";
        lines.push(text.read("decision-card-checked-off", { items: shown.join("; ") + more }));
      }
      if (filledIn.length > 0) {
        const items = filledIn.map((item) => `“${item.text}” (${item.devices!.join(", ")})`);
        lines.push(text.read("decision-card-devices", { items: items.join("; ") }));
      }
      return lines.join("\n\n");
    };
    const repeatsReply = (repeats: readonly Repeat[]): string =>
      text.read("decision-card-repeats", {
        repeats: repeats
          .map(({ posted, finished }) =>
            text.read(REPEAT_TEXTS[finished.state], {
              posted: posted.text,
              finished: finished.text,
              date: `${new Date(finished.at).toISOString().slice(0, 16).replace("T", " ")} UTC`,
              answer: finished.answer ?? "",
            }),
          )
          .join("\n"),
      });
    bb.agents.registerTool({
      name: POST_DECISION_CARD_TOOL,
      description: text.tool(POST_DECISION_CARD_TOOL).description,
      presentation: {
        label: { pending: "Posting a decision card", completed: "Posted a decision card" },
        icon: { glyph: "ListTodo" },
      },
      parameters: decisionCardInputSchema,
      async execute(input, ctx) {
        // Every file must be readable now, so a typo fails here rather
        // than as a broken tile on the user's homepage.
        const files = (input.questions ?? [])
          .flatMap(({ contextImages = [], images = [] }) => contextImages.concat(images))
          .filter((ref) => !isImageUrl(ref));
        const { unreadable, sizes, seconds } = await media.check(ctx.threadId, files);
        if (unreadable.length > 0) {
          return {
            content: [
              {
                type: "text",
                text: `Not posted: these files could not be read on this thread's machine (or are over ${MEDIA_LIMITS}): ${unreadable.join(", ")}. Fix the paths and call the tool again.`,
              },
            ],
            isError: true,
          };
        }
        const now = Date.now();
        const { card: current, finished, rejected } = await readCardState(ctx.threadId);
        const card = cardFromInput(withRelisted(input), now, sizes, seconds);
        // Dropping one silently would leave the agent waiting for a message that never comes,
        // or the user with a check on a device that can't do it.
        const unmatched = unmatchedQuotes(input, card);
        if (unmatched.length > 0) {
          const problems = unmatched.map(
            ({ field, texts }) =>
              `Not posted: \`${field}\` must quote items of \`looseEnds\` or \`relistLooseEnds\` exactly, and these match none: ${texts.map((text) => `“${text}”`).join("; ")}. Fix them and call the tool again.`,
          );
          return { content: [{ type: "text", text: problems.join("\n\n") }], isError: true };
        }
        const confirmed = confirmedItems(input);
        const repeats = findRepeats(card, current, finished, confirmed);
        if (repeats.length > 0 && !isUnchangedRepost(rejected, card, repeats, now)) {
          const named = repeats.map((repeat) => repeat.finished);
          await bb.sdk.threads.updatePluginMetadata({
            threadId: ctx.threadId,
            set: {
              [FINISHED_ITEMS_KEY]: markTold(finished, named),
              [REJECTED_CARD_KEY]: rejectedCard(card, repeats, now),
            },
          });
          return { content: [{ type: "text", text: repeatsReply(repeats) }], isError: true };
        }
        const next = keepLearnedQuestion(keepIds(keepPutOff(card, current, now), current), current);
        await writeCard(
          ctx.threadId,
          next.items.length === 0 ? null : next,
          markTold(finished, finished),
          [REJECTED_CARD_KEY],
        );
        await history.posted(ctx.threadId, next);
        return postReply(next, newlyCheckedOff(finished, confirmed), filledInDevices(input, card));
      },
    });
    bb.agents.registerTool({
      name: SET_COORDINATOR_STATUS_TOOL,
      description: text.tool(SET_COORDINATOR_STATUS_TOOL).description,
      presentation: {
        label: { pending: "Updating status", completed: "Updated status" },
        icon: { glyph: "Info" },
      },
      parameters: coordinatorStatusInputSchema,
      async execute(input, ctx) {
        await bb.sdk.threads.updatePluginMetadata({
          threadId: ctx.threadId,
          set: { [COORDINATOR_STATUS_KEY]: { headline: input.headline, updatedAt: Date.now() } },
        });
        invalidateCoordinators();
        return "Status updated. It shows under this thread's name in the sidebar.";
      },
    });
  };

  /** Tools to list for one agent session. */
  const toolsFor = (session: { thread: { id: string } }) =>
    coordinatorIdSet.has(session.thread.id)
      ? [POST_DECISION_CARD_TOOL, SET_COORDINATOR_STATUS_TOOL]
      : [POST_DECISION_CARD_TOOL];
  // The agent configure is synchronous, so the set must exist before a turn.
  const warmUp = setTimeout(() => {
    if (!deps.signal.aborted) void coordinatorThreads().catch(() => undefined);
  }, 2_000);
  warmUp.unref?.();
  deps.signal.addEventListener("abort", () => clearTimeout(warmUp), { once: true });

  const cardWork = new Map<string, Promise<unknown>>();
  const inTurn = <T>(threadId: string, work: () => Promise<T>): Promise<T> => {
    const next = (cardWork.get(threadId) ?? Promise.resolve()).then(work, work);
    cardWork.set(threadId, next);
    const forget = () => {
      if (cardWork.get(threadId) === next) cardWork.delete(threadId);
    };
    void next.then(forget, forget);
    return next;
  };

  const changeCard = async (input: CardChange): Promise<{ ok: boolean; reason?: string }> => {
    const { card, finished } = await readCardState(input.threadId);
    if (card === null) return { ok: false, reason: "This card is gone." };
    const action = actionOf(input);
    if (action.kind === "answer" && action.answer === "")
      return { ok: false, reason: "Empty answer." };
    if (action.kind === "later" && action.until <= Date.now())
      return { ok: false, reason: "That time is over." };
    const result = applyCardAction(card, input.itemId, action);
    if (result === null) return { ok: false, reason: "That item cannot do this." };
    const item = result.card.items.find((candidate) => candidate.id === input.itemId)!;
    await writeCard(input.threadId, result.card, finishedAfter(finished, item, action));
    // The thread may ask for it as soon as it has the message.
    const heard = (answer: string | null) =>
      item.learned === undefined || action.kind !== "answer"
        ? undefined
        : learned.answered(item.learned.id, answer);
    if (result.message !== null) {
      try {
        await heard(input.answer ?? null);
        await sendToThread(input.threadId, result.message, input.pictures);
        await bb.sdk.threads.markRead({ threadId: input.threadId }).catch(() => undefined);
      } catch (error) {
        await heard(null);
        await writeCard(input.threadId, card, finished);
        return { ok: false, reason: error instanceof Error ? error.message : String(error) };
      }
    }
    await history.acted(input.threadId, item, action, card.postedAt);
    return { ok: true };
  };
  const actOnCard = async (input: CardChange) =>
    input.pictures !== undefined && input.action !== "answer"
      ? { ok: false, reason: PICTURES_ONLY_WITH_ANSWER }
      : inTurn(input.threadId, () => changeCard(input));

  // ── Rules learned from the decisions ──────────────────────────────────────
  const isQuestionOf = (item: CardItem, suggestionId: string) =>
    item.learned?.id === suggestionId && item.state === "open";
  const learned = registerLearnedRules(bb, {
    signal: deps.signal,
    text: deps.text,
    limit: async () => (await deps.settings()).learnedLimit,
    ask: (threadId, question) =>
      inTurn(threadId, async () => {
        const { card, finished } = await readCardState(threadId);
        const next = withLearnedQuestion(card, question, {
          summary: "What you decided lately suggests a change to the rules that all agents read.",
          postedAt: Date.now(),
        });
        await writeCard(threadId, next, finished);
        await history.posted(threadId, next);
      }),
    withdraw: (threadId, suggestionId) =>
      inTurn(threadId, async () => {
        const { card, finished } = await readCardState(threadId);
        if (!card?.items.some((item) => isQuestionOf(item, suggestionId))) return;
        const items = card.items.filter((item) => !isQuestionOf(item, suggestionId));
        const next = items.some(({ state }) => state === "open") ? { ...card, items } : null;
        await writeCard(threadId, next, finished);
        await history.posted(threadId, next);
      }),
    isAsked: async (threadId, suggestionId) => {
      const [thread] = await bb.sdk.threads.list({
        threadIds: [threadId],
        archived: false,
        includeHidden: true,
        limit: 1,
      });
      if (thread === undefined) return false;
      const card = await readCard(threadId);
      return card?.items.some((item) => isQuestionOf(item, suggestionId)) ?? false;
    },
  });
  const review = registerWeeklyReview(bb, {
    signal: deps.signal,
    text: deps.text,
    settings: async () => {
      const { weeklyReview, learnedLimit: limit } = await deps.settings();
      return { ...weeklyReview, limit };
    },
    projects,
    isComplete: history.isCompleteSoon,
    countAnswered: history.countAnswered,
    isWaiting: learned.isWaiting,
  });

  // ── RPC handlers ──────────────────────────────────────────────────────────
  const handlers = {
    listDecisions,
    listCoordinators,
    ...covers.handlers,
    async setCoordinator({ threadId, value }: { threadId: string; value: "on" | "off" | "auto" }) {
      try {
        const result = await setCoordinatorOverride(threadId, value);
        return { ok: true, isCoordinator: result.isCoordinator };
      } catch (error) {
        return {
          ok: false,
          isCoordinator: false,
          reason: error instanceof Error ? error.message : String(error),
        };
      }
    },
    async answerInteraction(input: {
      threadId: string;
      interactionId: string;
      via: "resolve" | "respond";
      answers: Record<string, { selected: string[]; freeText?: string }>;
    }) {
      try {
        if (input.via === "resolve") {
          await bb.sdk.threads.interactions.resolve({
            threadId: input.threadId,
            interactionId: input.interactionId,
            resolution: { kind: "user_answer", answers: input.answers },
          });
        } else {
          await bb.sdk.threads.interactions.respond({
            threadId: input.threadId,
            interactionId: input.interactionId,
            value: { answers: input.answers },
          });
        }
        invalidateDecisions();
        return { ok: true };
      } catch (error) {
        return { ok: false, reason: error instanceof Error ? error.message : String(error) };
      }
    },
    actOnCard,
    async clearCard({ threadId }: { threadId: string }) {
      await writeCard(threadId, null, (await readCardState(threadId)).finished);
      await history.posted(threadId, null);
      return { ok: true };
    },
    async dismissFailure({ threadId }: { threadId: string }) {
      const dismissed = await readDismissed();
      const now = Date.now();
      const kept = Object.fromEntries(
        Object.entries(dismissed).filter(([, at]) => at > now - 90 * DAY_MS),
      );
      kept[threadId] = now;
      await bb.storage.kv.set(DISMISSED_KEY, kept);
      invalidateDecisions();
      return { ok: true };
    },
    async retryThread({ threadId }: { threadId: string }) {
      try {
        await bb.sdk.threads.retry({ threadId });
        invalidateDecisions();
        return { ok: true };
      } catch (error) {
        return { ok: false, reason: error instanceof Error ? error.message : String(error) };
      }
    },
    async continueThread({ threadId }: { threadId: string }) {
      try {
        await sendToThread(threadId, "Continue where you left off, then report back.");
        invalidateDecisions();
        return { ok: true };
      } catch (error) {
        return { ok: false, reason: error instanceof Error ? error.message : String(error) };
      }
    },
    async markThreadsRead({ threadIds }: { threadIds: string[] }) {
      await mapLimit(threadIds, 6, (threadId) =>
        bb.sdk.threads.markRead({ threadId }).catch(() => undefined),
      );
      invalidateDecisions();
      return { ok: true };
    },
  };

  /** Without repositories the user can only read: the queue's totals are the user's own work. */
  const listedProjectCounts = async (coordinators: readonly Thread[]) => {
    const [metrics, readOnly] = await Promise.all([
      readMetrics(),
      work.readOnlyRepos(coordinators),
    ]);
    const counts = new Map<string, RepoCounts>();
    const rollUps = await rollUpCoordinators(coordinators);
    for (const thread of coordinators) {
      const rolledUp = rollUps.get(thread.id);
      const own = metrics[thread.projectId];
      if (rolledUp !== undefined) {
        for (const project of rolledUp.projects) {
          if (project.repo !== null && project.counts !== null) {
            counts.set(repoKey(project.repo), project.counts);
          }
        }
      } else if (own !== undefined) counts.set(repoKey(own.repo), own);
    }
    return [...counts].flatMap(([repo, count]) => (readOnly.has(repo) ? [] : [count]));
  };

  const automations = createAutomationReader(bb, deps.signal);
  const queue = registerQueue(bb, {
    signal: deps.signal,
    database: deps.database,
    automationIds: deps.automationIds,
    automations,
    snoozeRow: deps.snoozeRow,
    invalidate: invalidateQueue,
    projects,
    lastOutput,
    readCards,
    readSnoozes,
    readDismissed,
    pendingInteractions,
    isOpenFailure,
    isFailed,
    titleOf,
    coordinatorThreads,
    looksOf: covers.looksOf,
    repoCounts: listedProjectCounts,
    parseQuestions,
    sendToThread,
    actOnCard,
    answerInteraction: handlers.answerInteraction,
    retryThread: handlers.retryThread,
    continueThread: handlers.continueThread,
    dismiss: handlers.dismissFailure,
  });

  const next = registerUpNext(bb, {
    signal: deps.signal,
    snoozeRow: deps.snoozeRow,
    automations,
    coordinatorThreads,
    projects,
    huesOf: covers.huesOf,
  });

  const sinceRead = registerSinceRead(bb, { signal: deps.signal, host: deps.host });

  const setup = registerCoordinatorSetup(bb, {
    signal: deps.signal,
    text: deps.text,
    settings: deps.settings,
    gh: deps.gh,
    projects,
    coverage: async () => coverageOf(await coordinatorThreads()),
    groups: async (threadId, projectId) => {
      const { projects: entries } = await readCoordinatorMarks(threadId);
      return (await groupsFor(entries ?? [projectId])).groups;
    },
    setCoordinator: setCoordinatorOverride,
    isTakenOff: async (threadId) => (await readCoordinatorMarks(threadId)).override === "off",
    titleOf,
    sendToThread,
  });

  const search = registerSearch(bb, {
    signal: deps.signal,
    host: deps.host,
    database: deps.database,
    gh: deps.gh,
    projects,
  });

  return {
    handlers: {
      ...handlers,
      ...queue.handlers,
      ...next.handlers,
      ...sinceRead.handlers,
      ...search.handlers,
      ...setup.handlers,
      ...topics.handlers,
      ...work.handlers,
      ...projectPictures.handlers,
      ...projectStates.handlers,
    },
    queue,
    next,
    sinceRead,
    search,
    setup,
    history,
    learned,
    review,
    covers,
    topics,
    registerTools,
    toolsFor,
    /** Whether a thread is a coordinator, as last decided. */
    isCoordinator: (threadId: string) => coordinatorIdSet.has(threadId),
    /** How many threads are on the Snoozed shelf right now, for the CLI. */
    countSnoozed: async (): Promise<number> =>
      parkedThreads(
        await bb.sdk.threads.list({ archived: false, limit: 500 }),
        (threadId) => deps.snoozeRow(threadId),
        Date.now(),
      ).length,
    refreshMetrics,
    explainCoordinator,
    setCoordinatorOverride,
    parseCoordinatorProjects,
    setCoordinatorProjects,
    describeCoordinatorProjects,
  };
}

// ── Interaction parsing ─────────────────────────────────────────────────────

type ParsedQuestion = Decisions["questions"][number]["questions"][number];

const pluginQuestionsSchema = z.object({
  questions: z.array(
    z.object({
      id: z.string(),
      prompt: z.string(),
      multiSelect: z.boolean().default(false),
      allowFreeText: z.boolean().default(true),
      options: z
        .array(
          z.object({ value: z.string(), label: z.string(), description: z.string().optional() }),
        )
        .default([]),
    }),
  ),
});

export function parseQuestions(
  interaction: Interaction,
): { via: "resolve" | "respond"; questions: ParsedQuestion[] } | null {
  const payload = interaction.payload as { kind: string; questions?: unknown; data?: unknown };
  if (payload.kind === "user_question") {
    const parsed = pluginQuestionsSchema.safeParse({ questions: payload.questions });
    return parsed.success ? { via: "resolve", questions: parsed.data.questions } : null;
  }
  if (payload.kind === "plugin") {
    const parsed = pluginQuestionsSchema.safeParse(payload.data);
    return parsed.success && parsed.data.questions.length > 0
      ? { via: "respond", questions: parsed.data.questions }
      : null;
  }
  return null;
}

function approvalDetail(interaction: Interaction): string | null {
  const payload = interaction.payload as {
    kind: string;
    title?: string;
    subject?: {
      kind?: string;
      command?: string;
      toolName?: string | null;
      writeScope?: string | null;
    };
  };
  if (payload.kind === "plugin") return payload.title ?? null;
  const subject = payload.subject;
  if (subject?.command) return subject.command;
  if (subject?.writeScope) return subject.writeScope;
  return subject?.toolName ?? null;
}
