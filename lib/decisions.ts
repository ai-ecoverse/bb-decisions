/**
 * Decisions: the homepage inbox of threads that need the user, and the
 * coordinator metrics the sidebar draws on long-lived threads.
 *
 * Pure helpers only. The server module (decisions-server.ts) reads bb and
 * GitHub; the browser reads the RPC answers. Both share these shapes.
 */
import { z } from "zod";
import { extensionOf, mediaKindOf, mediaTypeOf, recordingNameOf } from "./card-media.ts";
import { deviceSchema, isForDevice, openingDevice, sortedDevices, type Device } from "./devices.ts";
import {
  markdownOf,
  MAX_ADDRESS,
  MAX_LINKS,
  plainWords,
  readText,
  textLinkSchema,
} from "./links.ts";
import type { PictureSize } from "./picture-header.ts";

/** Plugin metadata key holding a thread's decision card. */
export const DECISION_CARD_KEY = "decisionCard";
/** Plugin metadata key holding a coordinator's status headline. */
export const COORDINATOR_STATUS_KEY = "coordinatorStatus";
export const POST_DECISION_CARD_TOOL = "post_decision_card";
export const SET_COORDINATOR_STATUS_TOOL = "set_coordinator_status";

const text = (max: number) => z.string().trim().min(1).max(max);
/** Room for the Markdown of the links, over what the words may have. */
const quote = (max: number) => text(max + MAX_LINKS * (MAX_ADDRESS + 100));

/** A text with links in Markdown. Only its plain words count as its length. */
const linkedText = (max: number, about = "") =>
  quote(max)
    .superRefine((source, context) => {
      const { text: words, problems } = readText(source);
      const tooLong =
        words.length > max
          ? [
              `It has ${words.length} characters, and ${max} fit. The addresses of Markdown links don't count.`,
            ]
          : [];
      for (const message of [...problems, ...tooLong])
        context.addIssue({ code: "custom", message });
    })
    .describe(
      `${about}At most ${max} characters, without the addresses of links: [words](https://…).`,
    );

/** Words that are sent back as the answer, so nothing in them is a link. */
const optionText = text(60).refine(
  (option) => {
    const { links, problems } = readText(option);
    return links.length + problems.length === 0;
  },
  {
    message:
      "An option can't have a link. Put the link into the text of the question, and only words into the option. If it's code, put it in backticks.",
  },
);

/** Image types a card gallery serves from a file. */
export const IMAGE_TYPES: Readonly<Record<string, string>> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  svg: "image/svg+xml",
  avif: "image/avif",
};

export function isImageUrl(ref: string): boolean {
  return /^https?:\/\//i.test(ref);
}

/** The MIME type of an image file path, or null for anything else. */
export function imageTypeOf(path: string): string | null {
  return IMAGE_TYPES[extensionOf(path)] ?? null;
}

const imageRefSchema = z
  .string()
  .trim()
  .min(1)
  .max(2048)
  .refine(
    (ref) =>
      isImageUrl(ref) ||
      ((ref.startsWith("/") || /^[a-z]:[\\/]/i.test(ref)) &&
        (imageTypeOf(ref) ?? mediaTypeOf(ref)) !== null),
    {
      message:
        "Each one is an https URL or an absolute path to a picture (png, jpg, gif, webp, avif, svg), a film (mp4, m4v, mov, webm), a 3D model (glb, usdz, stl) or a recording (wav, mp3, m4a, aac, caf, aif, aiff, flac).",
    },
  );

