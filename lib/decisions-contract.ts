// RPC methods behind the homepage Decisions section and the sidebar's
// coordinator rows. Spread into `gtdSidebarRpcContract`.
import { z } from "zod";
import {
  COVER_TAG,
  coverSchema,
  coversContractEntries,
  languagesSchema,
} from "./covers-contract.ts";
import { mediaKindSchema } from "./card-media.ts";
import { deviceSchema } from "./devices.ts";
import { cardItemSchema, contextImageSchema, coordinatorMetricsSchema } from "./decisions.ts";
import { rolledUpProjectSchema } from "./coordinator-projects.ts";
import { textLinkSchema } from "./links.ts";
import { topicsContractEntries } from "./topics-contract.ts";
import { sinceReadContractEntries } from "./since-read-contract.ts";
import { upNextContractEntries } from "./up-next-contract.ts";
import { workContractEntries } from "./work-contract.ts";

export const DECISION_TAGS = {
  decisions: "decisions",
  coordinators: "coordinators",
  queue: "queue",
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
      summaryLinks: z.array(textLinkSchema).optional(),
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
  /**
   * Every bb project it looks after: those on its list or its own, and those that
   * share a repository with one of them. None for the Personal coordinator, which
   * covers what nobody else does.
   */
  projectIds: z.array(z.string()),
  title: z.string(),
  /** Whether it or a thread below it runs, as the queue counts `coordinators.working`. */
  isWorking: z.boolean(),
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
  /** Its pictures and its colour, as `listCovers` has them. */
  cover: coverSchema.optional(),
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

export const queueKindSchema = z.enum([
  "stuck",
  "failed",
  "question",
  "secret",
  "approval",
  "plan",
  "ready",
  "loose",
]);
export type QueueKind = z.output<typeof queueKindSchema>;

export const queueEntrySchema = z.object({
  id: z.string(),
  kind: queueKindSchema,
  threadId: z.string(),
  projectId: z.string(),
  projectName: z.string().nullable(),
  title: z.string(),
  coordinator: z.object({ threadId: z.string(), title: z.string() }).nullable(),
  since: z.number(),
  /** Plain words, never with the Markdown of a link. */
  text: z.string(),
  /**
   * What of `text` is a link: `at` and `length` count UTF-16 units in it, and `url` is
   * always https or http. In order, never overlapping, four at most. Only cards have any.
   */
  links: z.array(textLinkSchema),
  /**
   * `text` with its links as a Markdown quote, to put above the user's words in a message
   * about the entry.
   * A server that has it also sends the `text` of `done` and `handBack` on a loose end.
   */
  quote: z.string(),
  short: z.string().max(32).nullable(),
  detail: z.string().nullable(),
  /** The same for `detail`. */
  detailLinks: z.array(textLinkSchema),
  /** What a question is about, to show above its options. Without a `kind` it's an image. */
  contextImages: z.array(contextImageSchema.extend({ kind: mediaKindSchema.optional() })),
  options: z.array(
    z.object({
      value: z.string(),
      label: z.string(),
      description: z.string().nullable(),
      image: z.string().nullable(),
      /** What `image` is; missing means an image. */
      kind: mediaKindSchema.optional(),
      /** Only a recording has these three. */
      name: z.string().optional(),
      seconds: z.number().nullable().optional(),
      size: z.null().optional(),
    }),
  ),
  recommended: z.string().nullable(),
  multiSelect: z.boolean(),
  allowsText: z.boolean(),
  waiting: z.number(),
  /**
   * Where it can be done; empty means anywhere. Only a loose end has any. The list is the
   * same for every device, so who shows or counts it leaves out what is for others.
   * What is for the watch or the car is for the iPhone too; see `isForDevice`.
   */
  devices: z.array(deviceSchema),
  questions: z.array(questionSchema).nullable(),
  source: z.discriminatedUnion("type", [
    z.object({
      type: z.literal("interaction"),
      interactionId: z.string(),
      via: z.enum(["resolve", "respond"]),
    }),
    z.object({ type: z.literal("card"), itemId: z.string() }),
    z.object({ type: z.literal("thread") }),
  ]),
});
export type QueueEntry = z.output<typeof queueEntrySchema>;

export const queueSchema = z.object({
  entries: z.array(queueEntrySchema),
  /** Card items the user put off, next to come back first. */
  later: z.array(queueEntrySchema.extend({ until: z.number() })),
  /** How the threads look that these name, their coordinators too. */
  covers: z.array(
    z.object({
      threadId: z.string(),
      /** The thread's colour as an OKLCH hue, 0 to 359. */
      hue: z.number(),
      /** The hash of its thumbnail; null while it has no picture of its own. */
      picture: z.string().nullable(),
      createdAt: z.number(),
      /** What it's written in, the largest share first. The app draws a thread by that. */
      languages: languagesSchema,
    }),
  ),
  held: z.array(
    z.object({
      answerId: z.string(),
      entryId: z.string(),
      threadId: z.string(),
      label: z.string(),
      sendsAt: z.number(),
    }),
  ),
  coordinators: z.object({ total: z.number(), working: z.number() }),
  pulls: z
    .object({
      open: z.number(),
      draft: z.number(),
      failing: z.number(),
      /** How many are in both `draft` and `failing`; null until GitHub was read for it. */
      draftFailing: z.number().nullable(),
      /** Open ones whose checks passed; null until GitHub was read for it. */
      passing: z.number().nullable(),
    })
    .nullable(),
  issues: z.number().nullable(),
  mergedLastHour: z.number().nullable(),
  /** Merged in the 24 hours before GitHub was last read. */
  mergedLastDay: z.number().nullable(),
  generatedAt: z.number(),
});
export type Queue = z.output<typeof queueSchema>;

export const workItemSchema = z.object({
  kind: z.enum(["pull", "issue"]),
  /** owner/name as GitHub spells it. */
  repo: z.string(),
  number: z.number(),
  title: z.string(),
  state: z.enum(["open", "draft", "merged", "closed"]),
  /** Whether an open pull request waits in GitHub's merge queue. */
  inMergeQueue: z.boolean(),
  /** Why an issue is closed. Null for an open one, and for pull requests. */
  reason: z.enum(["completed", "not_planned"]).nullable(),
  checks: z.enum(["passing", "failing", "pending"]).nullable(),
  url: z.string(),
  /** Null for one known only from a thread's branch while GitHub doesn't answer. */
  updatedAt: z.number().nullable(),
  /** The thread that works on it, an open one before a settled one. */
  threadId: z.string().nullable(),
});
export type WorkItem = z.output<typeof workItemSchema>;

export const workSearchSchema = z.object({
  results: z.array(workItemSchema),
  /** Whether there are more than these. */
  capped: z.boolean(),
  /** Why GitHub gave no answer. `results` then has what was known before. */
  failure: z.string().nullable(),
});
export type WorkSearch = z.output<typeof workSearchSchema>;

export const searchWorkInputSchema = z
  .object({
    query: z.string().trim().min(2).max(200),
    limit: z.number().int().min(1).max(30).default(10),
  })
  .strict();
export type SearchWorkInput = z.output<typeof searchWorkInputSchema>;

export const listIssuesInputSchema = z
  .object({
    projectId: z.string().trim().min(1),
    limit: z.number().int().min(1).max(30).default(20),
  })
  .strict();
export type ListIssuesInput = z.output<typeof listIssuesInputSchema>;

export const projectIssuesSchema = z.object({
  /** The repository they're in. Null for a project without one on GitHub. */
  repo: z.string().nullable(),
  /** Whether that's the one the project's own was forked from. */
  isUpstream: z.boolean(),
  results: z.array(workItemSchema),
  /** Why GitHub gave no answer. */
  failure: z.string().nullable(),
});
export type ProjectIssues = z.output<typeof projectIssuesSchema>;

const answersSchema = z.record(
  z.string(),
  z.object({
    selected: z.array(z.string()).max(8),
    freeText: z.string().trim().min(1).max(4096).optional(),
  }),
);

/** Pictures that go along with an answer, as bb's project attachments or files of its host. */
export const answerPicturesSchema = z
  .array(
    z
      .object({
        path: z.string().trim().min(1).max(4096),
        sourceProjectId: z.string().trim().min(1).optional(),
      })
      .strict(),
  )
  .min(1)
  .max(8);
export type AnswerPictures = z.output<typeof answerPicturesSchema>;
export const PICTURES_ONLY_WITH_ANSWER = "Pictures only go with an answer to a card.";

export const answerQueueInputSchema = z
  .object({
    entryId: z.string().trim().min(1),
    action: z.enum([
      "answer",
      "run",
      "done",
      "handBack",
      "retry",
      "continue",
      "ask",
      "allow",
      "allowAlways",
      "deny",
      "decline",
      "later",
      "now",
    ]),
    values: z.array(z.string().min(1)).max(8).optional(),
    /** The user's own words. With `done` or `handBack` on a loose end, its thread gets them with the item as a quote. */
    text: z.string().trim().min(1).max(4096).optional(),
    answers: answersSchema.optional(),
    /** For an item of a card, such as a design the user drew on. */
    pictures: answerPicturesSchema.optional(),
    /** For `later`: when a card item comes back, in milliseconds since 1970. */
    until: z.number().int().positive().optional(),
    holdSeconds: z.number().min(0).max(10).default(5),
  })
  .strict();
export type AnswerQueueInput = z.output<typeof answerQueueInputSchema>;

const ok = z.object({ ok: z.boolean(), reason: z.string().optional() });

export const decisionsContractEntries = {
  ...coversContractEntries,
  ...topicsContractEntries,
  ...workContractEntries,
  ...upNextContractEntries,
  ...sinceReadContractEntries,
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
        answers: answersSchema,
      })
      .strict(),
    output: ok,
  },
  listQueue: {
    experimental_description:
      "Everything that waits for the user, in one order: what stands still, questions, approvals, plans, steps ready to start, and things only the user can do.",
    input: z.object({}).strict(),
    output: queueSchema,
    tags: () => [DECISION_TAGS.queue, COVER_TAG],
  },
  answerQueue: {
    experimental_description:
      "Answer one queue entry. The answer is held on the server for holdSeconds and can be taken back until then.",
    input: answerQueueInputSchema,
    output: ok.extend({ answerId: z.string().optional(), sendsAt: z.number().optional() }),
  },
  undoAnswer: {
    experimental_description: "Take back a queue answer that is still held.",
    input: z.object({ answerId: z.string().trim().min(1) }).strict(),
    output: ok,
  },
  searchWork: {
    experimental_description:
      "Find pull requests and issues by title or number in the GitHub repositories of the user's projects.",
    input: searchWorkInputSchema,
    output: workSearchSchema,
  },
  listIssues: {
    experimental_description:
      "The open issues of a project's GitHub repository, those with the latest news first. A fork without issues of its own has those of the repository it was forked from.",
    input: listIssuesInputSchema,
    output: projectIssuesSchema,
  },
  actOnCard: {
    experimental_description:
      "Answer, run, dismiss, check off, or hand back one item of a decision card, or put it off until a time.",
    input: z
      .object({
        threadId,
        itemId: z.string().trim().min(1),
        action: z.enum(["answer", "run", "notNow", "handBack", "done", "reopen", "later", "now"]),
        answer: z.string().trim().min(1).max(2000).optional(),
        pictures: answerPicturesSchema.optional(),
        until: z.number().int().positive().optional(),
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
  coordinatorSetup: {
    experimental_description:
      "What a new coordinator of a project starts with: its title and the brief for its first message, and which threads look after the project now.",
    input: z.object({ projectId: z.string().trim().min(1) }).strict(),
    output: z.object({
      title: z.string(),
      brief: z.string(),
      coordinators: z.array(z.string()),
    }),
    tags: () => [DECISION_TAGS.coordinators],
  },
  startCoordinator: {
    experimental_description:
      "Make a root thread its project's coordinator: marks and names it, and sets up the hourly check. Safe to repeat. `hasCheck` is false when only the check failed.",
    input: z.object({ threadId: z.string().trim().min(1) }).strict(),
    output: z.object({
      ok: z.boolean(),
      title: z.string().optional(),
      hasCheck: z.boolean(),
      reason: z.string().optional(),
    }),
  },
} as const;
