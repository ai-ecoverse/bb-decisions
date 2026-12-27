// What the apps draw the backlog from: when each issue, pull request and thread opened
// and when it was finished. Compact, since phones read it through a tunnel.
import { z } from "zod";

export const WORK_TAG = "work";
/** At least this many days are complete. */
export const WORK_DAYS = 7;

/**
 * Pairs, one after the other, those opened first coming first: minutes from the opening
 * before (for the first from `start`), then minutes until it was finished, or -1 while
 * it's open.
 */
const spansSchema = z.array(z.number().int());

export const workGroupSchema = z.object({
  issues: spansSchema,
  /** Open or merged. */
  pulls: spansSchema,
  /** Pull requests closed without a merge. */
  dropped: spansSchema,
  threads: spansSchema,
});
export type WorkGroup = z.output<typeof workGroupSchema>;

export const workSchema = z.object({
  /** Milliseconds since 1970; everything is counted from here. */
  start: z.number(),
  /** What was finished before is left out. */
  since: z.number(),
  /** Each issue, pull request and thread is in one group only, so the groups add up. */
  groups: z.array(workGroupSchema),
  /** Which groups a coordinator looks after. Two can share a repository. */
  coordinators: z.array(z.object({ threadId: z.string(), groups: z.array(z.number().int()) })),
});
export type Work = z.output<typeof workSchema>;

export const listWorkInputSchema = z
  .object({ known: z.string().trim().min(1).max(64).optional() })
  .strict();

export const workContractEntries = {
  listWork: {
    experimental_description:
      "When every issue, pull request and thread of the last week opened and was finished, and which coordinator looks after it. Those still open are all there, however old. Pass the last answer's key as known, and work is null if nothing changed.",
    input: listWorkInputSchema,
    output: z.object({
      /** Null until GitHub was read once. */
      key: z.string().nullable(),
      work: workSchema.nullable(),
      /** When the oldest reading of a repository in it was made. */
      readAt: z.number().nullable(),
    }),
    tags: () => [WORK_TAG],
  },
} as const;