export const decisionCardInputSchema = z.strictObject({
  summary: linkedText(
    600,
    "One or two sentences on what happened and why the user is needed. Plain text, except for links. ",
  ),
  questions: z
    .array(
      z
        .strictObject({
          question: linkedText(300, "The decision, phrased as a question. "),
          options: z
            .array(optionText)
            .min(2)
            .max(4)
            .optional()
            .describe("2 to 4 short answers. The user can always type their own."),
          recommended: text(60)
            .optional()
            .describe("The option you would pick; must equal one of `options`."),
          contextImages: z
            .array(imageRefSchema)
            .min(1)
            .max(4)
            .optional()
            .describe(
              "Pictures, short films, 3D models or recordings of what the question is about, shown above its options. Add them whenever you ask the user to approve or judge something they have to see or hear. Absolute file paths on this thread's machine (png, jpg, gif, webp or svg; mp4, m4v, mov or webm; glb, usdz or stl; wav, mp3, m4a, aac, caf, aif, aiff or flac) or http(s) URLs. A recording is shown by the name of its file.",
            ),
          images: z
            .array(imageRefSchema)
            .min(2)
            .max(4)
            .optional()
            .describe(
              "Only when the options are themselves pictures, films, models or recordings to choose from, such as three sounds: one per option, in the same order as `options`, given like `contextImages`. The options then show as a gallery, each with its picture or its own play button.",
            ),
        })
        .refine(
          (question) =>
            question.images === undefined || question.images.length === question.options?.length,
          {
            message:
              "`images` needs `options`, with exactly one image per option, in the same order. Pictures of what the question is about go in `contextImages`.",
          },
        ),
    )
    .max(4)
    .optional()
    .describe("Choices only the user can make."),
  nextSteps: z
    .array(linkedText(200))
    .max(5)
    .optional()
    .describe(
      "Work you will start only after the user's go-ahead: costly, risky, irreversible, or out of scope. Not work you will do anyway.",
    ),
  looseEnds: z
    .array(linkedText(200))
    .max(6)
    .optional()
    .describe(
      "Things only the user can do or must knowingly accept, starting with what they do. Not your own follow-ups or anything waiting on CI or other threads.",
    ),
  relistLooseEnds: z
    .array(linkedText(200))
    .max(6)
    .optional()
    .describe(
      "Loose ends the user already checked off that must really be done again. Each is listed as open; leave it out of `looseEnds`.",
    ),
  notifyWhenDone: z
    .array(quote(200))
    .max(6)
    .optional()
    .describe(
      "The loose ends in this call whose completion you wait for, each quoted exactly as you list it here. You get a message when the user checks one off; the others are checked off silently.",
    ),
  looseEndDevices: z
    .array(
      z.strictObject({
        item: quote(200).describe("The loose end, quoted exactly as you list it in this call."),
        devices: z
          .array(deviceSchema)
          .max(6)
          .describe("Any one of them is enough. Empty: it can be done anywhere."),
      }),
    )
    .max(6)
    .optional()
    .describe(
      "The loose ends in this call that can only be done on one kind of device, such as a check in an iPhone app. Each is shown on these devices and folded away on all others.",
    ),
  notRepeats: z
    .array(quote(300))
    .max(15)
    .optional()
    .describe(
      "Only after a call was rejected for repeats: the items in this call that are different work or must be done again, each quoted exactly as you list it here.",
    ),
});
export type DecisionCardInput = z.output<typeof decisionCardInputSchema>;

export const coordinatorStatusInputSchema = z.strictObject({
  headline: text(120).describe(
    "The project's state in one short line, such as 'Queue 2744 when green'. No trailing period.",
  ),
});

/** What a card says of a recording. Pictures, films and models have none of it. */
export const recordingSchema = z.object({
  kind: z.literal("recording"),
  /** The name of its file without the ending. Never empty. */
  name: z.string(),
  /** How long it is. Null if that isn't known, as for a URL. */
  seconds: z.number().nullable(),
});
export type Recording = z.output<typeof recordingSchema>;

/**
 * A picture, film, model or recording of what a question is about: a URL, or a file on the
 * thread's machine.
 */
export const contextImageSchema = z.object({
  image: z.string(),
  /** In pixels, for a film that of its still. Null if it isn't known, for a model, a recording and a URL. */
  size: z.object({ width: z.number(), height: z.number() }).nullable(),
  ...recordingSchema.partial().shape,
});
export type ContextImage = z.output<typeof contextImageSchema>;

