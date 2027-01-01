/**
 * Every item of the decision cards and what the user did about it, kept in the plugin's
 * database, so that it's still there when bb deletes the thread.
 *
 * What changes is worked out on the rows of one thread, so that the past can be replayed
 * from a thread's events in the same way as it's recorded while it happens.
 */
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";
import type { CardAction, CardItem } from "./decisions.ts";
import { clip, sameWording } from "./finished-items.ts";
import { withoutSecrets } from "./redact.ts";

type Database = ReturnType<BbPluginApi["storage"]["database"]>;

const DAY_MS = 86_400_000;
export const HISTORY_MAX_AGE_MS = 400 * DAY_MS;
export const HISTORY_MAX_ITEMS = 20_000;
const LONGEST_TEXT = 300;
const LONGEST_ANSWER = 500;
const LONGEST_NAME = 200;
/** An item that comes back later than this is asked anew, also in the same words. */
const SAME_ITEM_MS = DAY_MS;

export const decisionHistoryMigrations = [
  `CREATE TABLE IF NOT EXISTS decision_history (
     id            INTEGER PRIMARY KEY AUTOINCREMENT,
     thread_id     TEXT NOT NULL,
     thread_title  TEXT,
     project_id    TEXT,
     project_name  TEXT,
     kind          TEXT NOT NULL,
     text          TEXT NOT NULL,
     options       TEXT,
     recommended   TEXT,
     shown_at      INTEGER NOT NULL,
     last_shown_at INTEGER NOT NULL,
     gone_at       INTEGER,
     outcome       TEXT,
     answer        TEXT,
     answered_at   INTEGER,
     is_own        INTEGER NOT NULL,
     changed_at    INTEGER NOT NULL
   )`,
  `CREATE INDEX IF NOT EXISTS decision_history_thread ON decision_history (thread_id)`,
  `CREATE INDEX IF NOT EXISTS decision_history_changed ON decision_history (changed_at)`,
];

export const OUTCOMES = ["answered", "run", "notNow", "done", "handedBack"] as const;
export type Outcome = (typeof OUTCOMES)[number];

/** Whose decision it was. Kept with each item, since the thread may be gone. */
export interface DecisionPlace {
  threadId: string;
  threadTitle: string | null;
  projectId: string | null;
  projectName: string | null;
}

export interface HistoryItem {
  /** Missing until it's stored. */
  id?: number;
  kind: CardItem["kind"];
  text: string;
  options: string[];
  recommended: string | null;
  /** The same as `answeredAt` if nobody knows when it was asked. */
  shownAt: number;
  /** When it was last on a card that was posted. */
  lastShownAt: number;
  /** When it left the card without an answer. */
  goneAt: number | null;
  /** Null as long as the user did nothing about it, which is neither a yes nor a no. */
  outcome: Outcome | null;
  /** The option that was picked, or the user's own words. */
  answer: string | null;
  answeredAt: number | null;
  /** The weekly review asks this itself, so it says nothing about the agents' work. */
  isOwn: boolean;
  /** Its place, once it's stored. */
  threadTitle?: string | null;
  projectId?: string | null;
  projectName?: string | null;
}

export type HistoryRow = HistoryItem & DecisionPlace;

/** What the history needs of a card's item. */
export type ShownItem = Pick<CardItem, "kind" | "text" | "options" | "recommended" | "learned">;

const keptText = (text: string) => clip(withoutSecrets(text), LONGEST_TEXT);

const isSame = (row: HistoryItem, item: Pick<ShownItem, "kind" | "text">) =>
  row.kind === item.kind && sameWording(row.text, keptText(item.text));

/** The place of the latest item for which this is so, or -1. */
export function lastPlace(
  rows: readonly HistoryItem[],
  isIt: (row: HistoryItem) => boolean,
): number {
  for (let place = rows.length - 1; place >= 0; place--) if (isIt(rows[place]!)) return place;
  return -1;
}

