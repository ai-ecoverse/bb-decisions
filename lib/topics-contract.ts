// What the user's threads are about, for an app's search screen: topics that rise this
// week, and suggestions while somebody types. Both are found on the bb server's own
// machine, in the plugin's worker, never in the bb server.
import { z } from "zod";

export const TOPIC_TAG = "topics";
/** Days in a topic's line. */
export const TOPIC_DAYS = 14;
/** The most threads that are read, the ones with the latest news. */
export const TOPIC_THREADS = 1_500;

export const topicSchema = z.object({
  /** The same for as long as most of its threads stay together. */
  id: z.string(),
  name: z.string(),
  /** Words that many of its threads have in their titles, to search for. */
  phrase: z.string(),
  /** Its threads, open and settled, the most typical first. */
  threadIds: z.array(z.string()),
  /** The projects of its threads, the one with the most first. */
  projectIds: z.array(z.string()),
  /** How many of its threads worked in the last 7 days. */
  threadsThisWeek: z.number(),
  /** How many of its threads worked on each of the last 14 days, the last 24 hours last. */
  days: z.array(z.number()).length(TOPIC_DAYS),
});
export type Topic = z.output<typeof topicSchema>;

export const suggestionSchema = z.object({
  /** What to put in the search field. */
  text: z.string(),
  /** How many threads have it in their title or task, or in what the user wrote to them. */
  threads: z.number(),
  /** Set if the suggestion is a topic, whose threads can be listed without a search. */
  topic: topicSchema.nullable(),
});
export type Suggestion = z.output<typeof suggestionSchema>;

export const listTopicsInputSchema = z
  .object({ limit: z.number().int().min(1).max(30).default(8) })
  .strict();
export const suggestSearchInputSchema = z
  .object({ query: z.string().max(200), limit: z.number().int().min(1).max(20).default(6) })
  .strict();

export const topicsContractEntries = {
  listTopics: {
    experimental_description:
      "The topics that rise this week, the strongest first: what groups of threads are about, with their threads.",
    input: listTopicsInputSchema,
    output: z.object({
      topics: z.array(topicSchema),
      /** When they were found; null before the first time. */
      foundAt: z.number().nullable(),
    }),
    tags: () => [TOPIC_TAG],
  },
  suggestSearch: {
    experimental_description:
      "Suggestions for a search of the user's threads, for the letters typed so far: topics, and phrases that several threads share.",
    input: suggestSearchInputSchema,
    output: z.object({ suggestions: z.array(suggestionSchema) }),
    tags: () => [TOPIC_TAG],
  },
  listWords: {
    experimental_description:
      "The words that several of the user's threads use, in lower case and the most common first, so that a keyboard doesn't correct them.",
    input: z.object({}).strict(),
    output: z.object({
      words: z.array(z.string()),
      /** When they were found; null before the first time. */
      foundAt: z.number().nullable(),
    }),
    tags: () => [TOPIC_TAG],
  },
} as const;

// ── What the host entry works out ───────────────────────────────────────────
const threadTextSchema = z.object({
  id: z.string(),
  project: z.string(),
  title: z.string(),
  /** Its first message. */
  brief: z.string(),
  /** What the user wrote to it after that. */
  typed: z.array(z.object({ at: z.number(), text: z.string() })),
  /** The hours it was given work in, counted from 1970. */
  hours: z.array(z.number()),
  createdAt: z.number(),
  isCoordinator: z.boolean(),
});
export type ThreadText = z.output<typeof threadTextSchema>;

const foundTopicSchema = z.object({
  threadIds: z.array(z.string()),
  phrase: z.string(),
  name: z.string(),
  /** How surely its share of all work is larger than before, in standard errors. */
  rise: z.number(),
  threadsThisWeek: z.number(),
  days: z.array(z.number()).length(TOPIC_DAYS),
});
export type FoundTopic = z.output<typeof foundTopicSchema>;

export const phraseSchema = z.object({
  text: z.string(),
  score: z.number(),
  /** The threads that have it, as places in the list of threads. */
  threads: z.array(z.number()),
});
export type Phrase = z.output<typeof phraseSchema>;

export const topicsHostContractEntries = {
  findTopics: {
    input: z.object({ now: z.number(), threads: z.array(threadTextSchema) }).strict(),
    output: z.object({
      topics: z.array(foundTopicSchema),
      phrases: z.array(phraseSchema),
      words: z.array(z.string()),
    }),
  },
} as const;
export type Findings = z.output<typeof topicsHostContractEntries.findTopics.output>;
