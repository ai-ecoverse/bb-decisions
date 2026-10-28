// The backend's RPC contract, shared by server.ts and the sidebar bundle. bb's
// cached reads validate inputs and derive tags from it in the browser, so it
// lives apart from the backend's handlers and storage.
import { defineRpcContract } from "@get-bb/plugin-sdk";
import { z } from "zod";
import type { MachineVisibilityChange } from "./machine-visibility.ts";

/**
 * Tags on the backend's cached reads. A write invalidates its tag in every
 * window: through the contract's `invalidates` for RPC writes, and through
 * `bb.rpc.experimental_invalidate` for changes the backend notices itself.
 */
export const GTD_TAGS = {
  lifecycle: "lifecycle",
  collapsed: "collapsed",
  machines: "machines",
  naming: "naming",
} as const;

const machineId = z.string().min(1);
export const machineVisibilityChangeSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("all") }),
  z.object({
    kind: z.literal("set"),
    machineId,
    visible: z.boolean(),
    machineIds: z.array(machineId).min(1),
  }),
  z.object({ kind: z.literal("only"), machineId, machineIds: z.array(machineId).min(1) }),
]) satisfies z.ZodType<MachineVisibilityChange>;
const threadIdSchema = z.object({ threadId: z.string().trim().min(1) });
const lifecycleRowsSchema = z.array(
  z.object({
    threadId: z.string(),
    snoozedUntil: z.number().nullable(),
    snoozedAt: z.number().nullable(),
  }),
);
const lifecycleWriteSchema = z.object({ ok: z.boolean(), rows: lifecycleRowsSchema });

export const gtdSidebarRpcContract = defineRpcContract({
  // Saving the hidden machines rather than the shown ones lets a machine bb
  // adds later show.
  listMachineVisibility: {
    experimental_description: "Machines hidden from the thread list, as host IDs.",
    input: z.object({}),
    output: z.object({ hiddenMachineIds: z.array(z.string()) }),
    tags: () => [GTD_TAGS.machines],
  },
  changeMachineVisibility: {
    experimental_description:
      "Show or hide one machine's threads, show only one machine, or show every machine.",
    input: machineVisibilityChangeSchema,
    output: z.object({ hiddenMachineIds: z.array(z.string()) }),
    invalidates: () => [GTD_TAGS.machines],
  },
  listNamingThreads: {
    experimental_description: "Threads whose title the plugin is currently generating.",
    input: z.object({}),
    output: z.array(z.string()),
    tags: () => [GTD_TAGS.naming],
  },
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
  // The settled shelf's own rows. bb's sidebar view is built from queries
  // pinned to `archived: false`, so a settled — and therefore archived —
  // thread never reaches the frontend through the host. It comes through here
  // instead, and only for the last day: see `SETTLED_WINDOW_MS`. Fields are
  // deliberately loose (`status`, `originKind` as plain strings) so a new bb
  // value degrades in the mapper rather than failing output validation and
  // blanking the shelf.
  listSettledThreads: {
    input: z.object({}),
    output: z.object({
      threads: z.array(
        z.object({
          id: z.string(),
          settledAt: z.number(),
          projectId: z.string(),
          title: z.string().nullable(),
          titleFallback: z.string().nullable(),
          parentThreadId: z.string().nullable(),
          sectionId: z.string().nullable(),
          originKind: z.string().nullable(),
          originPluginId: z.string().nullable(),
          providerId: z.string(),
          status: z.string(),
          hasPendingInteraction: z.boolean(),
          isPinned: z.boolean(),
          activity: z.object({
            workflows: z.number(),
            backgroundAgents: z.number(),
            backgroundCommands: z.number(),
            planMode: z.number(),
            goals: z.number(),
          }),
          createdAt: z.number(),
          updatedAt: z.number(),
          lastReadAt: z.number().nullable(),
          latestAttentionAt: z.number(),
        }),
      ),
    }),
  },
  listPinnedOrder: {
    input: z.object({}),
    output: z.object({
      pins: z.array(
        z.object({
          threadId: z.string(),
          pinSortKey: z.string().nullable(),
        }),
      ),
    }),
  },
  settle: {
    input: threadIdSchema,
    output: z.object({ ok: z.boolean() }),
    invalidates: () => [GTD_TAGS.lifecycle],
  },
  unsettle: {
    input: threadIdSchema,
    output: z.object({ ok: z.boolean() }),
    invalidates: () => [GTD_TAGS.lifecycle],
  },
  /** The built-in thread-list plugin's persisted family folds, shared by both sidebars. */
  listCollapsedThreads: {
    experimental_description:
      "Initialize unseen families as collapsed, then list folds shared with bb's own sidebar.",
    input: z.object({ familyIds: z.array(z.string().trim().min(1)).default([]) }),
    output: z.object({ threadIds: z.array(z.string()) }),
    tags: () => [GTD_TAGS.collapsed],
  },
  setThreadCollapsed: {
    experimental_description: "Fold or unfold one thread family.",
    input: z.object({ threadId: z.string().trim().min(1), collapsed: z.boolean() }),
    output: z.object({ threadIds: z.array(z.string()) }),
    invalidates: () => [GTD_TAGS.collapsed],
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
    invalidates: () => [GTD_TAGS.lifecycle],
  },
  unsnooze: {
    experimental_description: "Wake a snoozed thread and its family now.",
    input: threadIdSchema,
    output: lifecycleWriteSchema,
    invalidates: () => [GTD_TAGS.lifecycle],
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
    invalidates: () => [GTD_TAGS.lifecycle],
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
  reorderProject: {
    input: z.object({
      projectId: z.string().trim().min(1),
      previousProjectId: z.string().nullable(),
      nextProjectId: z.string().nullable(),
    }),
    output: z.discriminatedUnion("ok", [
      z.object({ ok: z.literal(true), projectIds: z.array(z.string()) }),
      z.object({ ok: z.literal(false) }),
    ]),
  },
  /**
   * bb's own re-parent, made by dropping one row onto another (nest) or onto
   * a project header (`parentThreadId: null`, back to the top level). The
   * sidebar hears the move through bb's thread feed, so nothing is
   * invalidated here. `reason` names the check a refused drop failed.
   */
  nestThread: {
    experimental_description: "Re-parent a thread under another thread, or back to the top level.",
    input: z.object({
      threadId: z.string().trim().min(1),
      parentThreadId: z.string().trim().min(1).nullable(),
    }),
    output: z.object({ ok: z.boolean(), reason: z.string().optional() }),
  },
});
