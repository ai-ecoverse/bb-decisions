/**
 * Reads the decision cards of a thread from before the history was kept: from the calls of
 * the tool, the messages that the user's answers became, and what the thread still has
 * stored about finished items.
 */
import { z } from "zod";
import {
  afterAction,
  afterPost,
  lastPlace,
  type HistoryItem,
  type ShownItem,
} from "./decision-history.ts";
import { POST_DECISION_CARD_TOOL, type CardAction, type StoredCard } from "./decisions.ts";
import { sameWording, type FinishedItem } from "./finished-items.ts";
import { plainWords } from "./links.ts";

/** An answer that a message and the thread's own memory have a while apart is one. */
const SAME_ANSWER_MS = 86_400_000;
/** The card a thread still has is the one that was posted at about that time. */
const SAME_CARD_MS = 60_000;

export interface PastCard {
  at: number;
  items: ShownItem[];
}

const texts = z.array(z.string()).optional().catch(undefined);
/** Looser than the tool's own, since the tool took other fields before. */
const callSchema = z.object({
  summary: z.string(),
  questions: z
    .array(
      z.object({
        question: z.string(),
        options: texts,
        recommended: z.string().optional().catch(undefined),
      }),
    )
    .optional()
    .catch(undefined),
  nextSteps: texts,
  looseEnds: texts,
  relistLooseEnds: texts,
});

const toolItemSchema = z.object({
  item: z.object({
    id: z.string(),
    tool: z.string(),
    arguments: z.unknown(),
    status: z.string().optional(),
    result: z.unknown().optional(),
  }),
});

/** The card a call of the tool was to post, or null for any other event. */
export function cardOfCall(data: unknown): { callId: string; items: ShownItem[] } | null {
  const call = toolItemSchema.safeParse(data).data?.item;
  if (call === undefined || !call.tool.includes(POST_DECISION_CARD_TOOL)) return null;
  let input = call.arguments;
  if (typeof input === "string") {
    try {
      input = JSON.parse(input);
    } catch {
      return null;
    }
  }
  // Some providers wrap them once more.
  const inner = (input as { arguments?: unknown } | null)?.arguments;
  const card = callSchema.safeParse(input).data ?? callSchema.safeParse(inner).data;
  if (card === undefined) return null;
  const item = (kind: ShownItem["kind"]) => (text: string) => ({ kind, text: plainWords(text) });
  return {
    callId: call.id,
    items: [
      ...(card.questions ?? []).map(({ question, options = [], recommended = "" }) =>
        Object.assign(
          { kind: "question" as const, text: plainWords(question), options },
          options.includes(recommended) ? { recommended } : {},
        ),
      ),
      ...(card.nextSteps ?? []).map(item("next")),
      ...[...(card.looseEnds ?? []), ...(card.relistLooseEnds ?? [])].map(item("loose")),
    ],
  };
}

/** Whether the call with this end put its card up: one that was refused says why instead. */
export function wasPosted(data: unknown, callId: string): boolean | null {
  const call = toolItemSchema.safeParse(data).data?.item;
  if (call === undefined || call.id !== callId) return null;
  if (call.status !== undefined && call.status !== "completed") return false;
  return /\bPosted\b|\bCleared\b/u.test(JSON.stringify(call.result ?? null));
}

const requestSchema = z.object({
  initiator: z.literal("user"),
  input: z.array(z.object({ type: z.string(), text: z.string().optional() })),
});

const OPENINGS: ReadonlyArray<[string, CardAction]> = [
  ["Go ahead: ", { kind: "run" }],
  ["Not now, leave this until I ask for it: ", { kind: "notNow" }],
  ["Not done after all: ", { kind: "reopen" }],
  ["Done: ", { kind: "done" }],
  ["Please take care of this: ", { kind: "handBack" }],
];

export interface PastAction {
  at: number;
  /** The item, in the words it was asked in. */
  text: string;
  action: CardAction;
}

/** The answer to a card that a message to the thread was, in the words of `applyCardAction`. */
export function actionOfMessage(text: string): Omit<PastAction, "at"> | null {
  const [, asked, answer] = /^Answer to “([\s\S]*?)”: ([\s\S]+)$/u.exec(text) ?? [];
  if (asked !== undefined) return { text: asked, action: { kind: "answer", answer: answer! } };
  for (const [opening, action] of OPENINGS) {
    if (text.startsWith(opening)) return { text: text.slice(opening.length), action };
  }
  const [, quote, said, words] =
    /^((?:>.*\n)+)\n(Done|Please take care of this): ([\s\S]+)$/u.exec(text) ?? [];
  if (quote === undefined) return null;
  return {
    text: plainWords(quote.replace(/^> ?/gmu, "").trim()),
    action: { kind: said === "Done" ? "done" : "handBack", words: words! },
  };
}

export function actionOfRequest(data: unknown, at: number): PastAction | null {
  const request = requestSchema.safeParse(data).data;
  const text = request?.input.find((part) => part.type === "text")?.text;
  const found = text === undefined ? null : actionOfMessage(text);
  return found === null ? null : { at, ...found };
}

const KIND_OF: Partial<Record<CardAction["kind"], ShownItem["kind"]>> = {
  answer: "question",
  run: "next",
  notNow: "next",
};

const actionOfFinished = ({ kind, state, answer }: FinishedItem): CardAction => {
  if (state === "answered") return { kind: "answer", answer: answer ?? "" };
  if (state === "sent") return { kind: "run" };
  if (state === "done") return { kind: "done" };
  return { kind: kind === "next" ? "notNow" : "handBack" };
};

/** The items of a thread's cards until `until`, from which on they are recorded. */
export function pastItems(
  past: {
    cards: readonly PastCard[];
    actions: readonly PastAction[];
    finished: readonly FinishedItem[];
    card: StoredCard | null;
  },
  until: number,
): HistoryItem[] {
  const { card } = past;
  const isMissing =
    card !== null && !past.cards.some(({ at }) => Math.abs(at - card.postedAt) < SAME_CARD_MS);
  const steps = [
    ...past.cards,
    ...(isMissing ? [{ at: card.postedAt, items: card.items }] : []),
    ...past.actions,
  ]
    .filter(({ at }) => at < until)
    .sort((one, other) => one.at - other.at);
  let rows: HistoryItem[] = [];
  const act = ({ at, text, action }: PastAction, kind?: ShownItem["kind"]) => {
    const asked =
      rows[lastPlace(rows, (row) => row.outcome === null && sameWording(row.text, text))];
    const item = { kind: kind ?? asked?.kind ?? KIND_OF[action.kind] ?? ("loose" as const), text };
    // Without its card nobody knows when it was asked.
    rows = afterAction(rows, item, action, { at, postedAt: at });
  };
  for (const step of steps) {
    if ("items" in step) rows = afterPost(rows, step.items, step.at);
    else act(step);
  }
  // Checking a loose end off sends nothing, and a message may be gone.
  for (const item of [...past.finished].reverse()) {
    const isKnown = rows.some(
      (row) =>
        row.answeredAt !== null &&
        Math.abs(row.answeredAt - item.at) < SAME_ANSWER_MS &&
        sameWording(row.text, item.text),
    );
    if (item.at < until && !isKnown) {
      act({ at: item.at, text: item.text, action: actionOfFinished(item) }, item.kind);
    }
  }
  return rows;
}
