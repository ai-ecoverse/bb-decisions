// Names for topics from a small model, for those who turn that on. Each name is kept with
// the threads it was given for, so a topic is only asked about once.
import { z } from "zod";

export type TopicNamer = "off" | "claude-haiku";

/** Topics in one request; the others wait for the next time. */
export const TOPICS_AT_ONCE = 20;
const TITLES = 12;
const LONGEST_TITLE = 100;
const LONGEST_NAME = 40;

export interface Unnamed {
  threadIds: readonly string[];
  /** The titles of its threads, the most typical first. */
  titles: readonly string[];
  projects: readonly string[];
}

/** The list that goes into instructions/topic-names.md. */
export function describeTopics(topics: readonly Unnamed[]): string {
  const line = (text: string) => text.replace(/\s+/gu, " ").trim().slice(0, LONGEST_TITLE);
  return topics
    .map(({ threadIds, titles, projects }, index) =>
      [
        `Topic ${index} (${threadIds.length} threads in ${projects.slice(0, 5).map(line).join(", ")})`,
        ...titles.slice(0, TITLES).map((title) => `- ${line(title)}`),
      ].join("\n"),
    )
    .join("\n\n");
}

const answerSchema = z.object({
  id: z.number().int(),
  name: z.string(),
  mixed: z.boolean().default(false),
});

/** The names in the model's answer, by the topics' numbers. What can't be read is left out. */
export function readTopicNames(answer: string): Map<number, { name: string; isMixed: boolean }> {
  const names = new Map<number, { name: string; isMixed: boolean }>();
  let list: unknown = null;
  try {
    list = JSON.parse(/\[[\s\S]*\]/u.exec(answer)?.[0] ?? "null");
  } catch {
    return names;
  }
  for (const entry of Array.isArray(list) ? list : []) {
    const { data } = answerSchema.safeParse(entry);
    const name = data?.name.replace(/\s+/gu, " ").trim() ?? "";
    if (data === undefined || name === "" || name.length > LONGEST_NAME) continue;
    names.set(data.id, { name, isMixed: data.mixed });
  }
  return names;
}
