/**
 * What the user finished on a thread's decision cards, and whether a newly
 * posted item looks like one of those.
 *
 * Kept apart from the card, so replacing or clearing the card does not forget
 * it. A match only finds candidates: the post is rejected and the agent says
 * whether the item is a repeat, so matching can be generous.
 */
import { z } from "zod";
import {
  cardItemSchema,
  isPutOff,
  type CardItem,
  type DecisionCardInput,
  type StoredCard,
} from "./decisions.ts";
import { plainWords } from "./links.ts";

/** Plugin metadata key holding the items the user finished, across cards. */
export const FINISHED_ITEMS_KEY = "finishedItems";
/** Its predecessor: checked-off loose ends only. Read once, then removed. */
export const CHECKED_OFF_KEY = "checkedOffLooseEnds";
/** Plugin metadata key holding the last rejected card, until one is accepted. */
export const REJECTED_CARD_KEY = "rejectedDecisionCard";

export const FINISHED_MAX_AGE_MS = 30 * 86_400_000;
export const FINISHED_MAX_ITEMS = 60;
/** The longest item text a card accepts. */
const MAX_TEXT = 300;
const MAX_ANSWER = 120;
/** How long an unchanged repost of a rejected card is accepted. */
export const REJECTED_MAX_AGE_MS = 3_600_000;
/** Similarity, from 0 to 1, at which a posted item counts as a possible repeat. */
export const REPEAT_THRESHOLD = 0.45;

const finishedStateSchema = z.enum(["answered", "sent", "done", "handedBack"]);
export type FinishedState = z.output<typeof finishedStateSchema>;

/** Plain words, also where an earlier version stored the Markdown of links along with them. */
const wordsSchema = z.string().transform(plainWords);

const finishedItemSchema = z.object({
  kind: cardItemSchema.shape.kind,
  text: wordsSchema,
  state: finishedStateSchema,
  at: z.number(),
  /** The start of the user's answer to a question. */
  answer: z.string().optional(),
  /** The agent knows: the action sent it a message, or a reply named the item. */
  told: z.boolean(),
});
export type FinishedItem = z.output<typeof finishedItemSchema>;

const checkedOffSchema = z.array(
  z.object({ text: wordsSchema, at: z.number(), told: z.boolean() }),
);

const rejectedCardSchema = z.object({
  at: z.number(),
  /** Kind and normalized wording of every item, sorted. */
  items: z.array(z.string()),
  /** The entries of `items` the rejection named. */
  repeats: z.array(z.string()),
});
export type RejectedCard = z.output<typeof rejectedCardSchema>;

// ── Similarity ──────────────────────────────────────────────────────────────

const STOP_WORDS = new Set(
  (
    "a an the please and or to of in on at for with it its is are be been was were has have had " +
    "you your i my me that this so if as by from up out do does not no one then once when while " +
    "only any will would can could should may"
  ).split(" "),
);
/** Where an item stops saying what to do and starts explaining. */
const EXPLANATION = /\s[-–—]+\s|—|[;:?!]\s|\.\s/;
/** Fewer words than this before the explanation, as in "Setup: …", say too little. */
const MIN_CORE_WORDS = 2;

