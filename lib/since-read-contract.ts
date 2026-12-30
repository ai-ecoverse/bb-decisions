// How much threads did since the user last read them, for apps to draw on their tiles.
import { z } from "zod";

/** Into how many stretches the time since the last read is cut, each as long. */
export const SINCE_READ_BARS = 60;

const count = z.number().int().min(0);

const linesSchema = z.object({
  /** Commits that are on no other branch of the remote. */
  commits: count,
  added: count,
  removed: count,
});

export const sinceReadSchema = z.object({
  threadId: z.string(),
  /** When the user last read the thread, or when it began if they never did. */
  since: z.number(),
  /** Commands, edits, searches and all other tools the agent called. */
  calls: count,
  /** How many of them were in each stretch from `since` until `now`. */
  bars: z.array(count).length(SINCE_READ_BARS),
  /** What is in its folder. Null if that is no Git repository or couldn't be read. */
  work: linesSchema.nullable(),
});
export type SinceRead = z.output<typeof sinceReadSchema>;
export type SinceReadWork = z.output<typeof linesSchema>;

export const sinceReadContractEntries = {
  listSinceRead: {
    experimental_description:
      "How much each thread did since the user last read it: the tools it called, spread over the time since, and its commits and lines, with those not committed yet.",
    input: z.object({ threadIds: z.array(z.string().trim().min(1)).min(1).max(60) }).strict(),
    output: z.object({ now: z.number(), threads: z.array(sinceReadSchema) }),
  },
} as const;

export const sinceReadHostContractEntries = {
  workSince: {
    experimental_retryable: true,
    input: z.object({ cwd: z.string().trim().min(1), since: z.number() }).strict(),
    output: linesSchema.nullable(),
  },
} as const;