function shownItem(item: ShownItem, at: number): HistoryItem {
  return {
    kind: item.kind,
    text: keptText(item.text),
    // The answer goes the same way, so it still equals the option it was.
    options: (item.options ?? []).map(withoutSecrets),
    recommended: item.recommended === undefined ? null : withoutSecrets(item.recommended),
    shownAt: at,
    lastShownAt: at,
    goneAt: null,
    outcome: null,
    answer: null,
    answeredAt: null,
    isOwn: item.learned !== undefined,
  };
}

/**
 * A card was posted with these open items. One that waited already stays the same item,
 * and what waited and isn't listed any more is gone. One that was answered before is a
 * new item: the agent asks again.
 */
export function afterPost(
  rows: readonly HistoryItem[],
  items: readonly ShownItem[],
  at: number,
): HistoryItem[] {
  const left = [...items];
  const next = rows.map((row) => {
    if (row.outcome !== null || at - (row.goneAt ?? at) > SAME_ITEM_MS) return row;
    const index = left.findIndex((item) => isSame(row, item));
    if (index < 0) return row.goneAt === null ? { ...row, goneAt: at } : row;
    const [item] = left.splice(index, 1);
    const { options, recommended } = shownItem(item!, at);
    return { ...row, options, recommended, lastShownAt: at, goneAt: null };
  });
  return [...next, ...left.map((item) => shownItem(item, at))];
}

const OUTCOME_OF: Partial<Record<CardAction["kind"], Outcome>> = {
  answer: "answered",
  run: "run",
  notNow: "notNow",
  done: "done",
  handBack: "handedBack",
};

/** The user did something about an item of a card that was posted at `postedAt`. */
export function afterAction(
  rows: readonly HistoryItem[],
  item: ShownItem,
  action: CardAction,
  { at, postedAt }: { at: number; postedAt: number },
): HistoryItem[] {
  if (action.kind === "reopen") {
    const index = lastPlace(rows, (row) => row.outcome === "done" && isSame(row, item));
    return rows.map((row, place) =>
      place === index ? { ...row, outcome: null, answer: null, answeredAt: null } : row,
    );
  }
  const outcome = OUTCOME_OF[action.kind];
  // Putting an item off is no answer.
  if (outcome === undefined) return [...rows];
  const words =
    action.kind === "answer" ? action.answer : "words" in action ? action.words : undefined;
  const answered = {
    outcome,
    answer: words === undefined ? null : clip(withoutSecrets(words), LONGEST_ANSWER),
    answeredAt: at,
    goneAt: null,
  };
  const index = lastPlace(rows, (row) => row.outcome === null && isSame(row, item));
  return index < 0
    ? [...rows, { ...shownItem(item, Math.min(postedAt, at)), ...answered }]
    : rows.map((row, place) => (place === index ? { ...row, ...answered } : row));
}

/**
 * Adds what was read back from a thread's past to what was recorded since. An item in both
 * is one: it was still open when the recording began.
 */
export function withPast(
  rows: readonly HistoryItem[],
  past: readonly HistoryItem[],
): HistoryItem[] {
  const next = [...rows];
  for (const item of past) {
    const index = next.findIndex(
      (row) =>
        isSame(row, item) &&
        (item.outcome === null && item.goneAt === null
          ? row.shownAt >= item.shownAt
          : row.outcome === item.outcome &&
            (row.answeredAt ?? row.goneAt) === (item.answeredAt ?? item.goneAt)),
    );
    if (index < 0) next.push(item);
    else {
      const row = next[index]!;
      next[index] = { ...row, shownAt: Math.min(row.shownAt, item.shownAt) };
    }
  }
  return next;
}

/** What a thread stored about an item and the event of it are this far apart at most. */
const SAME_TIME_MS = 60_000;

/** Until when an item was there to answer. */
const endOf = ({ answeredAt, goneAt }: HistoryItem) => answeredAt ?? goneAt ?? Infinity;

/** How far apart two items in the same words ended, or null if they can't be the same. */
function apart(row: HistoryItem, item: HistoryItem): number | null {
  const isIt =
    isSame(row, item) &&
    row.shownAt <= endOf(item) + SAME_TIME_MS &&
    item.shownAt <= endOf(row) + SAME_TIME_MS;
  if (!isIt) return null;
  return endOf(row) === endOf(item) ? 0 : Math.abs(endOf(row) - endOf(item));
}

