// The backend's RPC contract, shared by server.ts and the sidebar bundle. bb's
// cached reads validate inputs and derive tags from it in the browser, so it
// lives apart from the backend's handlers and storage.
import { defineRpcContract } from "@get-bb/plugin-sdk";
import { z } from "zod";
import { decisionsContractEntries } from "./decisions-contract.ts";

/**
 * Tags on the backend's cached reads. A write invalidates its tag in every
 * window: the backend calls `bb.rpc.experimental_invalidate` wherever the
 * data changes, so RPC, CLI and background writes refresh the same reads.
 */
export const GTD_TAGS = {
  lifecycle: "lifecycle",
  collapsed: "collapsed",
  automation: "automation",
} as const;

const threadIdSchema = z.object({ threadId: z.string().trim().min(1) });
const lifecycleRowsSchema = z.array(
  z.object({
    threadId: z.string(),
    snoozedUntil: z.number(),
    snoozedAt: z.number(),
  }),
);
const lifecycleWriteSchema = z.object({
  ok: z.boolean(),
  /** Why a write was refused; set only with `ok: false`. */
  reason: z.string().optional(),
  rows: lifecycleRowsSchema,
});

export const gtdSidebarRpcContract = defineRpcContract({
  ...decisionsContractEntries,
  listEnvironmentBranches: {
    experimental_description:
      "GitButler branch labels for plain (non-worktree) checkouts, when the setting is on.",
    input: z.object({ environmentIds: z.array(z.string().trim().min(1)).max(100) }),
    output: z.object({
      environments: z.array(
        z.object({
          environmentId: z.string(),
          label: z.string(),
          branchNames: z.array(z.string().trim().min(1)).max(16).default([]),
        }),
      ),
    }),
  },
  listProviders: {
    input: z.object({}),
    output: z.object({
      providers: z.array(
        z.object({
          id: z.string(),
          displayName: z.string(),
          logoUrl: z.string().nullable(),
        }),
      ),
    }),
  },
  listLifecycle: {
    experimental_description: "Every snoozed thread with its wake time.",
    input: z.object({}),
    output: z.object({
      rows: lifecycleRowsSchema,
      // What the one-click snooze would do, sent alongside the rows so a card
      // can label its own button without a round trip per hover. The button
      // still asks the server to decide when clicked — this is the same
      // `planQuickSnooze` run on the same inputs, so the label and the act
      // agree, and a stale copy costs a wrong word rather than a wrong wake.
      backoff: z.array(
        z.object({
          threadId: z.string(),
          ladderStep: z.number(),
          snoozedAt: z.number(),
        }),
      ),
      /** Project ids the weekend shift applies to. */
      weekdayOnlyProjectIds: z.array(z.string()),
    }),
    tags: () => [GTD_TAGS.lifecycle],
  },
  /** Family folds, kept in the `expandedThreads` preference: families start folded. */
  listCollapsedThreads: {
    experimental_description: "List which of the given thread families are folded.",
    input: z.object({ familyIds: z.array(z.string().trim().min(1)).default([]) }),
    output: z.object({ threadIds: z.array(z.string()) }),
    tags: () => [GTD_TAGS.collapsed],
  },
  setThreadCollapsed: {
    experimental_description: "Fold or unfold one thread family.",
    input: z.object({ threadId: z.string().trim().min(1), collapsed: z.boolean() }),
    output: z.object({ expandedThreadIds: z.array(z.string()) }),
  },
  /** Threads the user shelved on Automation, kept in plugin KV. */
  listAutomationThreads: {
    experimental_description: "List the threads shelved on Automation.",
    input: z.object({}),
    output: z.object({ threadIds: z.array(z.string()) }),
    tags: () => [GTD_TAGS.automation],
  },
  snooze: {
    experimental_description: "Park a thread and its family until an absolute wake time.",
    input: z.object({
      threadId: z.string().trim().min(1),
      // Absolute wake time, so a snooze means the same thing on every device.
      snoozedUntil: z.number().int().positive(),
      // Optional. The hourly GitHub watch uses it so the first poll does not
      // have to call `gh pr view` for a thread the card already identified.
      pullRequestUrl: z.string().url().optional(),
    }),
    output: lifecycleWriteSchema,
  },
  unsnooze: {
    experimental_description: "Wake a snoozed thread and its family now.",
    input: threadIdSchema,
    output: lifecycleWriteSchema,
  },
  // The one-click snooze. Unlike `snooze` it carries no wake time: the whole
  // point is that the server picks one, from this thread's ladder position and
  // its project's working rhythm. The preset menu keeps using `snooze`, which
  // stays literal.
  quickSnooze: {
    input: z.object({
      threadId: z.string().trim().min(1),
      projectId: z.string().trim().min(1),
      pullRequestUrl: z.string().url().optional(),
    }),
    output: z.object({
      snoozedUntil: z.number(),
      ladderStep: z.number(),
      ladderDays: z.number(),
      shiftedOffWeekend: z.boolean(),
      rows: lifecycleRowsSchema,
    }),
  },
  listThreadPullRequests: {
    input: z
      .object({
        threads: z
          .array(
            z
              .object({
                threadId: z.string().trim().min(1),
                environmentId: z.string().trim().min(1).nullable(),
                branchName: z.string().nullable(),
                branchNames: z.array(z.string().trim().min(1)).max(8).optional(),
                title: z.string(),
              })
              .strict(),
          )
          .max(100),
      })
      .strict(),
    output: z.object({
      pullRequests: z.array(
        z.object({
          threadId: z.string(),
          number: z.number().int().positive(),
          title: z.string(),
          url: z.string(),
          state: z.string(),
          attention: z.string(),
          source: z.enum(["rest", "cache", "title"]),
        }),
      ),
    }),
  },
  logPrDebug: {
    input: z
      .object({
        threadId: z.string().trim().min(1),
        environmentId: z.string().nullable(),
        isLoading: z.boolean(),
        hasPullRequest: z.boolean(),
        number: z.number().int().positive().nullable(),
        state: z.string().nullable(),
        attention: z.string().nullable(),
      })
      .strict(),
    output: z.object({ ok: z.boolean() }),
  },
  // Persist a browser tab on the thread so the host's panel reconcile does
  // not wipe the localStorage reveal the card writes on click.
  openThreadBrowserTab: {
    input: z
      .object({
        threadId: z.string().trim().min(1),
        tab: z
          .object({
            environmentId: z.string().min(1).nullable(),
            id: z.string().min(1),
            kind: z.literal("browser"),
            title: z.string().min(1).nullable(),
            url: z.string().min(1),
          })
          .strict(),
      })
      .strict(),
    output: z
      .object({
        tab: z
          .object({
            environmentId: z.string().min(1).nullable(),
            id: z.string().min(1),
            kind: z.literal("browser"),
            title: z.string().min(1).nullable(),
            url: z.string().min(1),
          })
          .strict(),
      })
      .strict(),
  },
  githubWebhookTunnelStatus: {
    input: z.object({}).strict(),
    output: z
      .object({
        enabled: z.boolean(),
        state: z.enum(["off", "checking", "missing-cloudflared", "starting", "live", "error"]),
        url: z.string().nullable(),
        origin: z.string().nullable(),
        error: z.string().nullable(),
      })
      .strict(),
  },
});
