/**
 * Decisions: the homepage inbox of threads that need the user, and the
 * coordinator metrics the sidebar draws on long-lived threads.
 *
 * Pure helpers only. The server module (decisions-server.ts) reads bb and
 * GitHub; the browser reads the RPC answers. Both share these shapes.
 */
import { z } from "zod";

/** Plugin metadata key holding a thread's decision card. */
export const DECISION_CARD_KEY = "decisionCard";
/** Plugin metadata key holding the loose ends the user checked off, across cards. */
export const CHECKED_OFF_KEY = "checkedOffLooseEnds";
/** Plugin metadata key holding a coordinator's status headline. */
export const COORDINATOR_STATUS_KEY = "coordinatorStatus";
export const POST_DECISION_CARD_TOOL = "post_decision_card";
export const SET_COORDINATOR_STATUS_TOOL = "set_coordinator_status";

const text = (max: number) => z.string().trim().min(1).max(max);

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
  const extension = path.split(/[?#]/)[0]!.split(".").pop()?.toLowerCase() ?? "";
  return IMAGE_TYPES[extension] ?? null;
}

const imageRefSchema = z
  .string()
  .trim()
  .min(1)
  .max(2048)
  .refine(
    (ref) =>
      isImageUrl(ref) ||
      ((ref.startsWith("/") || /^[a-z]:[\\/]/i.test(ref)) && imageTypeOf(ref) !== null),
    {
      message:
        "Each image is an https URL or an absolute path to a png, jpg, gif, webp, avif or svg file.",
    },
  );

export const decisionCardInputSchema = z.strictObject({
  summary: text(600).describe(
    "One or two sentences on what happened and why the user is needed. Plain text.",
  ),
  questions: z
    .array(
      z
        .strictObject({
          question: text(300).describe("The decision, phrased as a question."),
          options: z
            .array(text(60))
            .min(2)
            .max(4)
            .optional()
            .describe("2 to 4 short answers. The user can always type their own."),
          recommended: text(60)
            .optional()
            .describe("The option you would pick; must equal one of `options`."),
          images: z
            .array(imageRefSchema)
            .min(2)
            .max(4)
            .optional()
            .describe(
              "One image per option, in the same order as `options`: an absolute file path on this thread's machine (png, jpg, gif, webp or svg) or an http(s) URL. The options then show as a gallery of images.",
            ),
        })
        .refine(
          (question) =>
            question.images === undefined || question.images.length === question.options?.length,
          {
            message:
              "`images` needs `options`, with exactly one image per option, in the same order.",
          },
        ),
    )
    .max(4)
    .optional()
    .describe("Choices only the user can make."),
  nextSteps: z
    .array(text(200))
    .max(5)
    .optional()
    .describe(
      "Work you will start only after the user's go-ahead: costly, risky, irreversible, or out of scope. Not work you will do anyway.",
    ),
  looseEnds: z
    .array(text(200))
    .max(6)
    .optional()
    .describe(
      "Things only the user can do or must knowingly accept, starting with what they do. Not your own follow-ups or anything waiting on CI or other threads.",
    ),
  relistLooseEnds: z
    .array(text(200))
    .max(6)
    .optional()
    .describe(
      "Loose ends the user already checked off that must really be done again. Each is listed as open; leave it out of `looseEnds`.",
    ),
});
export type DecisionCardInput = z.output<typeof decisionCardInputSchema>;

export const coordinatorStatusInputSchema = z.strictObject({
  headline: text(120).describe(
    "The project's state in one short line, such as 'Queue 2744 when green'. No trailing period.",
  ),
});

export const cardItemSchema = z.object({
  id: z.string(),
  kind: z.enum(["question", "next", "loose"]),
  text: z.string(),
  options: z.array(z.string()).optional(),
  recommended: z.string().optional(),
  /** One image per option, for a gallery: URLs or file paths on the thread's machine. */
  images: z.array(z.string()).optional(),
  state: z.enum(["open", "answered", "sent", "done", "handedBack"]),
  answer: z.string().optional(),
});
export type CardItem = z.output<typeof cardItemSchema>;

export const storedCardSchema = z.object({
  version: z.literal(1),
  postedAt: z.number(),
  summary: z.string(),
  items: z.array(cardItemSchema),
});
export type StoredCard = z.output<typeof storedCardSchema>;

export const storedStatusSchema = z.object({ headline: z.string(), updatedAt: z.number() });

/** A card from the tool's input; ids are stable positions within the card. */
export function cardFromInput(input: DecisionCardInput, postedAt: number): StoredCard {
  const items: CardItem[] = [];
  input.questions?.forEach((question, index) => {
    const options = question.options;
    const recommended =
      question.recommended !== undefined && options?.includes(question.recommended)
        ? question.recommended
        : undefined;
    items.push({
      id: `q${index}`,
      kind: "question",
      text: question.question,
      ...(options ? { options } : {}),
      ...(recommended ? { recommended } : {}),
      ...(question.images ? { images: question.images } : {}),
      state: "open",
    });
  });
  input.nextSteps?.forEach((step, index) =>
    items.push({ id: `n${index}`, kind: "next", text: step, state: "open" }),
  );
  input.looseEnds?.forEach((end, index) =>
    items.push({ id: `l${index}`, kind: "loose", text: end, state: "open" }),
  );
  return { version: 1, postedAt, summary: input.summary, items };
}

// ── Checked-off loose ends ──────────────────────────────────────────────────
// Kept apart from the card, so replacing or clearing the card does not forget
// what the user already did.

export const CHECKED_OFF_MAX_AGE_MS = 30 * 86_400_000;
export const CHECKED_OFF_MAX_ITEMS = 40;

const checkedOffItemSchema = z.object({
  text: z.string(),
  at: z.number(),
  /** The agent has been told, in the reply to an earlier post. */
  told: z.boolean(),
});
export type CheckedOffItem = z.output<typeof checkedOffItemSchema>;
const checkedOffSchema = z.array(checkedOffItemSchema);

const FILLER = new Set(["a", "an", "the", "please"]);
/** With one of these, the same words in another order can mean something else. */
const ORDERED =
  /^(?:and|or|to|from|into|over|before|after|then|not|without|instead|than|with|on|by|if|but)$/;
/** Added detail with one of these asks for more work, or for the same work again. */
const MORE_WORK =
  /^(?:again|new|newer|another|also|then|plus|second|additional|too|failed|reverted|back)$/;

function wordsOf(value: string): string[] {
  const words = value
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[‘’]/g, "'")
    .match(/[\p{L}\p{N}]+(?:[.\-/_'][\p{L}\p{N}]+)*[+#]*/gu);
  return (words ?? []).filter((word) => !FILLER.has(word));
}

interface Instruction {
  /** The words of what to do, without the place and the detail. */
  action: string[];
  /** Where to click, from "Open X and click …" or "… in X". */
  place: string;
  clicks: boolean;
  /** Explanation in parentheses, after a dash, or after "because" and the like. */
  detail: string[];
}

function readInstruction(value: string): Instruction {
  const detail: string[] = [];
  // One word, as in "(staging)", names a target rather than explaining.
  const setAside = (_match: string, part: string) => {
    const words = wordsOf(part);
    if (words.length < 2) return ` ${part} `;
    detail.push(...words);
    return " ";
  };
  const core = value
    .replace(/\(([^()]*)(?:\)|$)/g, setAside)
    .replace(/(?:\s[-–]{1,2}\s|\s*—\s*)(.+)$/s, setAside)
    .replace(
      /(?:[,;:.]\s+(?=(?:because|since|so|it|it's|this|which|still|security|to)\b)|\s(?=because\b))(.+)$/is,
      setAside,
    );
  const placeOf = (part: string) =>
    wordsOf(part)
      .filter((word) => word !== "app")
      .join(" ");
  const opened =
    /^\W*(?:please\s+)?(?:open|launch|go to|in)\s+(.+?)(?:\s*[,:]|,?\s+and|,?\s+then)\s+click\s+(.+)$/is.exec(
      core,
    );
  if (opened !== null) {
    return { action: wordsOf(opened[2]!), place: placeOf(opened[1]!), clicks: true, detail };
  }
  const clicks = /\bclick\b/i.test(core);
  const action = core.replace(/\bclick\b/i, " ");
  const inside = /^(.+)\sin\s+(\S+(?:\s+\S+){0,2})\s*$/is.exec(action);
  return inside === null
    ? { action: wordsOf(action), place: "", clicks, detail }
    : { action: wordsOf(inside[1]!), place: placeOf(inside[2]!), clicks, detail };
}

const sameWording = (a: string, b: string) =>
  a.trim() === b.trim() || (wordsOf(a).length > 0 && wordsOf(a).join(" ") === wordsOf(b).join(" "));

function sameAction(a: readonly string[], b: readonly string[]): boolean {
  if (a.length === 0 || a.length !== b.length) return false;
  if (a.join(" ") === b.join(" ")) return true;
  return (
    !a.some((word) => ORDERED.test(word)) && [...a].sort().join(" ") === [...b].sort().join(" ")
  );
}

/** Two wordings of one instruction, whatever detail each adds. */
function sameInstruction(a: Instruction, b: Instruction): boolean {
  if (!sameAction(a.action, b.action)) return false;
  if (a.place === b.place) return true;
  // "Click Update for git" may leave out the app, but "Click Update" is too vague.
  const placed = a.place === "" ? b : a;
  return (a.place === "" || b.place === "") && placed.clicks && a.action.length > 1;
}

/** The PR and issue numbers a text names. */
const refsOf = (value: string) =>
  [
    ...new Set(
      Array.from(
        value.matchAll(/#(\d+)|\b(?:pr|pull|issue)s?[\s/]+(\d+)/gi),
        (match) => match[1] ?? match[2],
      ),
    ),
  ]
    .sort()
    .join(" ");

const hasDigit = (word: string) => /\d/.test(word);

/** The posted detail explains the checked-off item; it does not change what to do. */
function sameDetail(checked: readonly string[], posted: readonly string[]): boolean {
  const added = posted.filter((word) => !checked.includes(word));
  if (added.some((word) => MORE_WORK.test(word))) return false;
  if (checked.length === 0 || added.length === 0) return true;
  if (posted.length === 0) return true;
  if (checked.some(hasDigit) && added.some(hasDigit)) return false;
  // Both explain, in different words: only a shared id such as a CVE settles it.
  return (
    checked.every((word) => posted.includes(word)) ||
    posted.some((word) => /^[a-z]+-\d/.test(word) && checked.includes(word))
  );
}

/**
 * Whether a posted loose end is one the user already checked off, reworded.
 * When in doubt it is not: hiding real work is worse than repeating an item.
 */
export function isCheckedOff(checked: string, posted: string): boolean {
  if (sameWording(checked, posted)) return true;
  if (refsOf(checked) !== refsOf(posted)) return false;
  const before = readInstruction(checked);
  const now = readInstruction(posted);
  return sameInstruction(before, now) && sameDetail(before.detail, now.detail);
}

/** Newest first, without items that are too old or too many. */
function trimCheckedOff(items: readonly CheckedOffItem[], now: number): CheckedOffItem[] {
  return items
    .filter((item) => item.at > now - CHECKED_OFF_MAX_AGE_MS)
    .sort((a, b) => b.at - a.at)
    .slice(0, CHECKED_OFF_MAX_ITEMS);
}

/** The stored memory; a thread without one starts from what its card has checked off. */
export function readCheckedOff(
  stored: unknown,
  card: StoredCard | null,
  now: number,
): CheckedOffItem[] {
  const parsed = checkedOffSchema.safeParse(stored);
  if (parsed.success) return trimCheckedOff(parsed.data, now);
  const done = card?.items.filter((item) => item.kind === "loose" && item.state === "done") ?? [];
  return trimCheckedOff(
    done.map((item) => ({ text: item.text, at: card!.postedAt, told: false })),
    now,
  );
}

export function rememberCheckedOff(
  items: readonly CheckedOffItem[],
  text: string,
  now: number,
): CheckedOffItem[] {
  const others = items.filter((item) => !sameWording(item.text, text));
  return trimCheckedOff([{ text, at: now, told: false }, ...others], now);
}

/** Drop every wording of an instruction, so none of them checks it off again. */
export function forgetCheckedOff(items: readonly CheckedOffItem[], text: string): CheckedOffItem[] {
  const target = readInstruction(text);
  return items.filter(
    (item) => !sameWording(item.text, text) && !sameInstruction(readInstruction(item.text), target),
  );
}

export interface PostedCard {
  card: StoredCard;
  /** The memory to store with the card. */
  checkedOff: CheckedOffItem[];
  /** What the user checked off since the agent last posted. */
  news: string[];
  /** Posted loose ends that start checked off, with the item each one matched. */
  matches: Array<{ posted: string; checked: string }>;
}

/** A new card, with the loose ends the user already checked off kept checked off. */
export function postCard(
  input: DecisionCardInput,
  checkedOff: readonly CheckedOffItem[],
  now: number,
): PostedCard {
  const relisted = input.relistLooseEnds ?? [];
  const listed = input.looseEnds ?? [];
  const added = relisted.filter((end) => !listed.some((other) => isCheckedOff(end, other)));
  const card = cardFromInput({ ...input, looseEnds: [...listed, ...added] }, now);
  const kept = relisted.reduce(forgetCheckedOff, [...checkedOff]);
  const matches: PostedCard["matches"] = [];
  for (const item of card.items) {
    if (item.kind !== "loose" || added.includes(item.text)) continue;
    const match = kept.find((candidate) => isCheckedOff(candidate.text, item.text));
    if (match === undefined) continue;
    item.state = "done";
    matches.push({ posted: item.text, checked: match.text });
  }
  return {
    card,
    checkedOff: kept.map((item) => ({ ...item, told: true })),
    news: kept.filter((item) => !item.told).map((item) => item.text),
    matches,
  };
}

export function openItemCount(card: StoredCard): number {
  return card.items.filter((item) => item.state === "open").length;
}

export type CardAction =
  | { kind: "answer"; answer: string }
  | { kind: "run" }
  | { kind: "handBack" }
  | { kind: "done" }
  | { kind: "reopen" };

/**
 * Apply a user action to one card item. Returns the new card and the message
 * to send the agent, or null when the action only records state.
 */
export function applyCardAction(
  card: StoredCard,
  itemId: string,
  action: CardAction,
): { card: StoredCard; message: string | null } | null {
  const item = card.items.find((candidate) => candidate.id === itemId);
  if (item === undefined) return null;
  let next: CardItem;
  let message: string | null = null;
  switch (action.kind) {
    case "answer":
      if (item.kind !== "question") return null;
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
      message = `Please take care of this: ${item.text}`;
      break;
    case "done":
      if (item.kind !== "loose") return null;
      next = { ...item, state: "done" };
      break;
    case "reopen":
      if (item.kind !== "loose" || item.state !== "done") return null;
      next = { ...item, state: "open" };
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
