// Which topics the user's threads are about, which of them rise, what they are called,
// and which phrases complete what somebody types. Pure: the same threads and the same
// time give the same answer.
import { groupDocuments, type Breathe } from "./topic-groups.ts";
import {
  phraseKey,
  phrasesOf,
  plainText,
  topicWords,
  withoutRepeats,
  withoutTemplates,
} from "./topic-words.ts";
import {
  TOPIC_DAYS,
  type Findings,
  type FoundTopic,
  type Phrase,
  type ThreadText,
} from "./topics-contract.ts";

const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;
const WEEK = 7;
/** A topic's last week is compared with the four weeks before it. */
const DAYS_BACK = 35;

/** How alike two groups of threads have to be to become one. */
const CUT = 0.33;
const LEAST_THREADS = 4;
/** With fewer threads than this, words say too little about which belong together. */
const LEAST_DOCUMENTS = 30;

type Told = ThreadText & { days: ReadonlySet<number> };

// ── Rising ──────────────────────────────────────────────────────────────────
/** On which days before now a thread was given work: 0 is the last 24 hours. */
function daysOf(hours: readonly number[], now: number): Set<number> {
  const days = hours.map((hour) => Math.max(0, Math.floor((now - hour * HOUR_MS) / DAY_MS)));
  return new Set(days.filter((day) => day < DAYS_BACK));
}

interface Work {
  week: number;
  before: number;
}
/** Days of work of all these threads: one that worked on three days counts three. */
function workOf(threads: readonly Told[]): Work {
  const days = threads.flatMap((thread) => [...thread.days]);
  const week = days.filter((day) => day < WEEK).length;
  return { week, before: days.length - week };
}

/**
 * How surely a topic has a larger share of all work this week than before, in standard
 * errors. The constants keep a handful of threads from looking like a trend.
 */
function riseOf(topic: Work, all: Work): number {
  const [week, before] = [topic.week + 0.5, topic.before + 0.5];
  const odds = (part: number, whole: number) => Math.log(part / (whole + 40 - part));
  return (odds(week, all.week) - odds(before, all.before)) / Math.sqrt(1 / week + 1 / before);
}

// ── Names ───────────────────────────────────────────────────────────────────
/** What a phrase of one to four words is worth as a name. */
const WORTH = [0, 0.8, 1.15, 1.2, 1];
const wordsIn = (key: string) => key.split(" ").length;

/** The form that is used most, and without the capital that only starts a sentence. */
function commonForm(forms: ReadonlyMap<string, number>): string {
  const [most] = [...forms].reduce((best, next) => (next[1] > best[1] ? next : best));
  const small = most.charAt(0).toLowerCase() + most.slice(1);
  return forms.has(small) ? small : most;
}

/** With a capital, unless it's a name such as "left-pad" or "iOS". */
const asName = (phrase: string) =>
  /^\p{Ll}+(?: |$)/u.test(phrase) ? phrase.charAt(0).toUpperCase() + phrase.slice(1) : phrase;

type TitlePhrases = ReadonlyArray<ReadonlyMap<string, string>>;

/** Names a topic with what many of its titles have in common and few others have. */
function nameTopic(group: readonly number[], titles: TitlePhrases, counts: Map<string, number>) {
  const found = new Map<string, { forms: Map<string, number>; threads: Set<number> }>();
  for (const index of group) {
    for (const [key, form] of titles[index]!) {
      const entry = found.get(key) ?? { forms: new Map(), threads: new Set() };
      entry.forms.set(form, (entry.forms.get(form) ?? 0) + 1);
      entry.threads.add(index);
      found.set(key, entry);
    }
  }
  const others = Math.max(1, titles.length - group.length);
  const ranked = [...found]
    .filter(([, { threads }]) => threads.size > 1)
    .map(([key, { forms, threads }]) => {
      const inside = threads.size / group.length;
      const outside = (counts.get(key)! - threads.size) / others;
      const score = inside * Math.log((inside + 0.01) / (outside + 0.002)) * WORTH[wordsIn(key)]!;
      return { key, forms, threads, score };
    })
    .sort((one, other) => other.score - one.score);
  const first = ranked[0];
  if (first === undefined) return null;
  // A second phrase joins if it stands for threads that the first one leaves out.
  const second = ranked.find(
    ({ key, threads }) =>
      !key.includes(first.key) &&
      !first.key.includes(key) &&
      [...threads].filter((index) => !first.threads.has(index)).length >=
        Math.max(2, group.length * 0.15),
  );
  const phrase = commonForm(first.forms);
  return {
    phrase,
    name: second ? `${asName(phrase)}, ${commonForm(second.forms)}` : asName(phrase),
  };
}

