// What topics are called: with what many of their titles have in common and few others
// have. Two topics with the same words in their titles become one, and one whose name
// would say nothing is left out. Pure.
import { isVague, phraseKey, phrasesOf } from "./topic-words.ts";

/** What a phrase of one to four words is worth as a name. */
const WORTH = [0, 0.8, 1.15, 1.2, 1];
/** In fewer of its titles than this, a name says too little about a topic. */
const LEAST_SHARE = 1 / 3;
/** An ordinary word by itself needs more than this to say anything. */
const LEAST_WORD_SHARE = 1 / 2;
/** How many of the threads with a phrase have to be in two topics for these to be one. */
const LEAST_TOGETHER = 2 / 3;

type Group = readonly number[];
interface Use {
  key: string;
  forms: ReadonlyMap<string, number>;
  /** The threads of the group that have it in their titles. */
  threads: ReadonlySet<number>;
  score: number;
}
export interface Name {
  /** Words that many of the titles have, to search for. */
  phrase: string;
  name: string;
}

const wordsIn = (key: string) => key.split(" ").length;
/** Whether it's one ordinary word, not the name of something, such as "left-pad" or "SSO". */
const isLoose = ({ key, forms }: Use) =>
  /^\p{L}+$/u.test(key) && [...forms.keys()].some((form) => !/\p{L}\p{Lu}/u.test(form));
const shareOf = (threads: ReadonlySet<number>, group: Group) => threads.size / group.length;

/** The form that is used most, and without the capital that only starts a sentence. */
export function commonForm(forms: ReadonlyMap<string, number>): string {
  const [most] = [...forms].reduce((best, next) => (next[1] > best[1] ? next : best));
  const small = most.charAt(0).toLowerCase() + most.slice(1);
  return forms.has(small) ? small : most;
}

export class Titles {
  /** The phrases of each title in the form they have there, by their basic form. */
  private readonly phrases: ReadonlyArray<ReadonlyMap<string, string>>;
  private readonly counts = new Map<string, number>();
  /** Words that titles start with, each way they are written there. */
  private readonly starts = new Map<string, number>();

  constructor(threads: ReadonlyArray<{ title: string; project: string }>) {
    this.phrases = threads.map(({ title, project }) => {
      const phrases = new Map(phrasesOf(title).map((phrase) => [phraseKey(phrase), phrase]));
      // A project's name says nothing about a topic in it.
      phrases.delete(phraseKey(project));
      return phrases;
    });
    for (const key of this.phrases.flatMap((phrases) => [...phrases.keys()])) {
      this.counts.set(key, (this.counts.get(key) ?? 0) + 1);
    }
    for (const { title } of threads) {
      const [word] = /^\p{L}+/u.exec(title) ?? [];
      if (word !== undefined) this.starts.set(word, (this.starts.get(word) ?? 0) + 1);
    }
  }

  /** With a capital, unless titles only ever start without one, as with "npm". */
  private asName(phrase: string): string {
    const [word] = /^\p{Ll}+(?=[ -]|$)/u.exec(phrase) ?? [];
    if (word === undefined) return phrase;
    const capital = word.charAt(0).toUpperCase() + word.slice(1);
    if (
      (this.starts.get(word) ?? 0) > 1 &&
      ![capital, `${capital}s`].some((other) => this.starts.has(other))
    )
      return phrase;
    return capital + phrase.slice(word.length);
  }

  /** The phrases that several titles of a group share, the most telling first. */
  private shared(group: Group): Use[] {
    const found = new Map<string, { forms: Map<string, number>; threads: Set<number> }>();
    for (const index of group) {
      for (const [key, form] of this.phrases[index]!) {
        const entry = found.get(key) ?? { forms: new Map(), threads: new Set() };
        entry.forms.set(form, (entry.forms.get(form) ?? 0) + 1);
        entry.threads.add(index);
        found.set(key, entry);
      }
    }
    const others = Math.max(1, this.phrases.length - group.length);
    return [...found]
      .filter(([key, { threads }]) => threads.size > 1 && !isVague(key))
      .map(([key, { forms, threads }]) => {
        const inside = shareOf(threads, group);
        const outside = (this.counts.get(key)! - threads.size) / others;
        const score = inside * Math.log((inside + 0.01) / (outside + 0.002)) * WORTH[wordsIn(key)]!;
        return { key, forms, threads, score };
      })
      .sort((one, other) => other.score - one.score);
  }

  /** The best phrase, and a longer one around it if most of its titles have that. */
  private static first(uses: readonly Use[], group: Group): Use | undefined {
    const [best] = uses;
    if (best === undefined || !isLoose(best)) return best;
    const longer = uses.find(
      ({ key, threads }) =>
        ` ${key} `.includes(` ${best.key} `) &&
        wordsIn(key) > 1 &&
        wordsIn(key) < 4 &&
        threads.size * 2 >= best.threads.size &&
        shareOf(threads, group) >= LEAST_SHARE,
    );
    return longer ?? best;
  }

  /** Null if nobody could tell from it what the threads are about. */
  name(group: Group): Name | null {
    const uses = this.shared(group);
    const first = Titles.first(uses, group);
    if (first === undefined) return null;
    // A second phrase joins if it stands for threads that the first one leaves out.
    const second = uses.find(
      ({ key, threads }) =>
        !key.includes(first.key) &&
        !first.key.includes(key) &&
        [...threads].filter((index) => !first.threads.has(index)).length >=
          Math.max(2, group.length * 0.15),
    );
    const share = shareOf(new Set([...first.threads, ...(second?.threads ?? [])]), group);
    if (share < LEAST_SHARE) return null;
    if (second === undefined && isLoose(first) && share <= LEAST_WORD_SHARE) return null;
    const phrase = commonForm(first.forms);
    const name = this.asName(phrase);
    return { phrase, name: second ? `${name}, ${commonForm(second.forms)}` : name };
  }

  /** The groups, with those as one that the same phrase tells from all others. */
  join(groups: readonly Group[]): number[][] {
    const joined = groups.map((group) => [...group]);
    const heads = groups.map((group) => this.shared(group)[0]);
    for (const [at, head] of heads.entries()) {
      if (head === undefined || joined[at]!.length === 0) continue;
      for (const [other, group] of groups.entries()) {
        if (other === at || joined[other]!.length === 0) continue;
        const both = group.filter((index) => this.phrases[index]!.has(head.key)).length;
        const together = (head.threads.size + both) / this.counts.get(head.key)!;
        if (both < 2 || both < group.length * LEAST_SHARE || together < LEAST_TOGETHER) continue;
        joined[at]!.push(...joined[other]!);
        joined[other] = [];
      }
    }
    return joined.filter((group) => group.length > 0);
  }
}