/**
 * Adds what is missing when a thread's past is read once more, and leaves everything else
 * as it is. A thread asks for a thing once at a time, so the same words at the same time
 * are an item that is there already, also if the thread has forgotten its answer since.
 * Each stored item is one of the past, the closest: a thing can be asked again at once.
 */
export function withMissing(
  rows: readonly HistoryItem[],
  past: readonly HistoryItem[],
): HistoryItem[] {
  const pairs = past
    .flatMap((item) => rows.map((row) => ({ item, row, distance: apart(row, item) })))
    .filter(({ distance }) => distance !== null)
    .sort((one, other) => (one.distance === other.distance ? 0 : one.distance! - other.distance!));
  const paired = new Set<HistoryItem>();
  for (const { item, row } of pairs) {
    if (!paired.has(item) && !paired.has(row)) paired.add(item).add(row);
  }
  return [...rows, ...past.filter((item) => !paired.has(item))];
}

// ── What the answers say ────────────────────────────────────────────────────

/**
 * How a question with a recommendation was answered: with that, with another option or in
 * own words. An option with words after it, as the queue sends it, counts as the option.
 */
export type Choice = "recommended" | "other" | "ownWords";

export function choiceOf(
  item: Pick<HistoryItem, "kind" | "outcome" | "answer" | "options" | "recommended">,
): Choice | null {
  if (item.kind !== "question" || item.outcome !== "answered" || item.answer === null) return null;
  const answer = item.answer.trim();
  const picked = item.options.find(
    (option) => answer === option || answer.startsWith(`${option}: `),
  );
  if (picked === undefined) return "ownWords";
  return picked === item.recommended ? "recommended" : "other";
}

export interface DecisionNumbers {
  questions: number;
  /** Neither a yes nor a no. */
  withoutAnswer: number;
  answered: number;
  /** Of the answered ones. The next three add up to it. */
  withRecommendation: number;
  tookRecommendation: number;
  tookOtherOption: number;
  ownWords: number;
  /** `tookRecommendation` as a share of `withRecommendation`, 0 to 1. Null without any. */
  share: number | null;
}

/** How often the user took the recommendation. What the weekly review asks doesn't count. */
export function numbersOf(items: readonly HistoryItem[]): DecisionNumbers {
  const questions = items.filter(({ kind, isOwn }) => kind === "question" && !isOwn);
  const answered = questions.filter(({ outcome }) => outcome !== null);
  const advised = answered.filter(({ recommended }) => recommended !== null);
  const count = (choice: Choice) => advised.filter((item) => choiceOf(item) === choice).length;
  const took = count("recommended");
  return {
    questions: questions.length,
    withoutAnswer: questions.length - answered.length,
    answered: answered.length,
    withRecommendation: advised.length,
    tookRecommendation: took,
    tookOtherOption: count("other"),
    ownWords: count("ownWords"),
    share: advised.length === 0 ? null : Math.round((took / advised.length) * 100) / 100,
  };
}

/** An answered item belongs to the time of its answer, any other to all the time it waited. */
export const isInRange = (item: HistoryItem, since: number, until: number): boolean =>
  item.answeredAt === null
    ? item.shownAt <= until && (item.goneAt ?? Infinity) >= since
    : item.answeredAt >= since && item.answeredAt <= until;

/** How long the user took. Null without an answer, or if nobody knows when it was asked. */
export const minutesUntilAnswer = ({ shownAt, answeredAt }: HistoryItem): number | null =>
  answeredAt === null || answeredAt === shownAt
    ? null
    : Math.max(0, Math.round((answeredAt - shownAt) / 60_000));

// ── The table ───────────────────────────────────────────────────────────────

interface DbRow {
  id: number;
  thread_id: string;
  thread_title: string | null;
  project_id: string | null;
  project_name: string | null;
  kind: string;
  text: string;
  options: string | null;
  recommended: string | null;
  shown_at: number;
  last_shown_at: number;
  gone_at: number | null;
  outcome: string | null;
  answer: string | null;
  answered_at: number | null;
  is_own: number;
}

const optionsSchema = z.array(z.string());

