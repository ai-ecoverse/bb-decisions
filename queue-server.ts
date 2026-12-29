import { cliCommand, PluginCliError, type BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";
import {
  answerQueueInputSchema,
  PICTURES_ONLY_WITH_ANSWER,
  type AnswerPictures,
  type AnswerQueueInput,
  type Queue,
  type QueueEntry,
} from "./lib/decisions-contract.ts";
import {
  excerpt,
  openItemCount,
  type CoordinatorMetrics,
  type StoredCard,
} from "./lib/decisions.ts";
import { ALREADY_ANSWERED, createHeldAnswers, type Outcome } from "./lib/held-answers.ts";
import type { ThreadLifecycleRow } from "./lib/lifecycle.ts";
import {
  cardItems,
  changedFiles,
  compareEntries,
  holdsUpWorkers,
  interactionItem,
  planAnswer,
  takesPictures,
  threadItem,
  type Delivery,
  type EntryBase,
  type QueueItem,
  type QueueQuestion,
} from "./lib/queue.ts";
import { sumKnown } from "./lib/repo-metrics.ts";
import { isRunning, threadFamilies } from "./lib/thread-families.ts";
import { hasWorkLeft, standsStill, unfinishedWords, type FamilyMember } from "./lib/stuck.ts";
import { listOpenThreads } from "./lib/coordinator-threads.ts";

type Thread = Awaited<ReturnType<BbPluginApi["sdk"]["threads"]["list"]>>[number];
type Interaction = Awaited<
  ReturnType<BbPluginApi["sdk"]["threads"]["interactions"]["list"]>
>[number];

const AUTOMATIONS_PLUGIN = "automations";
const LOOKUP_TRIES = 3;
const LOOKUP_PAUSE_MS = 1_000;
const NOTHING_THERE = "No longer open.";

/** What one repository adds to the queue's totals. */
export type RepoCounts = Pick<
  CoordinatorMetrics,
  "prOpen" | "prDraft" | "prFailing" | "prPassing" | "prMergedLastDay" | "issuesOpen"
>;

export interface QueueDeps {
  signal: AbortSignal;
  database: ReturnType<BbPluginApi["storage"]["database"]>;
  automationIds(): Promise<readonly string[]>;
  snoozeRow(threadId: string): ThreadLifecycleRow | undefined;
  invalidate(): void;
  projects(
    needed: readonly string[],
  ): Promise<ReadonlyMap<string, { name: string; remote: string | null; kind: string }>>;
  lastOutput(thread: Thread): Promise<string | null>;
  readCards(threadIds: readonly string[]): Promise<ReadonlyMap<string, StoredCard>>;
  readSnoozes(): Promise<{
    agentSnoozed: ReadonlySet<string>;
    snoozed(thread: Thread, now: number): boolean;
    userSnoozed(thread: Thread, now: number): boolean;
  }>;
  readDismissed(): Promise<Readonly<Record<string, number>>>;
  pendingInteractions(threadId: string): Promise<Interaction[]>;
  isOpenFailure(thread: Thread, now: number, dismissed: Readonly<Record<string, number>>): boolean;
  isFailed(thread: Thread): boolean;
  titleOf(thread: Thread): string;
  coordinatorThreads(open: Thread[]): Promise<Thread[]>;
  looksOf(threads: readonly Thread[]): Promise<Queue["covers"]>;
  repoCounts(coordinators: readonly Thread[]): Promise<RepoCounts[]>;
  parseQuestions(
    interaction: Interaction,
  ): { via: "resolve" | "respond"; questions: QueueQuestion[] } | null;
  sendToThread(threadId: string, text: string): Promise<void>;
  actOnCard(input: {
    threadId: string;
    itemId: string;
    action: "answer" | "run" | "done" | "handBack" | "notNow" | "later" | "now";
    answer?: string;
    pictures?: AnswerPictures;
    until?: number;
  }): Promise<Outcome>;
  answerInteraction(input: {
    threadId: string;
    interactionId: string;
    via: "resolve" | "respond";
    answers: Record<string, { selected: string[]; freeText?: string }>;
  }): Promise<Outcome>;
  retryThread(input: { threadId: string }): Promise<Outcome>;
  continueThread(input: { threadId: string }): Promise<Outcome>;
  dismiss(input: { threadId: string }): Promise<Outcome>;
}

const automationsSchema = z.object({
  automations: z.array(
    z.object({
      automation: z.object({
        enabled: z.boolean().optional(),
        nextRunAt: z.number().nullish(),
        lastRunAt: z.number().nullish(),
        createdByThreadId: z.string().nullish(),
        execution: z.object({ targetThreadId: z.string().optional() }).optional(),
      }),
    }),
  ),
});

const errorEventSchema = z.object({
  message: z.string().optional(),
  detail: z.string().nullish(),
});

export function registerQueue(bb: BbPluginApi, deps: QueueDeps) {
  const automationTimes = async () => {
    const waiting = new Set<string>();
    const lastRuns = new Map<string, number>();
    let answer: z.output<typeof automationsSchema>;
    try {
      answer = await bb.sdk.plugins.callRpc({
        pluginId: AUTOMATIONS_PLUGIN,
        method: "automations_overview",
        input: null,
        outputSchema: automationsSchema,
        signal: deps.signal,
      });
    } catch (error) {
      const { plugins } = await bb.sdk.plugins.list();
      const installed = plugins.some(
        (plugin) => plugin.id === AUTOMATIONS_PLUGIN && plugin.status === "running",
      );
      if (installed) throw error;
      return { waiting, lastRuns };
    }
    for (const { automation } of answer.automations) {
      const threadIds = [automation.createdByThreadId, automation.execution?.targetThreadId];
      for (const threadId of threadIds) {
        if (!threadId) continue;
        if (automation.enabled && automation.nextRunAt) waiting.add(threadId);
        lastRuns.set(threadId, Math.max(lastRuns.get(threadId) ?? 0, automation.lastRunAt ?? 0));
      }
    }
    return { waiting, lastRuns };
  };

  const failureWords = new Map<string, string | null>();
  const failureDetail = async (thread: Thread): Promise<string | null> => {
    if (thread.runtime.failure === "provisioning") return null;
    const key = `${thread.id}:${thread.statusChangedAt}`;
    const known = failureWords.get(key);
    if (known !== undefined) return known;
    let words: string | null = null;
    try {
      const [event] = await bb.sdk.threads.events.list({
        threadId: thread.id,
        types: ["provider/error", "system/error"],
        order: "desc",
        limit: 1,
      });
      const data = errorEventSchema.safeParse(event?.data).data;
      words = data?.detail || data?.message || null;
    } catch {
      return null;
    }
    failureWords.set(key, words);
    if (failureWords.size > 200) failureWords.delete(failureWords.keys().next().value!);
    return words;
  };

  const readState = async () => {
    const now = Date.now();
    const [listed, snoozes, dismissed] = await Promise.all([
      listOpenThreads(bb, deps.signal),
      deps.readSnoozes(),
      deps.readDismissed(),
    ]);
    const open = listed.filter((thread) => thread.archivedAt === null && thread.deletedAt === null);
    const visible = open.filter((thread) => thread.visibility === "visible");
    const [coordinators, projects, cards] = await Promise.all([
      deps.coordinatorThreads(open),
      deps.projects([...new Set(visible.map((thread) => thread.projectId))]),
      deps.readCards(open.map((thread) => thread.id)),
    ]);
    const { parentOf, familyOf, isFamilyRunning } = threadFamilies(open);
    const coordinatorIds = new Set(coordinators.map((thread) => thread.id));
    const coordinatorOf = (thread: Thread): QueueEntry["coordinator"] => {
      const seen = new Set<string>();
      let current: Thread | undefined = thread;
      while (current !== undefined && !seen.has(current.id) && !coordinatorIds.has(current.id)) {
        seen.add(current.id);
        current = parentOf(current);
      }
      if (current === undefined || !coordinatorIds.has(current.id)) {
        const own = coordinators.filter(
          (candidate) =>
            candidate.projectId === thread.projectId &&
            projects.get(candidate.projectId)?.kind !== "personal",
        );
        current = own.length === 1 ? own[0] : undefined;
      }
      return current === undefined ? null : { threadId: current.id, title: deps.titleOf(current) };
    };
    const base = (thread: Thread): EntryBase => ({
      threadId: thread.id,
      projectId: thread.projectId,
      projectName: projects.get(thread.projectId)?.name ?? null,
      title: deps.titleOf(thread),
      coordinator: coordinatorOf(thread),
    });
    return {
      now,
      open,
      visible,
      snoozes,
      dismissed,
      cards,
      coordinators,
      parentOf,
      familyOf,
      isFamilyRunning,
      base,
    };
  };
  type State = Awaited<ReturnType<typeof readState>>;

  const fileWords = new Map<string, string | null>();
  const filesOf = async (threadId: string, interaction: Interaction): Promise<string | null> => {
    const { payload } = interaction;
    if (payload.kind !== "approval" || payload.subject.kind !== "file_change") return null;
    const { itemId } = payload.subject;
    const key = `${threadId}:${interaction.id}`;
    const known = fileWords.get(key);
    if (known !== undefined) return known;
    let files: string | null;
    try {
      const events = await bb.sdk.threads.events.list({
        threadId,
        types: ["item/started"],
        order: "desc",
        limit: 20,
      });
      files =
        events
          .map((event) => (event.data as { item?: { id?: string } } | undefined)?.item)
          .filter((item) => item?.id === itemId)
          .map(changedFiles)
          .find((found) => found !== null) ?? null;
    } catch {
      return null;
    }
    fileWords.set(key, files);
    if (fileWords.size > 200) fileWords.delete(fileWords.keys().next().value!);
    return files;
  };

  const askedItems = async (state: State, strict: boolean): Promise<QueueItem[]> => {
    const asking = state.visible.filter((thread) => thread.hasPendingInteraction);
    const items = await Promise.all(
      asking.map(async (thread) => {
        try {
          const pending = await deps.pendingInteractions(thread.id);
          return await Promise.all(
            pending.map(async (interaction) =>
              interactionItem(
                state.base(thread),
                interaction,
                deps.parseQuestions(interaction),
                await filesOf(thread.id, interaction),
              ),
            ),
          );
        } catch (error) {
          if (strict) throw error;
          bb.log.warn(`queue: interactions for ${thread.id} failed: ${String(error)}`);
          return [];
        }
      }),
    );
    return items.flat();
  };

  const failedItems = (state: State): Promise<QueueItem[]> =>
    Promise.all(
      state.visible
        .filter(
          (thread) =>
            deps.isOpenFailure(thread, state.now, state.dismissed) &&
            thread.queuedWork !== "waiting" &&
            !state.snoozes.userSnoozed(thread, state.now),
        )
        .map(async (thread) =>
          threadItem(
            state.base(thread),
            "failed",
            thread.statusChangedAt ?? thread.updatedAt,
            thread.runtime.failure === "provisioning"
              ? "The environment could not be set up."
              : "The last turn failed.",
            await failureDetail(thread),
          ),
        ),
    );

  const cardItemsOf = (state: State): QueueItem[] =>
    state.visible.flatMap((thread) => {
      const card = state.cards.get(thread.id);
      return card === undefined || state.snoozes.userSnoozed(thread, state.now)
        ? []
        : cardItems(state.base(thread), card);
    });

  const readTimes = async (state: State) => {
    const [automations, shelved] = await Promise.all([automationTimes(), deps.automationIds()]);
    const onShelf = new Set(shelved);
    return (thread: Thread): FamilyMember => {
      const card = state.cards.get(thread.id);
      const snooze = deps.snoozeRow(thread.id);
      return {
        id: thread.id,
        running: isRunning(thread),
        asks:
          thread.hasPendingInteraction ||
          deps.isFailed(thread) ||
          (card !== undefined && openItemCount(card) > 0),
        timed:
          state.snoozes.snoozed(thread, state.now) ||
          state.snoozes.agentSnoozed.has(thread.id) ||
          (thread.queuedWork ?? "none") !== "none" ||
          automations.waiting.has(thread.id) ||
          onShelf.has(thread.id),
        quietSince: Math.max(
          thread.latestAttentionAt,
          thread.statusChangedAt ?? 0,
          thread.createdAt,
          snooze?.snoozedUntil ?? 0,
          automations.lastRuns.get(thread.id) ?? 0,
        ),
      };
    };
  };
  type MemberOf = Awaited<ReturnType<typeof readTimes>>;

  const stuckItems = async (state: State, memberOf: MemberOf): Promise<QueueItem[]> => {
    const roots = state.open.filter((thread) => state.parentOf(thread) === undefined);
    const items = await Promise.all(
      roots.map(async (root): Promise<QueueItem[]> => {
        const family = state.familyOf(root);
        const members = family.map(memberOf);
        if (!standsStill(members, state.now)) return [];
        const since = Math.max(...members.map((member) => member.quietSince));
        for (const thread of family) {
          if (thread.visibility !== "visible") continue;
          if ((state.dismissed[thread.id] ?? 0) >= since) continue;
          const output = await deps.lastOutput(thread);
          const words = unfinishedWords(output);
          if (words === null) continue;
          const closing = excerpt(output!);
          return [
            threadItem(
              state.base(thread),
              "stuck",
              since,
              words,
              closing === words ? null : closing,
            ),
          ];
        }
        return [];
      }),
    );
    return items.flat();
  };

  const countWaiting = async (state: State, threadId: string, memberOf: MemberOf) => {
    const thread = state.open.find((candidate) => candidate.id === threadId);
    if (thread === undefined) return 0;
    const idle = state
      .familyOf(thread)
      .slice(1)
      .filter((child) => {
        const member = memberOf(child);
        return !member.running && !member.asks && !member.timed;
      });
    const left = await Promise.all(
      idle.map(async (child) => hasWorkLeft(await deps.lastOutput(child))),
    );
    return left.filter(Boolean).length;
  };

  const readItems = async (state: State, strict = false) => {
    const memberOf = await readTimes(state).catch((error: unknown) => {
      if (strict) throw error;
      bb.log.warn(`queue: automations could not be read: ${String(error)}`);
      return null;
    });
    const [asked, failed, stuck] = await Promise.all([
      askedItems(state, strict),
      failedItems(state),
      memberOf === null ? [] : stuckItems(state, memberOf),
    ]);
    return { memberOf, items: [...stuck, ...failed, ...asked, ...cardItemsOf(state)] };
  };

  const deliver = async (threadId: string, delivery: Delivery): Promise<Outcome> => {
    switch (delivery.do) {
      case "answers":
        return deps.answerInteraction({ threadId, ...delivery });
      case "decide":
        await bb.sdk.threads.interactions.resolve({
          threadId,
          interactionId: delivery.interactionId,
          resolution: delivery.resolution,
        });
        if (delivery.say !== null) await deps.sendToThread(threadId, delivery.say);
        return { ok: true };
      case "cancel":
        await bb.sdk.threads.interactions.cancel({
          threadId,
          interactionId: delivery.interactionId,
        });
        return { ok: true };
      case "card":
        return deps.actOnCard({ threadId, ...delivery });
      case "retry":
        return deps.retryThread({ threadId });
      case "continue":
        return deps.continueThread({ threadId });
      case "dismiss":
        return deps.dismiss({ threadId });
      case "say":
        await deps.sendToThread(threadId, delivery.text);
        return { ok: true };
    }
  };

  const findItem = async (entryId: string): Promise<QueueItem | undefined> => {
    const { items } = await readItems(await readState(), true);
    return items.find((item) => item.entry.id === entryId);
  };

  const findItemAgain = async (entryId: string): Promise<QueueItem | undefined> => {
    for (let attempt = 1; ; attempt++) {
      try {
        return await findItem(entryId);
      } catch (error) {
        if (attempt >= LOOKUP_TRIES || deps.signal.aborted) throw error;
        await new Promise((resolve) => setTimeout(resolve, LOOKUP_PAUSE_MS));
      }
    }
  };

  const heldAnswers = createHeldAnswers(deps.database, {
    signal: deps.signal,
    changed: deps.invalidate,
    warn: (message) => bb.log.warn(message),
    async send(input) {
      const item = await findItemAgain(input.entryId);
      if (item === undefined) return { ok: false, reason: NOTHING_THERE };
      if (input.pictures !== undefined && !takesPictures(item.entry, input)) {
        return { ok: false, reason: PICTURES_ONLY_WITH_ANSWER };
      }
      const planned = planAnswer(item, input);
      return planned.ok ? deliver(item.entry.threadId, planned.delivery) : planned;
    },
  });

  const answerQueue = async (input: AnswerQueueInput) => {
    if (heldAnswers.list().some((held) => held.entryId === input.entryId)) {
      return { ok: false, reason: ALREADY_ANSWERED };
    }
    let item: QueueItem | undefined;
    try {
      item = await findItem(input.entryId);
    } catch (error) {
      return { ok: false, reason: error instanceof Error ? error.message : String(error) };
    }
    if (item === undefined) return { ok: false, reason: NOTHING_THERE };
    if (input.pictures !== undefined && !takesPictures(item.entry, input)) {
      return { ok: false, reason: PICTURES_ONLY_WITH_ANSWER };
    }
    const planned = planAnswer(item, input);
    if (!planned.ok) return planned;
    return heldAnswers.hold(input, item.entry.threadId, planned.label);
  };

  const listQueue = async (): Promise<Queue> => {
    const state = await readState();
    const [{ memberOf, items }, counts] = await Promise.all([
      readItems(state),
      deps.repoCounts(state.coordinators),
    ]);
    const held = heldAnswers.list();
    const heldIds = new Set(held.map((answer) => answer.entryId));
    const waiting = new Map<string, Promise<number>>();
    const waitingFor = (threadId: string) => {
      if (memberOf === null) return Promise.resolve(0);
      const known = waiting.get(threadId) ?? countWaiting(state, threadId, memberOf);
      waiting.set(threadId, known);
      return known;
    };
    const later = items
      .flatMap(({ entry, laterUntil }) =>
        laterUntil !== undefined && laterUntil > state.now && !heldIds.has(entry.id)
          ? [{ ...entry, until: laterUntil }]
          : [],
      )
      .sort((a, b) => a.until - b.until);
    const laterIds = new Set(later.map((entry) => entry.id));
    const entries = await Promise.all(
      items
        .filter(({ entry }) => !heldIds.has(entry.id) && !laterIds.has(entry.id))
        .map(async ({ entry }) => {
          const count = holdsUpWorkers(entry.kind) ? await waitingFor(entry.threadId) : 0;
          return Object.assign(entry, { waiting: count });
        }),
    );
    const sum = (key: "prOpen" | "prDraft" | "prFailing" | "issuesOpen") =>
      counts.reduce((total, count) => total + count[key], 0);
    const named = new Set(
      [...entries, ...later].flatMap(({ threadId, coordinator }) =>
        coordinator === null ? [threadId] : [threadId, coordinator.threadId],
      ),
    );
    const covers = await deps
      .looksOf(state.open.filter((thread) => named.has(thread.id)))
      .catch((error: unknown) => {
        // What waits is worth more than how it looks.
        bb.log.warn(`queue: covers failed: ${String(error)}`);
        return [];
      });
    return {
      entries: entries.sort(compareEntries),
      later,
      covers,
      held,
      coordinators: {
        total: state.coordinators.length,
        working: state.coordinators.filter(state.isFamilyRunning).length,
      },
      pulls:
        counts.length === 0
          ? null
          : {
              open: sum("prOpen"),
              draft: sum("prDraft"),
              failing: sum("prFailing"),
              passing: sumKnown(counts.map(({ prPassing }) => prPassing)),
            },
      issues: counts.length === 0 ? null : sum("issuesOpen"),
      mergedLastHour: null,
      mergedLastDay: sumKnown(counts.map(({ prMergedLastDay }) => prMergedLastDay)),
      generatedAt: state.now,
    };
  };

  bb.background.service("held-answers", {
    async start(signal) {
      heldAnswers.resume();
      await new Promise<void>((resolve) => {
        if (signal.aborted) return resolve();
        signal.addEventListener("abort", () => resolve(), { once: true });
      });
    },
  });

  let lastStuck = "";
  bb.background.schedule("queue-stuck", "*/5 * * * *", async () => {
    if (deps.signal.aborted) return;
    const state = await readState();
    const items = await stuckItems(state, await readTimes(state));
    const stuck = items
      .map((item) => item.entry.id)
      .sort()
      .join(",");
    if (stuck === lastStuck) return;
    lastStuck = stuck;
    deps.invalidate();
  });

  const ago = (since: number, now: number) => {
    const minutes = Math.max(0, Math.round((now - since) / 60_000));
    if (minutes < 60) return `${minutes}m`;
    return minutes < 2_880 ? `${Math.round(minutes / 60)}h` : `${Math.round(minutes / 1_440)}d`;
  };

  const describeEntry = (entry: QueueEntry, now: number): string[] => [
    `${entry.kind} · ${entry.title}${entry.projectName ? ` · ${entry.projectName}` : ""} · ${ago(entry.since, now)}${
      entry.waiting > 0 ? ` · ${entry.waiting} waiting` : ""
    }`,
    `  ${entry.text}`,
    ...(entry.kind === "approval" && entry.detail
      ? entry.detail.split("\n").flatMap((line) => (line ? [`  | ${line}`] : []))
      : []),
    ...entry.options.map(
      (option) =>
        `  - ${option.value}${option.label === option.value ? "" : `: ${option.label}`}${
          option.value === entry.recommended ? " (suggested)" : ""
        }`,
    ),
    ...(entry.questions ?? []).map((question) => `  ? ${question.id}: ${question.prompt}`),
    `  ${entry.id}`,
  ];

  const failWith = (outcome: Outcome): never => {
    throw new PluginCliError(outcome.reason ?? "That didn't work.", { code: "queue_refused" });
  };

  const commands = {
    queue: cliCommand({
      summary: "List everything that waits for you, in the order of the app's inbox.",
      options: {
        json: { type: "boolean", description: "Print the whole queue as JSON." },
      },
      async run({ options }) {
        const queue = await listQueue();
        if (options.json) return { exitCode: 0, stdout: `${JSON.stringify(queue, null, 2)}\n` };
        const lines = [
          ...queue.entries.flatMap((entry) => describeEntry(entry, queue.generatedAt)),
          ...queue.later.flatMap((entry) => [
            `later, until ${new Date(entry.until).toISOString()}`,
            ...describeEntry(entry, queue.generatedAt).map((line) => `  ${line}`),
          ]),
          ...queue.held.map(
            (held) =>
              `held · “${held.label}” goes out in ${Math.max(0, Math.ceil((held.sendsAt - Date.now()) / 1000))}s\n  ${held.answerId}`,
          ),
        ];
        return {
          exitCode: 0,
          stdout: `${lines.length === 0 ? "Nothing waits for you." : lines.join("\n")}\n`,
        };
      },
    }),
    answer: cliCommand({
      summary: "Answer an entry of the queue. It can be taken back with undo until it goes out.",
      positionals: [
        { name: "entryId", description: "The entry's id, as `queue` prints it.", required: true },
      ],
      options: {
        action: {
          type: "enum",
          values: answerQueueInputSchema.shape.action.options,
          default: "answer",
          description: "What to do about it.",
        },
        value: {
          type: "string",
          repeatable: true,
          description: "The value of an option; repeat it to pick several.",
        },
        text: { type: "string", description: "An answer in your own words, or what to ask." },
        picture: {
          type: "string",
          repeatable: true,
          description:
            "A picture that goes along with the answer to a card: its path on the machine of bb's server.",
        },
        answers: {
          type: "string",
          description:
            'For several questions: JSON such as {"q0":{"selected":["a"]},"q1":{"selected":[],"freeText":"b"}}.',
        },
        until: {
          type: "string",
          description: "For later: when it comes back, such as 2026-10-22T09:00:00+02:00.",
        },
        hold: {
          type: "integer",
          min: 0,
          max: 10,
          default: 5,
          description: "Seconds until it goes out.",
        },
      },
      async run({ positionals, options }) {
        let answers: unknown;
        try {
          answers = options.answers === undefined ? undefined : JSON.parse(options.answers);
        } catch {
          throw new PluginCliError("--answers takes JSON.", {
            code: "invalid_answers",
            exitCode: 2,
          });
        }
        const until = options.until === undefined ? undefined : Date.parse(options.until);
        if (Number.isNaN(until)) {
          throw new PluginCliError("--until takes a date and time.", {
            code: "invalid_until",
            exitCode: 2,
          });
        }
        const parsed = answerQueueInputSchema.safeParse({
          entryId: positionals.entryId,
          action: options.action,
          holdSeconds: options.hold,
          ...(options.value?.length ? { values: options.value } : {}),
          ...(options.text === undefined ? {} : { text: options.text }),
          ...(options.picture?.length
            ? { pictures: options.picture.map((path) => ({ path })) }
            : {}),
          ...(answers === undefined ? {} : { answers }),
          ...(until === undefined ? {} : { until }),
        });
        if (!parsed.success) {
          throw new PluginCliError(z.prettifyError(parsed.error), {
            code: "invalid_answer",
            exitCode: 2,
          });
        }
        const outcome = await answerQueue(parsed.data);
        if (!outcome.ok) return failWith(outcome);
        const words =
          options.hold === 0
            ? "Sent."
            : `Goes out in ${options.hold}s. Take it back with: bb decisions undo ${"answerId" in outcome ? outcome.answerId : ""}`;
        return { exitCode: 0, stdout: `${words}\n` };
      },
    }),
    undo: cliCommand({
      summary: "Take back an answer that is still held.",
      positionals: [
        { name: "answerId", description: "The id that `answer` printed.", required: true },
      ],
      async run({ positionals }) {
        const outcome = heldAnswers.undo(positionals.answerId);
        return outcome.ok ? { exitCode: 0, stdout: "Taken back.\n" } : failWith(outcome);
      },
    }),
  };

  return {
    commands,
    handlers: {
      listQueue,
      answerQueue,
      async undoAnswer({ answerId }: { answerId: string }) {
        return heldAnswers.undo(answerId);
      },
    },
  };
}
