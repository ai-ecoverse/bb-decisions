// What the server does with the topics that the host entry found: it keeps a topic's id
// and name from one time to the next, completes what somebody types, and forgets a
// deleted thread. Pure.
import { z } from "zod";
import {
  topicsHostContractEntries,
  type Phrase,
  type Suggestion,
  type Topic,
} from "./topics-contract.ts";

const foundSchema = topicsHostContractEntries.findTopics.output.shape;
export const findingsSchema = z.object({
  foundAt: z.number(),
  /** The threads that were read; phrases name them by their place in this list. */
  threadIds: z.array(z.string()),
  topics: z.array(
    foundSchema.topics.element.extend({ id: z.string(), projectIds: z.array(z.string()) }),
  ),
  phrases: foundSchema.phrases,
  /** None in what was found before there were words. */
  words: foundSchema.words.default([]),
});
export type StoredFindings = z.output<typeof findingsSchema>;
export type StoredTopic = StoredFindings["topics"][number];

// ── From one time to the next ───────────────────────────────────────────────
/**
 * The first of these groups that is still the same as a topic: more than half of all
 * threads in either are in both. Topics share no threads, so no two get the same one.
 */
export function sameGroup<Group extends { threadIds: readonly string[] }>(
  threadIds: readonly string[],
  groups: readonly Group[],
): Group | undefined {
  const own = new Set(threadIds);
  return groups.find((group) => {
    const both = group.threadIds.filter((id) => own.has(id)).length;
    return both * 2 > own.size + group.threadIds.length - both;
  });
}

/** What was found, without this thread. */
export function withoutThread(findings: StoredFindings, threadId: string): StoredFindings {
  const place = findings.threadIds.indexOf(threadId);
  if (place === -1) return findings;
  return {
    ...findings,
    // Its place stays, since phrases count on the others'.
    threadIds: findings.threadIds.map((id, at) => (at === place ? "" : id)),
    topics: findings.topics.flatMap((topic) => {
      const threadIds = topic.threadIds.filter((id) => id !== threadId);
      if (threadIds.length < 2) return [];
      // On which days it worked isn't known here, so no count is above what is left.
      const atMost = (count: number) => Math.min(count, threadIds.length);
      const threadsThisWeek = atMost(topic.threadsThisWeek);
      return [{ ...topic, threadIds, threadsThisWeek, days: topic.days.map(atMost) }];
    }),
    phrases: findings.phrases
      .map((phrase) => ({ ...phrase, threads: phrase.threads.filter((at) => at !== place) }))
      .filter((phrase) => phrase.threads.length > 1),
  };
}

// ── While somebody types ────────────────────────────────────────────────────
const MOST_TOPICS = 2;
/** Of two phrases with more of their threads in common, the second adds nothing. */
const MOST_OVERLAP = 0.7;

/** How well a text goes on from what was typed: 1 from its start, less from a later word. */
function fit(text: string, typed: string): number {
  const lower = text.toLowerCase();
  if (lower.startsWith(typed)) return 1;
  return lower.includes(` ${typed}`) || lower.includes(`-${typed}`) ? 0.5 : 0;
}

/** Topics first, then the phrases that say the most, each about other threads. */
export function suggest(
  { topics, phrases }: { topics: readonly Topic[]; phrases: readonly Phrase[] },
  query: string,
  limit: number,
): Suggestion[] {
  const typed = query.normalize("NFC").toLowerCase().replace(/\s+/gu, " ").trimStart();
  if (typed === "") return [];
  const found = topics
    .map((topic) => ({ topic, fit: Math.max(fit(topic.name, typed), fit(topic.phrase, typed)) }))
    .filter((one) => one.fit > 0)
    .sort((a, b) => b.fit - a.fit || b.topic.threadIds.length - a.topic.threadIds.length)
    .slice(0, Math.min(limit, MOST_TOPICS))
    .map(({ topic }): Suggestion => ({
      text: topic.name,
      threads: topic.threadIds.length,
      topic,
    }));
  const taken = new Set(found.map(({ text }) => text.toLowerCase()));
  const chosen: Array<ReadonlySet<number>> = [];
  const isNew = ({ threads }: Phrase) =>
    chosen.every((other) => {
      const both = threads.filter((at) => other.has(at)).length;
      return both <= MOST_OVERLAP * Math.min(threads.length, other.size);
    });
  const fitting = phrases
    .map((phrase) => ({ phrase, score: phrase.score * fit(phrase.text, typed) }))
    .filter(({ score }) => score > 0)
    .sort((a, b) => b.score - a.score);
  for (const { phrase } of fitting) {
    if (found.length >= limit) break;
    if (taken.has(phrase.text.toLowerCase()) || !isNew(phrase)) continue;
    chosen.push(new Set(phrase.threads));
    found.push({ text: phrase.text, threads: phrase.threads.length, topic: null });
  }
  return found;
}