/** New rules for all agents that a question suggests, learned from the user's decisions. */
export const learnedChangeSchema = z.object({
  /** The suggestion, which only this question can say yes to. */
  id: z.string(),
  /** What speaks for it, in the words of the thread that suggests it. */
  why: z.string(),
  added: z.array(z.string()),
  changed: z.array(z.object({ from: z.string(), to: z.string() })),
  dropped: z.array(z.string()),
  /** The whole new text, exactly as it's written after a yes. */
  text: z.string(),
});
export type LearnedChange = z.output<typeof learnedChangeSchema>;

export const cardItemSchema = z.object({
  id: z.string(),
  kind: z.enum(["question", "next", "loose"]),
  /** Plain words. What is a link in them is in `links`. */
  text: z.string(),
  links: z.array(textLinkSchema).optional(),
  options: z.array(z.string()).optional(),
  recommended: z.string().optional(),
  /** One image per option, for a gallery: URLs or file paths on the thread's machine. */
  images: z.array(z.string()).optional(),
  /** Which of `images` are recordings, at the same places. Missing if none is. */
  recordings: z.array(recordingSchema.nullable()).optional(),
  /** What the question is about, shown above its options. */
  contextImages: z.array(contextImageSchema).optional(),
  state: z.enum(["open", "answered", "sent", "done", "handedBack"]),
  answer: z.string().optional(),
  /** The user put an open item off until then. The rest of the card stays. */
  laterUntil: z.number().optional(),
  /** The agent asked for a message when the user checks this loose end off. */
  notifyWhenDone: z.boolean().optional(),
  /** Where a loose end can be done. Missing or empty: anywhere. */
  devices: z.array(deviceSchema).optional(),
  /** Only on the question that `bb decisions learned suggest` asks. */
  learned: learnedChangeSchema.optional(),
});
export type CardItem = z.output<typeof cardItemSchema>;

/** As it is stored, for the server only. */
const storedItemSchema = cardItemSchema.extend({
  /**
   * The text as it was posted, with Markdown in it, if that was before links were taken
   * out. The queue made the item's id from it, so it's kept for that.
   */
  postedText: z.string().optional(),
});
type StoredItem = z.output<typeof storedItemSchema>;

/** Cards from before links were taken out get theirs as they are read. */
function withLinks(item: StoredItem): StoredItem {
  if (item.links !== undefined) return item;
  const { text, links } = readText(item.text);
  if (links.length === 0) return item;
  return { ...item, text, links, ...(text === item.text ? {} : { postedText: item.text }) };
}

/** Recordings get their names, also on cards that had one before there was such a kind. */
function withRecordings(
  item: StoredItem,
  secondsOf: ReadonlyMap<string, number | null> = new Map(),
): StoredItem {
  const recordingOf = (ref: string): Recording | null =>
    mediaKindOf(ref) === "recording"
      ? { kind: "recording", name: recordingNameOf(ref), seconds: secondsOf.get(ref) ?? null }
      : null;
  const { images, contextImages } = item;
  const recordings = item.recordings ?? images?.map(recordingOf);
  return {
    ...item,
    ...(recordings?.some((recording) => recording !== null) ? { recordings } : {}),
    ...(contextImages
      ? {
          contextImages: contextImages.map((shown) =>
            shown.kind === undefined ? Object.assign({}, shown, recordingOf(shown.image)) : shown,
          ),
        }
      : {}),
  };
}

/** A loose end whose agent didn't say where it can be done has the device it begins with. */
function withOpeningDevice(item: StoredItem): StoredItem {
  if (item.kind !== "loose" || item.devices !== undefined) return item;
  const device = openingDevice(item.text);
  return device === null ? item : { ...item, devices: [device] };
}

export const storedCardSchema = z
  .object({
    version: z.literal(1),
    postedAt: z.number(),
    summary: z.string(),
    summaryLinks: z.array(textLinkSchema).optional(),
    // Cards from before there were devices get theirs as they are read.
    items: z.array(
      storedItemSchema.transform((item) => withRecordings(withOpeningDevice(withLinks(item)))),
    ),
  })
  .transform((card) =>
    card.summaryLinks === undefined ? { ...card, ...linkedSummary(card.summary) } : card,
  );
export type StoredCard = z.output<typeof storedCardSchema>;

