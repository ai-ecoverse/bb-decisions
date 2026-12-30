// What goes on and what comes, small enough for a widget to read every half hour.
import { z } from "zod";
import { COVER_TAG } from "./covers-contract.ts";

/** The most of each; what is beyond is only counted. */
export const UP_NEXT_LIMITS = { running: 8, automations: 12, snoozes: 12 } as const;
/** Longer titles are cut, since some are a whole message. */
export const UP_NEXT_TITLE = 80;

const time = z.iso.datetime();

export const upNextSchema = z.object({
  /** The one that has worked the longest first. */
  running: z.array(
    z.object({
      threadId: z.string(),
      title: z.string(),
      since: time,
      /**
       * When it's as likely to be over as not: it goes on for about as long again. Null for
       * one that has only begun. It moves on with time, so an app that shows this later
       * works it out anew from `since`.
       */
      expectedEnd: time.nullable(),
      /** The same as its cover's. Null if the colours couldn't be read. */
      hue: z.number().int().min(0).max(359).nullable(),
    }),
  ),
  /** Those that start an agent, the next one first. Null if they couldn't be read. */
  automations: z
    .array(
      z.object({
        id: z.string(),
        name: z.string(),
        at: time,
        /** Null if it begins a thread of its own. */
        threadId: z.string().nullable(),
        /**
         * What its project is called, for one whose thread says nothing. Null if bb doesn't
         * say; always there since it was added, so an app can tell an older plugin.
         */
        projectName: z.string().nullable().optional(),
      }),
    )
    .nullable(),
  /** One for each family, the next one first. Most wake sooner, once there is news. */
  snoozes: z.array(z.object({ threadId: z.string(), title: z.string(), until: time })),
  /** How many more there are of each. */
  omitted: z.object({
    running: z.number().int(),
    automations: z.number().int().nullable(),
    snoozes: z.number().int(),
  }),
  /** All threads at work. */
  active: z.number().int(),
  /** Pieces of work with news: a thread with those below it, without pinned and snoozed ones. */
  unread: z.number().int(),
  generatedAt: time,
});
export type UpNext = z.output<typeof upNextSchema>;

export const upNextContractEntries = {
  listUpNext: {
    experimental_description:
      "What goes on and what comes: the threads at work with their expected end, the automations that start an agent next, the snoozes that end next, and how many threads work or have news. Pass a coordinator's thread id for what belongs to it.",
    input: z.object({ coordinatorId: z.string().trim().min(1).optional() }).strict(),
    output: upNextSchema,
    tags: () => ["queue", "lifecycle", COVER_TAG],
  },
} as const;
