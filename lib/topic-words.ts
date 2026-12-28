// The words and phrases of threads, without what says nothing about a subject: code,
// links, paths, ids, version numbers, and the sentences that many briefs share. The
// lists of common words are English.

/** Words that say nothing by themselves. No phrase starts or ends with one. */
const FILLER = new Set(
  `a able about actually add adds after again against ahead all already also always an and
   answer any anything are aren't as ask asked asks at be because been before being between
   both but by came can can't check checks could couldn't did didn't do does doesn't don't done
   down drop during each else even ever every everything find first fix fixes follow-up for
   found from get getting give given gives go goes going got had has hasn't have haven't he
   he's her here his how how's i i'd i'll i'm i've if in instead into is isn't issue issues it
   it's item items its itself just keep keeps know known last let let's lets like look looks
   lot make makes many may maybe me means might more most much must my myself need never new
   next no nor not nothing now of off ok on once one ones only open or other our out over own
   part per please pr prs put puts quite ready really run runs said same say says see seem
   seems set sets she she's should shouldn't show shows so some somehow someone something start
   step steps still stop such sure take taken takes taking tell tells test tests than thanks
   that that's the their them themselves then there there's these they they're this those
   thread threads through to too two under until up update us use used uses using very via want
   wanted wants was wasn't way we we'd we'll we're we've well were weren't what what's when
   where whether which while who why will with without won't would wouldn't yes yet you you're
   your yourself`.split(/\s+/u),
);
/** Words of any work on code. They make good phrases ("release notes") but no topic. */
const WORK = new Set(
  `added agent agents back background bb branch change changed changes checked ci close closed
   closes code com commit commits context coordinator current draft end ends few file files fixed
   github goal left line lines long main merge merged name names note notes npm number opened parts
   pull push read release released releases repo report reports repos request requests result
   results review reviewed reviews right rule rules running scope shown started state task tested
   testing thing things time times updated updates version work working works worktree write
   written`.split(/\s+/u),
);
/**
 * Words that say what is done or how something is, but not what it is about: no
 * names. In the form that `singular` gives them.
 */
const VAGUE = new Set(
  `accept address adjust adopt allow audit automatic avoid bad better block build bump change clean
   compare configure create cut deep default define detect different empty enable exact explain
   explore extend extra fail failed failure fast full group handle hang high implement improve
   investigate kind large late limit list load local lose lost low missing mode move old open order
   output pin prepare prevent private process processe promise public quiet recover reduce refresh refuse
   remaining remove rename repeat replace restore retry rewrite same save second separate short
   single skip slow small stale support switch third total tool try unblock verify wait whole
   wrong`.split(/\s+/u),
);

const CODE = /```[\s\S]*?(?:```|$)/gu;
const NOISE = [
  CODE,
  /\S{80,}/gu,
  /https?:\/\/\S+/gu,
  /@?(?:thread|project|file):\S+/gu,
  /\b(?:thr|proj|env|auto|host|src)_\w+/gu,
  /(?:~|\/)[\w.@-]+(?:\/[\w.@*-]+)+\/?/gu,
  /[\w.-]*#\d+/gu,
  /\b(?=[a-f]*\d)[0-9a-f]{7,40}\b/gu,
  /\bv?\d+(?:\.\d+){2,}[\w.+-]*/gu,
];
/** What is taken out leaves a gap, so that the words around it don't become a phrase. */
const GAP = " ; ";

