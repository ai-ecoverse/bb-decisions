// The history of the decision cards: records what the user is asked and what they say, reads
// back what happened before that was recorded, and prints it.
import { cliCommand, PluginCliError, type BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";
import { listOpenThreads } from "./lib/coordinator-threads.ts";
import {
  afterAction,
  afterPost,
  choiceOf,
  createDecisionHistory,
  HISTORY_MAX_AGE_MS,
  isInRange,
  minutesUntilAnswer,
  numbersOf,
  withPast,
  type DecisionNumbers,
  type HistoryItem,
  type HistoryRow,
  type ShownItem,
} from "./lib/decision-history.ts";
import {
  actionOfRequest,
  cardOfCall,
  pastItems,
  wasPosted,
  type PastAction,
  type PastCard,
} from "./lib/decision-past.ts";
import {
  DECISION_CARD_KEY,
  storedCardSchema,
  type CardAction,
  type CardItem,
  type StoredCard,
} from "./lib/decisions.ts";
import { CHECKED_OFF_KEY, FINISHED_ITEMS_KEY, readFinished } from "./lib/finished-items.ts";

type Thread = Awaited<ReturnType<BbPluginApi["sdk"]["threads"]["list"]>>[number];
type EventRow = Awaited<ReturnType<BbPluginApi["sdk"]["threads"]["events"]["list"]>>[number];
type EventType = EventRow["type"];

/** When the recording began, and when what was before it had been read back. */
const STATE_KEY = "decision-history:v1";
const stateSchema = z.object({ recordedFrom: z.number(), readBackAt: z.number().nullable() });

/** After a start, when bb has got going. */
const FIRST_MS = 45_000;
const EVENT_PAGE = 100;
/** Of a thread's calls and messages, the latest 10,000 each are read back. */
const MOST_PAGES = 100;
const THREAD_PAGE = 500;
const METADATA_PAGE = 200;
/** How long a command waits for the past to be read back. */
const PATIENCE_MS = 20_000;

export interface DecisionHistoryDeps {
  signal: AbortSignal;
  database: ReturnType<BbPluginApi["storage"]["database"]>;
  projects(needed: readonly string[]): Promise<ReadonlyMap<string, { name: string }>>;
  titleOf(thread: Pick<Thread, "title" | "titleFallback">): string;
}

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

export const KIND_NAMES: Readonly<Record<CardItem["kind"], string>> = {
  question: "question",
  next: "next step",
  loose: "loose end",
};

const OUTCOME_NAMES = {
  answered: "answered",
  run: "run",
  notNow: "not now",
  done: "done",
  handedBack: "handed back",
} as const;

export function registerDecisionHistory(bb: BbPluginApi, deps: DecisionHistoryDeps) {
  const store = createDecisionHistory(deps.database);

  const placeOf = async (threadId: string) => {
    try {
      const thread = await bb.sdk.threads.get({ threadId });
      const project = (await deps.projects([thread.projectId])).get(thread.projectId);
      return {
        threadId,
        threadTitle: deps.titleOf(thread),
        projectId: thread.projectId,
        projectName: project?.name ?? null,
      };
    } catch {
      return { threadId, threadTitle: null, projectId: null, projectName: null };
    }
  };

  /** What the history can't keep must never keep a card or an answer from the user. */
  const record = async (
    threadId: string,
    change: (rows: readonly HistoryItem[]) => HistoryItem[],
  ) => {
    try {
      const place = await placeOf(threadId);
      if (!deps.signal.aborted) store.update(place, change, Date.now());
    } catch (error) {
      bb.log.warn(`decision history: ${threadId} was not recorded: ${messageOf(error)}`);
    }
  };

  /** A card was put up in place of the one before. Null clears it. */
  const posted = (threadId: string, card: StoredCard | null) => {
    const at = Date.now();
    const open: ShownItem[] = card?.items.filter(({ state }) => state === "open") ?? [];
    return record(threadId, (rows) => afterPost(rows, open, at));
  };

  const acted = (threadId: string, item: CardItem, action: CardAction, postedAt: number) => {
    const at = Date.now();
    return record(threadId, (rows) => afterAction(rows, item, action, { at, postedAt }));
  };

  // ── Reading the past back ─────────────────────────────────────────────────
  const readState = async () => {
    const known = stateSchema.safeParse(await bb.storage.kv.get(STATE_KEY)).data;
    if (known !== undefined) return known;
    const state = { recordedFrom: Date.now(), readBackAt: null };
    await bb.storage.kv.set(STATE_KEY, state);
    return state;
  };

  const eventsOf = async (threadId: string, type: EventType, use: (event: EventRow) => void) => {
    let beforeSeq: number | undefined;
    for (let page = 0; page < MOST_PAGES; page++) {
      deps.signal.throwIfAborted();
      const events = await bb.sdk.threads.events.list({
        threadId,
        types: [type],
        order: "desc",
        limit: EVENT_PAGE,
        ...(beforeSeq === undefined ? {} : { beforeSeq }),
        signal: deps.signal,
      });
      for (const event of events) use(event);
      const last = events.at(-1);
      if (last === undefined || events.length < EVENT_PAGE) return;
      if (last.createdAt < Date.now() - HISTORY_MAX_AGE_MS) return;
      beforeSeq = last.seq;
    }
  };

  const wasRefused = async (threadId: string, callId: string, afterSeq: number) => {
    const ends = await bb.sdk.threads.events.list({
      threadId,
      types: ["item/completed"],
      order: "asc",
      limit: 20,
      afterSeq,
      signal: deps.signal,
    });
    return ends.some(({ data }) => wasPosted(data, callId) === false);
  };

  const readPast = async (threadId: string) => {
    const calls: Array<{ callId: string; seq: number; card: PastCard }> = [];
    const actions: PastAction[] = [];
    await eventsOf(threadId, "item/started", ({ seq, createdAt, data }) => {
      const call = cardOfCall(data);
      if (call !== null) {
        calls.push({ callId: call.callId, seq, card: { at: createdAt, items: call.items } });
      }
    });
    await eventsOf(threadId, "client/turn/requested", ({ createdAt, data }) => {
      const action = actionOfRequest(data, createdAt);
      if (action !== null) actions.push(action);
    });
    const cards: PastCard[] = [];
    for (const { callId, seq, card } of calls) {
      if (!(await wasRefused(threadId, callId, seq))) cards.push(card);
    }
    return { cards, actions };
  };

  const listThreads = async (archived: boolean) => {
    const threads: Thread[] = [];
    for (let offset = 0; !deps.signal.aborted; offset += THREAD_PAGE) {
      const page = await bb.sdk.threads.list({
        archived,
        includeHidden: true,
        offset,
        limit: THREAD_PAGE,
        signal: deps.signal,
      });
      threads.push(...page);
      if (page.length < THREAD_PAGE) break;
    }
    return threads;
  };

  /** The past of one thread that ever had something on a card, from what bb still has. */
  const readBackThread = async (
    thread: Thread,
    metadata: Readonly<Record<string, unknown>>,
    recordedFrom: number,
  ) => {
    const card = storedCardSchema.safeParse(metadata[DECISION_CARD_KEY]).data ?? null;
    const finished = readFinished(metadata, card, Date.now());
    const past = await readPast(thread.id).catch((error: unknown) => {
      deps.signal.throwIfAborted();
      // The card and the finished items are still worth something without it.
      bb.log.warn(`decision history: events of ${thread.id} failed: ${messageOf(error)}`);
      return { cards: [], actions: [] };
    });
    const items = pastItems({ ...past, finished, card }, recordedFrom);
    if (items.length === 0 || isPurged) return;
    // The metadata was read a while ago; the item may have been answered since.
    const place = await placeOf(thread.id);
    if (isPurged) return;
    store.update(place, (rows) => withPast(rows, items), Date.now());
    if (thread.archivedAt !== null) store.leave(thread.id, thread.archivedAt);
  };

  /** The user had it all deleted, so what is still being read stays out too. */
  let isPurged = false;
  const readBack = async () => {
    const { recordedFrom, readBackAt } = await readState();
    if (readBackAt !== null) return;
    const threads = [...(await listThreads(false)), ...(await listThreads(true))];
    const byId = new Map(threads.map((thread) => [thread.id, thread]));
    const ids = [...byId.keys()];
    for (let index = 0; index < ids.length; index += METADATA_PAGE) {
      const { threads: rows } = await bb.sdk.threads.experimental_listPluginMetadata({
        threadIds: ids.slice(index, index + METADATA_PAGE),
      });
      for (const { threadId, metadata } of rows) {
        deps.signal.throwIfAborted();
        const hadCard = [DECISION_CARD_KEY, FINISHED_ITEMS_KEY, CHECKED_OFF_KEY].some(
          (key) => metadata[key] !== undefined,
        );
        if (isPurged) return;
        if (!hadCard) continue;
        const startedAt = performance.now();
        await readBackThread(byId.get(threadId)!, metadata, recordedFrom);
        // As long as it took, so that bb has at least half of the time for others.
        await new Promise((resolve) => setTimeout(resolve, performance.now() - startedAt));
      }
    }
    await bb.storage.kv.set(STATE_KEY, { recordedFrom, readBackAt: Date.now() });
  };

  let readingBack: Promise<boolean> | null = null;
  /** Whether everything from before the recording is there. Reads it if it isn't yet. */
  const isComplete = (): Promise<boolean> => {
    readingBack ??= readBack().then(
      () => true,
      (error: unknown) => {
        readingBack = null;
        if (!deps.signal.aborted) {
          bb.log.warn(`decision history: reading back failed: ${messageOf(error)}`);
        }
        return false;
      },
    );
    return readingBack;
  };
  const isCompleteSoon = async () => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const patience = new Promise<boolean>((resolve) => {
      timer = setTimeout(() => resolve(false), PATIENCE_MS);
    });
    try {
      return await Promise.race([isComplete(), patience]);
    } finally {
      clearTimeout(timer);
    }
  };

  // Recording begins with the first start, and reading back when that is through.
  void readState().catch(() => undefined);
  const first = setTimeout(() => void isComplete(), FIRST_MS);
  first.unref?.();
  deps.signal.addEventListener("abort", () => clearTimeout(first), { once: true });

  // What is too old goes even if nobody asks for the history.
  bb.background.schedule("decision-history", "41 4 * * *", () => store.trim(Date.now()));

  const leave = ({ thread }: { thread: { id: string } }) => {
    try {
      store.leave(thread.id, Date.now());
    } catch (error) {
      bb.log.warn(`decision history: ${thread.id} was not closed: ${messageOf(error)}`);
    }
  };
  bb.events.on("thread.archived", leave);
  bb.events.on("thread.deleted", leave);

  /** Every item that is kept. A thread that was settled unseen has nothing open any more. */
  const readAll = async (): Promise<HistoryRow[]> => {
    const rows = store.all(Date.now());
    const waiting = rows.filter(({ outcome, goneAt }) => outcome === null && goneAt === null);
    if (waiting.length === 0) return rows;
    const open = new Set((await listOpenThreads(bb, deps.signal)).map(({ id }) => id));
    const left = new Set(waiting.map(({ threadId }) => threadId).filter((id) => !open.has(id)));
    if (left.size === 0) return rows;
    for (const threadId of left) store.leave(threadId, Date.now());
    return store.all(Date.now());
  };

  /** How many questions the user answered after `since`, without those about learned rules. */
  const countAnswered = (since: number): number =>
    store
      .all(Date.now())
      .filter(
        ({ kind, isOwn, outcome, answeredAt }) =>
          kind === "question" && !isOwn && outcome === "answered" && (answeredAt ?? 0) > since,
      ).length;

  // ── Printing ──────────────────────────────────────────────────────────────
  const day = /^\d{4}-\d{2}-\d{2}$/u;
  /** A day alone is all of it, by the clock of bb's server. */
  const timeOf = (value: string, option: "since" | "until"): number => {
    const time = day.test(value)
      ? new Date(`${value}T${option === "since" ? "00:00:00.000" : "23:59:59.999"}`).getTime()
      : Date.parse(value);
    if (Number.isNaN(time)) {
      throw new PluginCliError(
        `--${option} takes a day or a time, such as 2026-10-19 or 2026-10-19T08:00:00Z.`,
        { code: "invalid_time", exitCode: 2 },
      );
    }
    return time;
  };

  const rangeOf = (options: { since?: string | undefined; until?: string | undefined }) => {
    const since = options.since === undefined ? 0 : timeOf(options.since, "since");
    const until = options.until === undefined ? Date.now() : timeOf(options.until, "until");
    if (until < since) {
      throw new PluginCliError("--until is before --since.", {
        code: "invalid_time",
        exitCode: 2,
      });
    }
    return { since, until };
  };

  const iso = (time: number | null) => (time === null ? null : new Date(time).toISOString());
  const minute = (time: number) => new Date(time).toISOString().slice(0, 16).replace("T", " ");
  const lengthOf = (minutes: number) => {
    if (minutes < 60) return `${minutes} min`;
    return minutes < 2_880 ? `${Math.round(minutes / 60)} h` : `${Math.round(minutes / 1_440)} d`;
  };

  const asJson = (row: HistoryRow) => ({
    thread: { id: row.threadId, title: row.threadTitle },
    project: { id: row.projectId, name: row.projectName },
    kind: row.kind,
    text: row.text,
    options: row.options,
    recommended: row.recommended,
    shownAt: iso(row.shownAt),
    outcome: row.outcome ?? "none",
    choice: choiceOf(row),
    answer: row.answer,
    answeredAt: iso(row.answeredAt),
    minutesUntilAnswer: minutesUntilAnswer(row),
    isOpen: row.outcome === null && row.goneAt === null,
    isAboutLearnedRules: row.isOwn,
  });

  const describeOutcome = (row: HistoryRow): string => {
    if (row.outcome === null) {
      return row.goneAt === null
        ? "no answer yet, neither a yes nor a no"
        : "no answer, neither a yes nor a no; it's off the card";
    }
    const choice = choiceOf(row);
    const took =
      choice === null || row.recommended === null
        ? ""
        : {
            recommended: " (took the recommendation)",
            other: " (not the recommendation)",
            ownWords: " (own words)",
          }[choice];
    const minutes = minutesUntilAnswer(row);
    const answer = row.answer === null ? "" : `: ${row.answer}`;
    return `${OUTCOME_NAMES[row.outcome]}${took}${minutes === null ? "" : ` after ${lengthOf(minutes)}`}${answer}`;
  };

  const describe = (row: HistoryRow): string[] => [
    `${minute(row.answeredAt ?? row.shownAt)} · ${KIND_NAMES[row.kind]} · ${row.projectName ?? "unknown project"} · ${row.threadTitle ?? "unknown thread"} (${row.threadId})${row.isOwn ? " · about the learned rules" : ""}`,
    `  ${row.text.replaceAll("\n", " ")}`,
    ...(row.options.length === 0
      ? []
      : [
          `  Options: ${row.options
            .map((option) => (option === row.recommended ? `${option} (recommended)` : option))
            .join(" | ")}`,
        ]),
    `  → ${describeOutcome(row)}`,
  ];

  const describeNumbers = (label: string, numbers: DecisionNumbers): string => {
    const { withRecommendation: advised, answered, withoutAnswer, share } = numbers;
    const took =
      share === null
        ? "no answer to a question with a recommendation"
        : `took the recommendation ${numbers.tookRecommendation} of ${advised} times (${Math.round(share * 100)}%), another option ${numbers.tookOtherOption}, own words ${numbers.ownWords}`;
    return `${label}: ${took}. ${answered - advised} answered without a recommendation, ${withoutAnswer} without an answer.`;
  };

  const RANGE = {
    since: { type: "string", description: "From this day or time on, such as 2026-10-19." },
    until: { type: "string", description: "Up to this day or time. A day counts as a whole." },
  } as const;

  const commands = {
    history: cliCommand({
      summary:
        "List what agents asked you on decision cards and what you said, and how often you took the recommendation.",
      description:
        "An item with an answer belongs to the time of its answer, any other to all the time it waited. Without an answer it is neither a yes nor a no. Times are in UTC; a day alone goes by the clock of bb's server. It keeps 400 days and at most 20,000 items, also of deleted threads. `bb decisions history purge` deletes them.",
      options: {
        ...RANGE,
        kind: {
          type: "enum",
          values: ["question", "next", "loose"],
          description: "Only questions, next steps or loose ends.",
        },
        json: { type: "boolean", description: "Print it as JSON." },
      },
      async run({ options }) {
        const { since, until } = rangeOf(options);
        const isWhole = await isCompleteSoon();
        const rows = await readAll();
        const inRange = rows.filter((row) => isInRange(row, since, until));
        const items = inRange
          .filter(({ kind }) => options.kind === undefined || kind === options.kind)
          .sort((a, b) => (a.answeredAt ?? a.shownAt) - (b.answeredAt ?? b.shownAt));
        const earlier = rows.filter(
          (row) => (row.answeredAt ?? row.shownAt) < since && !isInRange(row, since, until),
        );
        const numbers = { range: numbersOf(inRange), before: numbersOf(earlier) };
        const stderr = isWhole
          ? ""
          : "Older cards are still being read, so some may be missing. Try again in a minute.\n";
        if (options.json) {
          const history = {
            since: options.since === undefined ? null : iso(since),
            until: iso(until),
            isComplete: isWhole,
            numbers,
            items: items.map(asJson),
          };
          return { exitCode: 0, stdout: `${JSON.stringify(history, null, 2)}\n`, stderr };
        }
        const lines = [
          ...(items.length === 0 ? ["Nothing on a decision card in that time."] : []),
          ...items.flatMap(describe),
          "",
          describeNumbers(options.since === undefined ? "Overall" : "In this time", numbers.range),
          ...(options.since === undefined ? [] : [describeNumbers("Before", numbers.before)]),
        ];
        return { exitCode: 0, stdout: `${lines.join("\n")}\n`, stderr };
      },
    }),
    "history purge": cliCommand({
      summary: "Delete what is kept of your decisions, all of it or that of a time.",
      options: {
        ...RANGE,
        yes: { type: "boolean", description: "Delete it. Without this it only counts." },
      },
      async run({ options }) {
        const { since, until } = rangeOf(options);
        const isAll = options.since === undefined && options.until === undefined;
        // A part of it can only be told from the rest when all of it is there.
        if (!isAll && !(await isCompleteSoon())) {
          throw new PluginCliError(
            "Nothing was deleted: older cards are still being read. Try again in a minute, or delete all of it.",
            { code: "not_complete" },
          );
        }
        const ids = store
          .all(Date.now())
          .filter((row) => isInRange(row, since, until))
          .map(({ id }) => id!);
        const count = `${ids.length} item${ids.length === 1 ? "" : "s"}`;
        if (!options.yes) {
          return {
            exitCode: 0,
            stdout: `This would delete ${count} for good. Add --yes to do it.\n`,
          };
        }
        if (isAll) {
          // Otherwise it would be read back from the threads.
          isPurged = true;
          const state = await readState();
          await bb.storage.kv.set(STATE_KEY, {
            ...state,
            readBackAt: state.readBackAt ?? Date.now(),
          });
        }
        store.remove(ids);
        return { exitCode: 0, stdout: `Deleted ${count}.\n` };
      },
    }),
  };

  return { commands, posted, acted, countAnswered, isComplete, isCompleteSoon };
}