/** The words of a posted text, with its links if it has any. */
function linked(source: string) {
  const { text, links } = readText(source);
  return links.length === 0 ? { text } : { text, links };
}

function linkedSummary(source: string) {
  const { text: summary, links: summaryLinks } = linked(source);
  return summaryLinks === undefined ? { summary } : { summary, summaryLinks };
}

export const storedStatusSchema = z.object({ headline: z.string(), updatedAt: z.number() });

/**
 * A card from the tool's input; ids are stable positions within the card. By path, `sizes`
 * has those of its pictures and stills, and `seconds` how long its recordings are.
 */
export function cardFromInput(
  input: DecisionCardInput,
  postedAt: number,
  sizes: ReadonlyMap<string, PictureSize | null> = new Map(),
  seconds: ReadonlyMap<string, number | null> = new Map(),
): StoredCard {
  const items: CardItem[] = [];
  input.questions?.forEach((question, index) => {
    const options = question.options;
    const recommended =
      question.recommended !== undefined && options?.includes(question.recommended)
        ? question.recommended
        : undefined;
    items.push(
      withRecordings(
        {
          id: `q${index}`,
          kind: "question",
          ...linked(question.question),
          ...(options ? { options } : {}),
          ...(recommended ? { recommended } : {}),
          ...(question.images ? { images: question.images } : {}),
          ...(question.contextImages
            ? {
                contextImages: question.contextImages.map((image) => ({
                  image,
                  size: sizes.get(image) ?? null,
                })),
              }
            : {}),
          state: "open",
        },
        seconds,
      ),
    );
  });
  input.nextSteps?.forEach((step, index) =>
    items.push({ id: `n${index}`, kind: "next", ...linked(step), state: "open" }),
  );
  input.looseEnds?.forEach((end, index) => {
    const words = linked(end);
    const isThis = (quoted: string) => plainWords(quoted) === words.text;
    const said = input.looseEndDevices?.filter(({ item }) => isThis(item)) ?? [];
    items.push(
      withOpeningDevice({
        id: `l${index}`,
        kind: "loose",
        ...words,
        ...(input.notifyWhenDone?.some(isThis) ? { notifyWhenDone: true } : {}),
        ...(said.length > 0
          ? { devices: sortedDevices(said.flatMap(({ devices }) => devices)) }
          : {}),
        state: "open",
      }),
    );
  });
  return { version: 1, postedAt, ...linkedSummary(input.summary), items };
}

export type LearnedQuestion = Omit<CardItem, "id" | "kind" | "state"> & { learned: LearnedChange };

/**
 * The card with this question first, in place of an earlier one of its kind. Its id names
 * the suggestion, so that a yes from a card that is still shown somewhere can't count for
 * the text that took its place.
 */
export function withLearnedQuestion(
  card: StoredCard | null,
  question: LearnedQuestion,
  { summary, postedAt }: { summary: string; postedAt: number },
): StoredCard {
  const others = card?.items.filter(({ learned }) => learned === undefined) ?? [];
  const isInUse = others.some(({ state }) => state === "open");
  return {
    version: 1,
    postedAt,
    ...(isInUse
      ? { summary: card!.summary, summaryLinks: card!.summaryLinks ?? [] }
      : { summary, summaryLinks: [] }),
    items: [
      { ...question, id: `learned:${question.learned.id}`, kind: "question", state: "open" },
      ...(isInUse ? others : []),
    ],
  };
}

/**
 * A new card with the open question about learned rules of the one before. An agent can't
 * list that itself, so it doesn't know that it would take it away.
 */
export function keepLearnedQuestion(card: StoredCard, current: StoredCard | null): StoredCard {
  const open = current?.items.find(({ learned, state }) => learned && state === "open");
  return open === undefined ? card : { ...card, items: [open, ...card.items] };
}

/** Open, but the user wants to see it again only later. */
export function isPutOff(item: CardItem, now: number): boolean {
  return item.state === "open" && (item.laterUntil ?? 0) > now;
}

/** Open, and for the user to see now. */
export function isWaiting(item: CardItem, now: number): boolean {
  return item.state === "open" && !isPutOff(item, now);
}