// ── Topics ──────────────────────────────────────────────────────────────────
/** The words of a thread that can tell its topic; its title counts the most. */
function wordWeights({ project, title, brief }: Told): Map<string, number> {
  const weights = new Map<string, number>();
  // Else the threads of a project would be one topic.
  const own = new Set(topicWords(project));
  for (const [text, weight] of [
    [title.slice(0, 300), 3],
    [brief.slice(0, 2_500), 1],
  ] as const) {
    const counts = new Map<string, number>();
    for (const word of topicWords(text)) {
      if (!own.has(word)) counts.set(word, (counts.get(word) ?? 0) + 1);
    }
    for (const [word, count] of counts) {
      weights.set(word, (weights.get(word) ?? 0) + weight * (1 + Math.log(count)));
    }
  }
  return weights;
}

async function topicsOf(threads: readonly Told[], breathe: Breathe): Promise<FoundTopic[]> {
  if (threads.length < LEAST_DOCUMENTS) return [];
  const groups = await groupDocuments(threads.map(wordWeights), { cut: CUT, breathe });
  const titles = threads.map(({ title, project }) => {
    const phrases = new Map(phrasesOf(title).map((phrase) => [phraseKey(phrase), phrase]));
    // A project's name says nothing about a topic in it.
    phrases.delete(phraseKey(project));
    return phrases;
  });
  const counts = new Map<string, number>();
  for (const key of titles.flatMap((phrases) => [...phrases.keys()])) {
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  const all = workOf(threads);
  return groups
    .filter((group) => group.length >= LEAST_THREADS)
    .flatMap((group): FoundTopic[] => {
      const named = nameTopic(group, titles, counts);
      // Titles without a word in common are no topic that anybody would look for.
      if (named === null) return [];
      const own = group.map((index) => threads[index]!);
      const on = (day: number) => own.filter(({ days }) => days.has(day)).length;
      return [
        {
          threadIds: own.map(({ id }) => id),
          ...named,
          rise: riseOf(workOf(own), all),
          threadsThisWeek: own.filter(({ days }) => [...days].some((day) => day < WEEK)).length,
          days: Array.from({ length: TOPIC_DAYS }, (_, at) => on(TOPIC_DAYS - 1 - at)),
        },
      ];
    })
    .sort((one, other) => other.rise - one.rise);
}

// ── Phrases ─────────────────────────────────────────────────────────────────
/** What a phrase counts for each thread that has it, by the best place it has there. */
const FROM = { title: 3, typed: 2, brief: 1 } as const;
/** A phrase that more of the threads have finds too much to be of use, if there are many. */
const MOST_SHARE = 0.12;
const MOST_OF_FEW = 10;
/** Agents write most briefs, so one that is only in those needs more threads. */
const LEAST_BRIEFS = 5;
const MOST_PHRASES = 5_000;

interface Use {
  key: string;
  forms: Map<string, number>;
  /** The threads that have it, with what it counts there. */
  threads: Map<number, number>;
  lastAt: number;
}
const titlesOf = ({ threads }: Use) =>
  [...threads.values()].filter((from) => from === FROM.title).length;

function usesOf(threads: readonly Told[]): Use[] {
  const uses = new Map<string, Use>();
  const take = (text: string, thread: number, at: number, from: number) => {
    for (const phrase of new Set(phrasesOf(text))) {
      const key = phraseKey(phrase);
      const use = uses.get(key) ?? { key, forms: new Map(), threads: new Map(), lastAt: 0 };
      use.forms.set(phrase, (use.forms.get(phrase) ?? 0) + from);
      use.threads.set(thread, Math.max(use.threads.get(thread) ?? 0, from));
      use.lastAt = Math.max(use.lastAt, at);
      uses.set(key, use);
    }
  };
  for (const [index, { title, brief, typed, createdAt }] of threads.entries()) {
    take(title, index, createdAt, FROM.title);
    take(brief.slice(0, 900), index, createdAt, FROM.brief);
    for (const { at, text } of typed) take(plainText(text), index, at, FROM.typed);
  }
  return [...uses.values()];
}

/** One word is only worth suggesting if titles use it, and in one form: not "clustering" too. */
function withoutPoorWords(uses: readonly Use[]): Use[] {
  const rootOf = (word: string) =>
    word.replace(/(?<=\p{L}{4})(?:ing|ed|er|es|ly)$/u, "").replace(/(?<=\p{L}{3})e$/u, "");
  const best = new Map<string, Use>();
  for (const use of uses) {
    const titles = titlesOf(use);
    if (wordsIn(use.key) > 1 || titles < 2 || titles / use.threads.size < 0.15) continue;
    const known = best.get(rootOf(use.key));
    if (known === undefined || use.threads.size > known.threads.size) {
      best.set(rootOf(use.key), use);
    }
  }
  return uses.filter((use) => wordsIn(use.key) > 1 || best.get(rootOf(use.key)) === use);
}

/** For each piece of a phrase, how many threads have the most common phrase around it. */
function insideOthers(uses: readonly Use[]): Map<string, number> {
  const inside = new Map<string, number>();
  for (const { key, threads } of uses) {
    const words = key.split(" ");
    for (let length = 1; length < words.length; length++) {
      for (let from = 0; from + length <= words.length; from++) {
        const piece = words.slice(from, from + length).join(" ");
        inside.set(piece, Math.max(inside.get(piece) ?? 0, threads.size));
      }
    }
  }
  return inside;
}

/** The phrases that several threads share, the most useful first. */
function sharedPhrases(threads: readonly Told[], now: number): Phrase[] {
  const most = Math.max(MOST_OF_FEW, threads.length * MOST_SHARE);
  const isShared = ({ threads: having }: Use) =>
    having.size > 1 &&
    having.size <= most &&
    (having.size >= LEAST_BRIEFS || [...having.values()].some((from) => from > FROM.brief));
  const shared = withoutPoorWords(usesOf(threads).filter(isShared));
  const inside = insideOthers(shared);
  // One that is used a lot, by itself instead of in a longer phrase, and lately.
  const scoreOf = ({ key, threads: having, lastAt }: Use): number => {
    const used = Math.log2(1 + [...having.values()].reduce((sum, from) => sum + from, 0));
    const alone = Math.max(0.05, 1 - (0.8 * (inside.get(key) ?? 0)) / having.size);
    return used * alone * (0.15 + Math.exp((lastAt - now) / (14 * DAY_MS)));
  };
  return shared
    .map((use) => ({
      text: commonForm(use.forms),
      score: Math.round(scoreOf(use) * 1_000) / 1_000,
      threads: [...use.threads.keys()],
    }))
    .sort((one, other) => other.score - one.score)
    .slice(0, MOST_PHRASES);
}

/** Finds the topics of these threads, the ones that rise the most first, and their phrases. */
export async function findTopics(
  { now, threads }: { now: number; threads: readonly ThreadText[] },
  breathe: Breathe,
): Promise<Findings> {
  const briefs = withoutTemplates(threads.map(({ brief }) => brief));
  const typed = withoutRepeats(threads.map((thread) => thread.typed));
  await breathe();
  const told = threads.map((thread, index): Told => ({
    ...thread,
    title: plainText(thread.title),
    brief: briefs[index]!,
    typed: typed[index]!,
    days: daysOf(thread.hours, now),
  }));
  // A coordinator's thread is about everything its project does.
  const topics = await topicsOf(
    told.filter(({ isCoordinator }) => !isCoordinator),
    breathe,
  );
  return { topics, phrases: sharedPhrases(told, now) };
}
