// RPC methods behind the homepage Decisions section and the sidebar's
// coordinator rows. Spread into `gtdSidebarRpcContract`.
import { z } from "zod";
import { cardItemSchema, coordinatorMetricsSchema } from "./decisions.ts";
import { rolledUpProjectSchema } from "./coordinator-projects.ts";

export const DECISION_TAGS = {
  decisions: "decisions",
  coordinators: "coordinators",
  setCoordinator: {
    experimental_description:
      "Make a root thread a coordinator (on), take it off (off), or leave it to the classifier (auto).",
    input: z
      .object({ threadId: z.string().trim().min(1), value: z.enum(["on", "off", "auto"]) })
      .strict(),
    output: z.object({
      ok: z.boolean(),
      isCoordinator: z.boolean(),
      reason: z.string().optional(),
    }),
  },
} as const;

const threadId = z.string().trim().min(1);

const questionSchema = z.object({
  id: z.string(),
  prompt: z.string(),
  multiSelect: z.boolean(),
  allowFreeText: z.boolean(),
  options: z.array(
    z.object({ value: z.string(), label: z.string(), description: z.string().optional() }),
  ),
});

const base = {
  threadId: z.string(),
  projectId: z.string(),
  projectName: z.string().nullable(),
  title: z.string(),
  at: z.number(),
};

export const decisionsSchema = z.object({
  failed: z.array(
    z.object({
      ...base,
      detail: z.string().nullable(),
      archived: z.boolean(),
      parentTitle: z.string().nullable(),
    }),
  ),
  questions: z.array(
    z.object({
      ...base,
      interactionId: z.string(),
      /** `answer` resolves a provider question; `respond` answers a plugin form. */
      via: z.enum(["resolve", "respond"]),
      questions: z.array(questionSchema),
    }),
  ),
  approvals: z.array(z.object({ ...base, detail: z.string().nullable() })),
  cards: z.array(
    z.object({
      ...base,
      summary: z.string(),
      postedAt: z.number(),
      items: z.array(cardItemSchema),
    }),
  ),
  stalled: z.array(z.object({ ...base, excerpt: z.string() })),
  unread: z.array(z.object({ ...base, excerpt: z.string() })),
  fyi: z.array(z.object({ threadId: z.string(), title: z.string() })),
  /**
   * Threads parked on the Snoozed shelf: context, not work waiting on the
   * user. One entry per snoozed family, newest snooze first, `at` the snooze's
   * start so the shared sort applies.
   */
  snoozed: z.array(z.object({ ...base, snoozedUntil: z.number() })),
  idleMinutes: z.number(),
  generatedAt: z.number(),
});
export type Decisions = z.output<typeof decisionsSchema>;

export const coordinatorRowSchema = z.object({
  threadId: z.string(),
  projectId: z.string(),
  headline: z.string().nullable(),
  headlineAt: z.number().nullable(),
  /** Open threads in scope, excluding coordinators. */
  openThreads: z.number(),
  /** Unanswered questions, including the Personal coordinator's active threads. */
  openQuestions: z.number(),
  /** Unique PRs linked to threads archived in Personal's scope in the last 14 days. */
  archivedPulls: z
    .object({ open: z.number(), draft: z.number(), merged: z.number(), closed: z.number() })
    .optional(),
  metrics: coordinatorMetricsSchema.nullable(),
  /** With a project list: what each project adds to `metrics`, and which are missing from it. */
  projects: z.array(rolledUpProjectSchema).optional(),
  /** Personal covers projects without their own coordinator. Other non-GitHub rows use direct workers. */
  threadStats: z
    .object({
      scope: z.enum(["personal", "workers"]),
      resolved: z.number(),
      mttr: z.array(z.number().nullable()),
    })
    .optional(),
});
export type CoordinatorRow = z.output<typeof coordinatorRowSchema>;

const ok = z.object({ ok: z.boolean(), reason: z.string().optional() });

export const decisionsContractEntries = {
  listDecisions: {
    experimental_description:
      "Threads that need the user: failures, open questions, decision cards, and unread turns, with the snoozed threads alongside as context.",
    input: z.object({ projectId: z.string().nullable() }).strict(),
    output: decisionsSchema,
    tags: () => [DECISION_TAGS.decisions, "lifecycle"],
  },
  answerInteraction: {
    experimental_description: "Answer a pending question card from the homepage.",
    input: z
      .object({
        threadId,
        interactionId: z.string().trim().min(1),
        via: z.enum(["resolve", "respond"]),
        answers: z.record(
          z.string(),
          z.object({
            selected: z.array(z.string()).max(8),
            freeText: z.string().trim().min(1).max(4096).optional(),
          }),
        ),
      })
      .strict(),
    output: ok,
  },
  actOnCard: {
    experimental_description: "Answer, run, check off, or hand back one item of a decision card.",
    input: z
      .object({
        threadId,
        itemId: z.string().trim().min(1),
        action: z.enum(["answer", "run", "handBack", "done", "reopen"]),
        answer: z.string().trim().min(1).max(2000).optional(),
      })
      .strict(),
    output: ok,
  },
  clearCard: {
    experimental_description: "Remove a thread's decision card.",
    input: z.object({ threadId }).strict(),
    output: ok,
  },
  dismissFailure: {
    input: z.object({ threadId }).strict(),
    output: ok,
  },
  retryThread: {
    input: z.object({ threadId }).strict(),
    output: ok,
  },
  continueThread: {
    input: z.object({ threadId }).strict(),
    output: ok,
  },
  markThreadsRead: {
    input: z.object({ threadIds: z.array(threadId).min(1).max(200) }).strict(),
    output: ok,
  },
  listCoordinators: {
    experimental_description:
      "Long-lived coordinator threads with their status headline and project metrics.",
    input: z.object({}).strict(),
    output: z.object({ coordinators: z.array(coordinatorRowSchema) }),
    tags: () => [DECISION_TAGS.coordinators],
  },
  setCoordinator: {
    experimental_description:
      "Make a root thread a coordinator (on), take it off (off), or leave it to the classifier (auto).",
    input: z
      .object({ threadId: z.string().trim().min(1), value: z.enum(["on", "off", "auto"]) })
      .strict(),
    output: z.object({
      ok: z.boolean(),
      isCoordinator: z.boolean(),
      reason: z.string().optional(),
    }),
  },
} as const;