/**
 * What cards have for the device they are shown on, and what they have for others, which
 * waits there and isn't counted here. A card can be in both, with its items shared out.
 */
export function splitByDevice<Card extends { items: CardItem[] }>(
  cards: readonly Card[],
  device: Device | null,
  now: number,
) {
  /** `elsewhere` is how many items of the card wait on other devices. */
  const here: Array<Card & { elsewhere?: number }> = [];
  const others: Card[] = [];
  let elsewhere = 0;
  for (const card of cards) {
    const mine = card.items.filter((item) => isForDevice(item, device));
    const rest = card.items.filter((item) => !isForDevice(item, device));
    const waiting = rest.filter((item) => isWaiting(item, now)).length;
    if (mine.some((item) => isWaiting(item, now))) {
      here.push(rest.length === 0 ? card : { ...card, items: mine, elsewhere: waiting });
    }
    if (waiting > 0) others.push({ ...card, items: rest });
    elsewhere += waiting;
  }
  return { here, others, elsewhere };
}

/** When the next item that was put off comes back, or null. */
export function nextReturn(cards: Iterable<StoredCard>, now: number): number | null {
  let next: number | null = null;
  for (const card of cards) {
    for (const item of card.items) {
      if (isPutOff(item, now) && (next === null || item.laterUntil! < next))
        next = item.laterUntil!;
    }
  }
  return next;
}

export function openItemCount(card: StoredCard): number {
  return card.items.filter((item) => item.state === "open").length;
}

export type CardAction =
  | { kind: "answer"; answer: string }
  | { kind: "run" }
  /** `words` are what the user said with it. */
  | { kind: "handBack"; words?: string | undefined }
  | { kind: "notNow" }
  | { kind: "done"; words?: string | undefined }
  | { kind: "reopen" }
  | { kind: "later"; until: number }
  | { kind: "now" };

/**
 * What the user says something about, as a quote in Markdown with its links, the way
 * DoubbleVision quotes it.
 */
export const quoted = ({ text, links }: Pick<CardItem, "text" | "links">): string =>
  markdownOf(text, links)
    .trim()
    .split("\n")
    .map((line) => (line === "" ? ">" : `> ${line}`))
    .join("\n");

/**
 * Apply a user action to one card item. Returns the new card and the message
 * to send the agent, or null when the action only records state.
 */
export function applyCardAction(
  card: StoredCard,
  itemId: string,
  action: CardAction,
): { card: StoredCard; message: string | null } | null {
  const found = card.items.find((candidate) => candidate.id === itemId);
  if (found === undefined) return null;
  // Whatever is done about an item ends its wait.
  const { laterUntil, ...item } = found;
  let next: CardItem;
  let message: string | null = null;
  switch (action.kind) {
    case "answer":
      if (item.kind === "loose") return null;
      next = { ...item, state: "answered", answer: action.answer };
      message = `Answer to “${item.text}”: ${action.answer}`;
      break;
    case "run":
      if (item.kind !== "next") return null;
      next = { ...item, state: "sent" };
      message = `Go ahead: ${item.text}`;
      break;
    case "handBack":
      if (item.kind === "question") return null;
      next = { ...item, state: "handedBack" };
      message = action.words
        ? `${quoted(item)}\n\nPlease take care of this: ${action.words}`
        : `Please take care of this: ${item.text}`;
      break;
    case "notNow":
      if (item.kind !== "next") return null;
      next = { ...item, state: "handedBack" };
      message = `Not now, leave this until I ask for it: ${item.text}`;
      break;
    case "done":
      if (item.kind !== "loose") return null;
      next = { ...item, state: "done" };
      if (action.words) {
        // The agent hears of it, so it also has to when this is unchecked again.
        next.notifyWhenDone = true;
        message = `${quoted(item)}\n\nDone: ${action.words}`;
      } else if (item.notifyWhenDone) message = `Done: ${item.text}`;
      break;
    case "reopen":
      if (item.kind !== "loose" || item.state !== "done") return null;
      next = { ...item, state: "open" };
      // The agent was told it is done, so it must hear that it is not.
      if (item.notifyWhenDone) message = `Not done after all: ${item.text}`;
      break;
    case "later":
      if (item.state !== "open") return null;
      next = { ...item, laterUntil: action.until };
      break;
    case "now":
      if (laterUntil === undefined) return null;
      next = item;
      break;
  }
  return {
    card: {
      ...card,
      items: card.items.map((candidate) => (candidate.id === itemId ? next : candidate)),
    },
    message,
  };
}