const wordsOf = (value: string): string[] =>
  value
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[‘’]/g, "'")
    .match(/[\p{L}\p{N}]+(?:[.\-/_'][\p{L}\p{N}]+)*[+#]*/gu) ?? [];

const wordingOf = (value: string) => wordsOf(value).join(" ") || value.trim();

export const sameWording = (a: string, b: string) => wordingOf(a) === wordingOf(b);

/** The distinct words that carry meaning, without common endings. */
function keyWords(value: string): Set<string> {
  const words = wordsOf(value).filter((word) => !STOP_WORDS.has(word));
  return new Set(
    words.map((word) => (word.length > 4 ? word.replace(/(?:ing|ed|es|s)$/, "") : word)),
  );
}

function coreWords(value: string): Set<string> {
  const plain = value.replace(/\([^()]*(?:\)|$)/g, " ");
  const core = keyWords(plain.split(EXPLANATION)[0]!);
  return core.size >= MIN_CORE_WORDS ? core : keyWords(value);
}

/** Words in common, as a share of both texts (Dice). */
function overlap(a: ReadonlySet<string>, b: ReadonlySet<string>): number {
  if (a.size + b.size === 0) return 0;
  let shared = 0;
  for (const word of a) if (b.has(word)) shared++;
  return (2 * shared) / (a.size + b.size);
}

/** The PR and issue numbers a text names. */
const refsOf = (value: string) =>
  Array.from(
    value.matchAll(/#(\d+)|\b(?:pr|pull|issue)s?[\s/]+(\d+)/gi),
    (match) => match[1] ?? match[2],
  );

/** How alike two card items are, from 0 to 1. */
export function similarity(a: string, b: string): number {
  if (sameWording(a, b)) return 1;
  const refs = refsOf(a);
  const otherRefs = refsOf(b);
  // "Merge #12" is never "Merge #15", however alike the rest is.
  if (refs.length > 0 && otherRefs.length > 0 && !refs.some((ref) => otherRefs.includes(ref))) {
    return 0;
  }
  // Under 1, which only the same wording scores: "Setup: …" may start two items.
  const core = 0.95 * overlap(coreWords(a), coreWords(b));
  return Math.max(overlap(keyWords(a), keyWords(b)), core);
}

// ── Memory of finished items ────────────────────────────────────────────────

export const clip = (value: string, max: number) =>
  value.length > max ? `${value.slice(0, max - 1).trimEnd()}…` : value;

/** Newest first, without items that are too old or too many. */
const trim = (items: readonly FinishedItem[], now: number): FinishedItem[] =>
  items
    .filter((item) => item.at > now - FINISHED_MAX_AGE_MS)
    .sort((a, b) => b.at - a.at)
    .slice(0, FINISHED_MAX_ITEMS);

/** A card item as the memory keeps it, or null while it is open. */
function finishedItem(item: CardItem, at: number): FinishedItem | null {
  if (item.state === "open") return null;
  return {
    kind: item.kind,
    text: clip(item.text, MAX_TEXT),
    state: item.state,
    at,
    ...(item.answer === undefined ? {} : { answer: clip(item.answer, MAX_ANSWER) }),
    // Checking a loose end off sends the agent nothing, unless it asked for that.
    told: item.state !== "done" || item.notifyWhenDone === true,
  };
}

export function rememberFinished(
  items: readonly FinishedItem[],
  item: CardItem,
  now: number,
): FinishedItem[] {
  const finished = finishedItem(item, now);
  if (finished === null) return trim(items, now);
  return trim([finished, ...forgetFinished(items, item.text)], now);
}

export const forgetFinished = (items: readonly FinishedItem[], text: string): FinishedItem[] =>
  items.filter((item) => !sameWording(item.text, clip(text, MAX_TEXT)));

/**
 * The stored memory. A thread without one starts from the checked-off loose
 * ends an earlier version kept, and from what its card shows as finished.
 */
export function readFinished(
  metadata: Readonly<Record<string, unknown>>,
  card: StoredCard | null,
  now: number,
): FinishedItem[] {
  const stored = z.array(finishedItemSchema).safeParse(metadata[FINISHED_ITEMS_KEY]);
  if (stored.success) return trim(stored.data, now);
  const checkedOff = checkedOffSchema.safeParse(metadata[CHECKED_OFF_KEY]).data ?? [];
  const known: FinishedItem[] = [];
  for (const { text, at, told } of checkedOff) {
    known.push({ kind: "loose", text, state: "done", at, told });
  }
  for (const item of card?.items ?? []) {
    if (known.some((other) => sameWording(other.text, item.text))) continue;
    const finished = finishedItem(item, card!.postedAt);
    if (finished !== null) known.push(finished);
  }
  return trim(known, now);
}

// ── Repeats ─────────────────────────────────────────────────────────────────

export interface Repeat {
  posted: CardItem;
  finished: FinishedItem;
}

/** The items the agent says are not repeats, by their exact wording. */
export function confirmedItems(input: DecisionCardInput): string[] {
  return [...(input.notRepeats ?? []), ...(input.relistLooseEnds ?? [])].map(plainWords);
}

/** `relistLooseEnds` as open loose ends; one also in `looseEnds` is listed once. */
export function withRelisted(input: DecisionCardInput): DecisionCardInput {
  const listed = input.looseEnds ?? [];
  const added = (input.relistLooseEnds ?? []).filter(
    (end) => !listed.some((other) => sameWording(plainWords(end), plainWords(other))),
  );
  return { ...input, looseEnds: [...listed, ...added] };
}

/** The fields that quote loose ends of the card, with what they quote that isn't there. */
export const unmatchedQuotes = (input: DecisionCardInput, card: StoredCard) =>
  Object.entries({
    notifyWhenDone: input.notifyWhenDone ?? [],
    looseEndDevices: (input.looseEndDevices ?? []).map(({ item }) => item),
  }).flatMap(([field, quotes]) => {
    const texts = quotes.filter(
      (text) => !card.items.some((item) => item.kind === "loose" && item.text === plainWords(text)),
    );
    return texts.length === 0 ? [] : [{ field, texts }];
  });

/** The loose ends with a device that the agent didn't say: they begin with it. */
export const filledInDevices = (input: DecisionCardInput, card: StoredCard): CardItem[] =>
  card.items.filter(
    ({ devices, text }) =>
      devices !== undefined &&
      !input.looseEndDevices?.some(({ item }) => plainWords(item) === text),
  );

/** A new card with what the user put off on the current one still put off. */
export function keepPutOff(card: StoredCard, current: StoredCard | null, now: number): StoredCard {
  const waiting = current?.items.filter((item) => isPutOff(item, now)) ?? [];
  if (waiting.length === 0) return card;
  return {
    ...card,
    items: card.items.map((item) => {
      const same = waiting.find(
        (other) => other.kind === item.kind && sameWording(other.text, item.text),
      );
      return same === undefined ? item : { ...item, laterUntil: same.laterUntil };
    }),
  };
}

/**
 * An item that was posted with Markdown in its text, before links were taken out of it,
 * keeps its id in the queue when it's listed again in the same words.
 */
export const keepIds = (card: StoredCard, current: StoredCard | null): StoredCard => ({
  ...card,
  items: card.items.map((item) => {
    const same = current?.items.find(({ kind, text }) => kind === item.kind && text === item.text);
    return same?.postedText === undefined ? item : { ...item, postedText: same.postedText };
  }),
});

/** The finished item a posted one most resembles, or null when none comes close. */
function closestFinished(posted: CardItem, finished: readonly FinishedItem[]) {
  let closest: { item: FinishedItem; score: number } | null = null;
  for (const item of finished) {
    const score = similarity(item.text, posted.text);
    // Across lists only the same words count: a question and a step about one
    // subject are two items.
    if (score < REPEAT_THRESHOLD || (item.kind !== posted.kind && score < 1)) continue;
    if (closest === null || score > closest.score) closest = { item, score };
  }
  return closest;
}

/**
 * The items of a new card that look like ones the user finished. An item that
 * is still open on the current card has to be listed again, so it is never a
 * repeat, even reworded.
 */
export function findRepeats(
  card: StoredCard,
  current: StoredCard | null,
  finished: readonly FinishedItem[],
  confirmed: readonly string[],
): Repeat[] {
  const open = current?.items.filter((item) => item.state === "open") ?? [];
  return card.items.flatMap((posted) => {
    if (confirmed.some((text) => sameWording(text, posted.text))) return [];
    const closest = closestFinished(posted, finished);
    if (closest === null) return [];
    const stillOpen = open.some(
      (item) => item.kind === posted.kind && similarity(item.text, posted.text) >= closest.score,
    );
    return stillOpen ? [] : [{ posted, finished: closest.item }];
  });
}

/** Record that the agent has been told about these items. */
export const markTold = (
  items: readonly FinishedItem[],
  told: readonly FinishedItem[],
): FinishedItem[] =>
  items.map((item) => (told.includes(item) && !item.told ? { ...item, told: true } : item));

/** What the user checked off without the agent knowing, unless it lists that again. */
export const newlyCheckedOff = (
  finished: readonly FinishedItem[],
  confirmed: readonly string[],
): string[] =>
  finished
    .filter((item) => !item.told)
    .filter((item) => !confirmed.some((text) => similarity(text, item.text) >= REPEAT_THRESHOLD))
    .map((item) => item.text);

// ── Rejected cards ──────────────────────────────────────────────────────────

const signatureOf = (item: CardItem) => `${item.kind}: ${wordingOf(item.text)}`;

export function rejectedCard(
  card: StoredCard,
  repeats: readonly Repeat[],
  now: number,
): RejectedCard {
  return {
    at: now,
    items: card.items.map(signatureOf).sort(),
    repeats: repeats.map(({ posted }) => signatureOf(posted)),
  };
}

/**
 * Whether this card was just rejected for these repeats, so posting it again
 * says the agent means it. The way through for a session whose tool predates
 * `notRepeats`. An item the user finished since then was not named, so it
 * rejects the card once more.
 */
export function isUnchangedRepost(
  stored: unknown,
  card: StoredCard,
  repeats: readonly Repeat[],
  now: number,
): boolean {
  const rejected = rejectedCardSchema.safeParse(stored).data;
  if (rejected === undefined || rejected.at <= now - REJECTED_MAX_AGE_MS) return false;
  const items = card.items.map(signatureOf).sort();
  return (
    items.length === rejected.items.length &&
    items.every((item, index) => item === rejected.items[index]) &&
    repeats.every(({ posted }) => rejected.repeats.includes(signatureOf(posted)))
  );
}