export function plainText(text: string): string {
  let plain = text.normalize("NFC");
  for (const noise of NOISE) plain = plain.replace(noise, GAP);
  return plain
    .replace(/[*_`>|]+/gu, " ")
    .replace(/’/gu, "'")
    .replace(/\s+/gu, " ")
    .trim();
}

// ── Templates ───────────────────────────────────────────────────────────────
/** What is in more briefs or messages than this, nobody wrote by hand. */
const MOST_USES = 2;
const RUN = 6;

const runsOf = (words: readonly string[]): string[] =>
  words.slice(RUN - 1).map((_, index) => words.slice(index, index + RUN).join(" "));

/**
 * The briefs as plain text, without what comes from a template, such as the rules that
 * agents are started with: sentences of several briefs, also when a few words differ.
 */
export function withoutTemplates(briefs: readonly string[]): string[] {
  const all = briefs.map((brief) =>
    brief
      .replace(CODE, "\n")
      .split(/\n+|(?<=[.!?:;])\s+/u)
      .map((sentence) => {
        const text = plainText(sentence);
        return { text, words: text.toLowerCase().match(/\p{L}+/gu) ?? [] };
      })
      .filter(({ words }) => words.length > 0),
  );
  const counts = new Map<string, number>();
  for (const sentences of all) {
    const own = new Set(sentences.flatMap(({ words }) => runsOf(words).concat(words.join(" "))));
    for (const key of own) counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  const isShared = (key: string) => counts.get(key)! > MOST_USES;
  const isTemplate = (words: readonly string[]) => {
    const whole = words.join(" ");
    if (whole.length > 12 && isShared(whole)) return true;
    const runs = runsOf(words);
    return runs.filter(isShared).length > runs.length / 3;
  };
  return all.map((sentences) =>
    sentences
      .filter(({ words }) => !isTemplate(words))
      .map(({ text }) => text)
      .join(" ; "),
  );
}

/** How a message starts: with its first words, or with a label such as "Build done:". */
function openingsOf(text: string): string[] {
  const words = text.toLowerCase().match(/\p{L}+/gu) ?? [];
  const label = /^\s*([^\s:]+(?: [^\s:]+){0,2}):\s/u.exec(text)?.[1];
  const opening = words.slice(0, 5).join(" ");
  return label === undefined ? [opening] : [opening, `${label.toLowerCase()}:`];
}

/** Messages without those that start like several others, as a script's do, or "go on". */
export function withoutRepeats<Message extends { text: string }>(
  lists: ReadonlyArray<readonly Message[]>,
): Message[][] {
  const counts = new Map<string, number>();
  for (const { text } of lists.flat()) {
    for (const opening of openingsOf(text)) counts.set(opening, (counts.get(opening) ?? 0) + 1);
  }
  return lists.map((messages) =>
    messages.filter(({ text }) =>
      openingsOf(text).every((opening) => counts.get(opening)! <= MOST_USES),
    ),
  );
}

// ── Words that are spelled on purpose ───────────────────────────────────────
const SPELLED = /[\p{L}\p{N}]+(?:'\p{L}+)?/gu;

/** Every word of a plain text in lower case, for a keyboard to know. */
export function spelledWords(text: string): Set<string> {
  const words = (text.toLowerCase().match(SPELLED) ?? [])
    .map((word) => word.replace(/'s$/u, ""))
    // Without contractions.
    .filter((word) => /^\p{L}/u.test(word) && !word.includes("'"))
    .filter((word) => word.length > 1 && word.length <= 30);
  return new Set(words);
}

// ── Words that tell a topic ─────────────────────────────────────────────────
const WORD = /\p{L}[\p{L}\p{N}]*(?:[-.'][\p{L}\p{N}]+)*/gu;
const isCommon = (word: string) => FILLER.has(word) || WORK.has(word);

const singular = (word: string): string =>
  word.length > 4 && /^\p{L}+$/u.test(word)
    ? word.replace(/ies$/u, "y").replace(/(?<![sui])s$/u, "")
    : word;
const stem = (word: string): string => singular(word).replace(/(?<=^\p{L}{4,})(?:ing|ed)$/u, "");

/** Whether this basic form of a phrase is one word that can't name a topic. */
export const isVague = (key: string): boolean => VAGUE.has(key) || isCommon(key);

/** The words of a plain text that can tell its topic, each in one basic form. */
export function topicWords(text: string): string[] {
  const words = text.toLowerCase().normalize("NFKD").replace(/\p{M}/gu, "").match(WORD) ?? [];
  return words
    .flatMap((word) => {
      const parts = word.split(/[-.]/u).filter((part) => part.length > 2 && part !== word);
      return parts.concat(word);
    })
    .filter((word) => word.length > 1 && word.length <= 30 && !isCommon(word))
    .map(stem)
    .filter((word) => !isCommon(word));
}

// ── Phrases ─────────────────────────────────────────────────────────────────
const LONGEST_PHRASE = 4;
const BREAK = /[.,;:!?()[\]{}"“”„«»=+<>|/\\—–]+(?:\s|$)|\s[-–—]\s|["“”()[\]{}=<>|/]/u;
const PHRASE_WORD = /[\p{L}\p{N}]+(?:[-.'][\p{L}\p{N}]+)*/gu;

const isFiller = (word: string) => FILLER.has(word.toLowerCase());
const isNumber = (word: string) => /^[\d.]+$/u.test(word);
/** Whether a word is a phrase by itself: not a short one, unless it's like "SSO". */
const standsAlone = (word: string) =>
  !/\p{N}/u.test(word) && (word.length > 3 || /^\p{Lu}{3}$/u.test(word));

/** Every run of one to four words of a plain text that could be a phrase. */
export function phrasesOf(text: string): string[] {
  const phrases: string[] = [];
  for (const piece of text.split(BREAK)) {
    const words = piece.match(PHRASE_WORD) ?? [];
    for (const [from, first] of words.entries()) {
      if (isFiller(first) || isNumber(first)) continue;
      if (standsAlone(first)) phrases.push(first);
      for (let end = from + 2; end <= Math.min(words.length, from + LONGEST_PHRASE); end++) {
        if (!isFiller(words[end - 1]!)) phrases.push(words.slice(from, end).join(" "));
      }
    }
  }
  return phrases.filter((phrase) => phrase.length <= 60);
}

/** What the forms of a phrase have in common: "Seed packets" and "seed packet". */
export const phraseKey = (phrase: string): string =>
  phrase.toLowerCase().split(" ").map(singular).join(" ");