const fromDb = (row: DbRow): HistoryRow & { id: number } => ({
  id: row.id,
  threadId: row.thread_id,
  threadTitle: row.thread_title,
  projectId: row.project_id,
  projectName: row.project_name,
  kind: row.kind as CardItem["kind"],
  text: row.text,
  options: row.options === null ? [] : optionsSchema.parse(JSON.parse(row.options)),
  recommended: row.recommended,
  shownAt: row.shown_at,
  lastShownAt: row.last_shown_at,
  goneAt: row.gone_at,
  outcome: row.outcome as Outcome | null,
  answer: row.answer,
  answeredAt: row.answered_at,
  isOwn: row.is_own === 1,
});

const name = (value: string | null) =>
  value === null ? null : clip(withoutSecrets(value), LONGEST_NAME);

export function createDecisionHistory(db: Database) {
  const save = db.prepare(
    `INSERT OR REPLACE INTO decision_history
       (id, thread_id, thread_title, project_id, project_name, kind, text, options, recommended,
        shown_at, last_shown_at, gone_at, outcome, answer, answered_at, is_own, changed_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  const ofThread = (threadId: string): HistoryItem[] =>
    (
      db
        .prepare(`SELECT * FROM decision_history WHERE thread_id = ? ORDER BY id`)
        .all(threadId) as DbRow[]
    ).map(fromDb);

  /** The oldest go first, those over the limit and those that are too old. */
  const trim = (now: number) => {
    db.prepare(`DELETE FROM decision_history WHERE changed_at < ?`).run(now - HISTORY_MAX_AGE_MS);
    db.prepare(
      `DELETE FROM decision_history WHERE id IN (
         SELECT id FROM decision_history ORDER BY changed_at DESC, id DESC LIMIT -1 OFFSET ?)`,
    ).run(HISTORY_MAX_ITEMS);
  };

  return {
    ofThread,
    trim,
    /** Has `change` work on a thread's items and stores those that it made or changed. */
    update(
      place: DecisionPlace,
      change: (rows: readonly HistoryItem[]) => HistoryItem[],
      now: number,
    ) {
      const rows = ofThread(place.threadId);
      const known = new Set(rows);
      db.transaction(() => {
        for (const row of change(rows)) {
          if (known.has(row)) continue;
          save.run(
            row.id ?? null,
            place.threadId,
            name(place.threadTitle ?? row.threadTitle ?? null),
            place.projectId ?? row.projectId ?? null,
            name(place.projectName ?? row.projectName ?? null),
            row.kind,
            row.text,
            row.options.length === 0 ? null : JSON.stringify(row.options),
            row.recommended,
            row.shownAt,
            row.lastShownAt,
            row.goneAt,
            row.outcome,
            row.answer,
            row.answeredAt,
            row.isOwn ? 1 : 0,
            row.answeredAt ?? row.lastShownAt,
          );
        }
        trim(now);
      })();
    },
    /** What is too old goes before it's read, also when no card was posted since. */
    all(now: number): HistoryRow[] {
      trim(now);
      return (db.prepare(`SELECT * FROM decision_history`).all() as DbRow[]).map(fromDb);
    },
    /**
     * Whether something may have been deleted. Ids are given once, one after the other, so
     * they tell. An empty history doesn't: it may have been deleted before it had anything.
     */
    mayHaveDeleted(): boolean {
      const { count, last } = db
        .prepare(
          `SELECT (SELECT COUNT(*) FROM decision_history) AS count,
                  (SELECT seq FROM sqlite_sequence WHERE name = 'decision_history') AS last`,
        )
        .get() as { count: number; last: number | null };
      return count === 0 || (last ?? 0) > count;
    },
    /** A thread that is archived or deleted asks nothing any more. */
    leave(threadId: string, at: number) {
      db.prepare(
        `UPDATE decision_history SET gone_at = ?
         WHERE thread_id = ? AND outcome IS NULL AND gone_at IS NULL`,
      ).run(at, threadId);
    },
    remove(ids: readonly number[]) {
      const one = db.prepare(`DELETE FROM decision_history WHERE id = ?`);
      db.transaction(() => {
        for (const id of ids) one.run(id);
      })();
    },
  };
}
export type DecisionHistory = ReturnType<typeof createDecisionHistory>;