// ── Unread turns without a card ─────────────────────────────────────────────

const NOTHING_FOR_YOU =
  /\b(nothing|no action|no decision)\b[^.\n]{0,24}\b(needs?|for|required from|needed from)\b[^.\n]{0,12}\b(you|lars|the user)\b|\bnothing (to do|needed) (for|from) you\b/i;

/** The agent's own words say the user has nothing to do. */
export function saysNothingForUser(output: string): boolean {
  return NOTHING_FOR_YOU.test(output);
}

/** The turn ended mid-task: the last line promises more than it delivers. */
export function endsMidTask(output: string | null): boolean {
  if (output === null) return true;
  const trimmed = output.trimEnd();
  if (trimmed.length === 0) return true;
  return /[:…]$|\.\.\.$/.test(trimmed);
}

/** The last paragraph of a message, plain and short. */
export function excerpt(output: string, max = 280): string {
  const paragraphs = output
    .split(/\n\s*\n/)
    .map((paragraph) => paragraph.trim())
    .filter((paragraph) => paragraph.length > 0 && !paragraph.startsWith("```"));
  const last = paragraphs.at(-1) ?? output.trim();
  const plain = last
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/[*_`]+/g, "")
    .replace(/^[-#>\s]+/gm, "")
    .replace(/\s+/g, " ")
    .trim();
  return plain.length > max ? `${plain.slice(0, max - 1).trimEnd()}…` : plain;
}

/**
 * The first informative sentence of a message, for a coordinator without a
 * status: "Nothing needs Lars." says nothing about the project, so it is
 * skipped for the sentence after it.
 */
export function firstSentence(output: string, max = 100): string {
  const plain = excerpt(output.split(/\n\s*\n/)[0] ?? output, 600);
  const sentences = plain.split(/(?<=[.!?:])\s+/).map((part) => part.replace(/:$/, "").trim());
  const sentence =
    sentences.find((part) => part.length > 0 && !saysNothingForUser(part)) ?? sentences[0] ?? plain;
  const clean = sentence.replace(/[.]$/, "");
  return clean.length > max ? `${clean.slice(0, max - 1).trimEnd()}…` : clean;
}

// ── Coordinator metrics ─────────────────────────────────────────────────────

export const MTTR_DAYS = 14;
const DAY_MS = 86_400_000;

export function median(values: readonly number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[middle]! : (sorted[middle - 1]! + sorted[middle]!) / 2;
}

/** A resolved unit of work: when it opened and when it was resolved, in ms. */
export interface Resolution {
  openedAt: number;
  resolvedAt: number;
}

/**
 * Daily median time to resolution in hours, oldest day first, pooling every
 * kind of work (PRs, issues, worker threads). A day with nothing resolved is
 * null, so the sparkline leaves a gap instead of inventing a value.
 */
export function mttrSeries(
  resolutions: readonly Resolution[],
  now: number,
  days = MTTR_DAYS,
): Array<number | null> {
  const buckets: number[][] = Array.from({ length: days }, () => []);
  for (const { openedAt, resolvedAt } of resolutions) {
    if (resolvedAt < openedAt) continue;
    const age = Math.floor((now - resolvedAt) / DAY_MS);
    if (age < 0 || age >= days) continue;
    buckets[days - 1 - age]!.push((resolvedAt - openedAt) / 3_600_000);
  }
  return buckets.map((hours) => {
    const value = median(hours);
    return value === null ? null : Math.round(value * 100) / 100;
  });
}

/** How many worker threads ran at once, on average, over the window. */
export function workerConcurrency(
  spans: ReadonlyArray<{ startedAt: number; endedAt: number | null }>,
  now: number,
  days = MTTR_DAYS,
): number {
  const windowStart = now - days * DAY_MS;
  let busy = 0;
  for (const { startedAt, endedAt } of spans) {
    const start = Math.max(startedAt, windowStart);
    const end = Math.min(endedAt ?? now, now);
    if (end > start) busy += end - start;
  }
  return busy / (days * DAY_MS);
}

export interface BacklogEstimate {
  closedPerDay: number;
  drainDays: number | null;
  /** Worker threads needed to drain the open issues in a week, or null when unknown. */
  threadsForWeek: number | null;
}

export function backlogEstimate(
  openIssues: number,
  closedInWindow: number,
  concurrency: number,
  days = MTTR_DAYS,
): BacklogEstimate {
  const closedPerDay = closedInWindow / days;
  const drainDays = closedPerDay > 0 ? openIssues / closedPerDay : null;
  let threadsForWeek: number | null = null;
  if (openIssues === 0) threadsForWeek = 0;
  else if (concurrency >= 0.05 && closedPerDay > 0) {
    const perThreadPerDay = closedPerDay / concurrency;
    threadsForWeek = Math.max(1, Math.ceil(openIssues / (perThreadPerDay * 7)));
  }
  return {
    closedPerDay: Math.round(closedPerDay * 10) / 10,
    drainDays: drainDays === null ? null : Math.round(drainDays),
    threadsForWeek,
  };
}

export const coordinatorMetricsSchema = z.object({
  repo: z.string(),
  prOpen: z.number(),
  prDraft: z.number(),
  prFailing: z.number(),
  /** Drafts whose checks failed, which are in `prDraft` and `prFailing`. */
  prDraftFailing: z.number().nullable().default(null),
  /** Open ones, without drafts, whose checks passed. Null where that isn't known. */
  prPassing: z.number().nullable().default(null),
  /** Merged in the day before `computedAt`. Null where that isn't known. */
  prMergedLastDay: z.number().nullable().default(null),
  issuesOpen: z.number(),
  closedPerDay: z.number(),
  drainDays: z.number().nullable(),
  threadsForWeek: z.number().nullable(),
  mttr: z.array(z.number().nullable()),
  computedAt: z.number(),
});
export type CoordinatorMetrics = z.output<typeof coordinatorMetricsSchema>;

/** owner/name for a GitHub remote, or null for anything else. */
export function githubRepoFromRemote(remote: string | null | undefined): string | null {
  if (!remote) return null;
  const match = remote.trim().match(/github\.com[:/]([^/\s]+)\/([^/\s]+?)(?:\.git)?\/?$/i);
  return match ? `${match[1]}/${match[2]}` : null;
}

/** A coordinator at or under this many open issues, PRs and threads is shelved. */
export const QUIET_COORDINATOR_MAX = 5;

/** Open issues, open and draft PRs, and open threads of a coordinator's project. */
export function coordinatorLoad(row: {
  openThreads: number;
  metrics: { issuesOpen: number; prOpen: number; prDraft: number } | null;
}): number {
  const metrics = row.metrics;
  return (
    row.openThreads + (metrics === null ? 0 : metrics.issuesOpen + metrics.prOpen + metrics.prDraft)
  );
}

/**
 * How hard a coordinator's project is right now, for ordering the sidebar:
 * backlog (open issues, PRs and threads) blended with how slowly work
 * resolves (median of the last seven days' daily medians, in hours). Both on
 * a log scale, so a 10x larger backlog weighs as much as 10x slower work.
 */
export function coordinatorDifficulty(row: {
  openThreads: number;
  openQuestions?: number;
  threadStats?: { mttr: ReadonlyArray<number | null> } | undefined;
  metrics: {
    issuesOpen: number;
    prOpen: number;
    prDraft: number;
    mttr: ReadonlyArray<number | null>;
  } | null;
}): number {
  const backlog = coordinatorLoad(row);
  const recent = (row.metrics?.mttr ?? row.threadStats?.mttr ?? [])
    .slice(-7)
    .filter((hours): hours is number => hours !== null);
  const mttr = median(recent) ?? 0;
  return Math.log10(1 + backlog) + Math.log10(1 + mttr);
}
