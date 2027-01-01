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
  withMissing,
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

const STATE_KEY = "decision-history:v1";
/**
 * How the past is read back. 1 left out the threads that have nothing stored about cards,
 * so what was read that way is read once more.
 */
const READ_BACK_METHOD = 2;
/** To be read once more, as the user asked for. */
const READ_AGAIN = 0;
const stateSchema = z.object({
  /** When the recording began. */
  recordedFrom: z.number(),
  /** When what was before it had been read back. */
  readBackAt: z.number().nullable(),
  readBackMethod: z.number().default(1),
  /** What the user deleted, so that it doesn't come back from the threads. */
  purged: z.array(z.object({ since: z.number(), until: z.number() })).default([]),
});
type State = z.output<typeof stateSchema>;

/** After a start, when bb has got going. */
const FIRST_MS = 45_000;
const EVENT_PAGE = 100;
/** Of a thread's calls and messages, the latest 10,000 each are read back. */
const MOST_PAGES = 100;
/** Of the calls of a thread that has nothing stored about cards, this much is looked at first. */
const FIRST_LOOK_PAGES = 1;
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
  let state: State | null = null;
  const readState = async (): Promise<State> => {
    if (state !== null) return state;
    const known = stateSchema.safeParse(await bb.storage.kv.get(STATE_KEY)).data;
    if (state !== null) return state;
    state = known ?? {
      recordedFrom: Date.now(),
      readBackAt: null,
      readBackMethod: READ_BACK_METHOD,
      purged: [],
    };
    if (known === undefined) await bb.storage.kv.set(STATE_KEY, state);
    // Nobody noted then what was deleted, so where something may have been, only the user can
    // have it all read once more.
    else if (known.readBackAt !== null && known.readBackMethod === 1 && store.mayHaveDeleted()) {
      await changeState({ readBackMethod: READ_BACK_METHOD });
    }
    return state;
  };
  /** Only once it has been read. */
  const changeState = async (change: Partial<State>) => {
    state = { ...state!, ...change };
    await bb.storage.kv.set(STATE_KEY, state);
  };
  const isRead = ({ readBackAt, readBackMethod }: State) =>
    readBackAt !== null && readBackMethod === READ_BACK_METHOD;

  /**
   * The newest events of a thread first, until `use` has seen enough and says so. What is
   * older than the thread was copied from the one that it was forked from, which has it too.
   */
  const eventsOf = async (
    thread: Thread,
    type: EventType,
    use: (event: EventRow) => boolean | void,
    pages = MOST_PAGES,
  ) => {
    const since = Math.max(thread.createdAt, Date.now() - HISTORY_MAX_AGE_MS);
    let beforeSeq: number | undefined;
    for (let page = 0; page < pages; page++) {
      deps.signal.throwIfAborted();
      const events = await bb.sdk.threads.events.list({
        threadId: thread.id,
        types: [type],
        order: "desc",
        limit: EVENT_PAGE,
        ...(beforeSeq === undefined ? {} : { beforeSeq }),
        signal: deps.signal,
      });
      for (const event of events) if (event.createdAt >= since && use(event)) return;
      const last = events.at(-1);
      if (last === undefined || events.length < EVENT_PAGE || last.createdAt < since) return;
      beforeSeq = last.seq;
    }
  };

  /**
   * Whether a thread that has nothing stored about cards seems to have had one. It lost that
   * when its card was cleared before finished items were remembered, or has it under the id
   * that the plugin had before. bb can't search for a tool, so this looks for an answer in
   * the messages, which are few, and for a card in the latest calls.
   */
  const seemsToHaveHadCard = async (thread: Thread) => {
    let isFound = false;
    const lookFor = (isIt: (event: EventRow) => boolean) => (event: EventRow) => {
      isFound = isIt(event);
      return isFound;
    };
    await eventsOf(
      thread,
      "client/turn/requested",
      lookFor(({ data, createdAt }) => actionOfRequest(data, createdAt) !== null),
    );
    if (isFound) return true;
    await eventsOf(
      thread,
      "item/started",
      lookFor(({ data }) => cardOfCall(data) !== null),
      FIRST_LOOK_PAGES,
    );
    return isFound;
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

  const readPast = async (thread: Thread) => {
    const calls: Array<{ callId: string; seq: number; card: PastCard }> = [];
    const actions: PastAction[] = [];
    await eventsOf(thread, "item/started", ({ seq, createdAt, data }) => {
      const call = cardOfCall(data);
      if (call !== null) {
        calls.push({ callId: call.callId, seq, card: { at: createdAt, items: call.items } });
      }
    });
    await eventsOf(thread, "client/turn/requested", ({ createdAt, data }) => {
      const action = actionOfRequest(data, createdAt);
      if (action !== null) actions.push(action);
    });
    const cards: PastCard[] = [];
    for (const { callId, seq, card } of calls) {
      if (!(await wasRefused(thread.id, callId, seq))) cards.push(card);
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

  const isPurged = (item: HistoryItem) =>
    state!.purged.some(({ since, until }) => isInRange(item, since, until));

  /** What the current reading did so far. */
  let progress = { threads: 0, seen: 0, added: 0, failed: 0 };
  const noteFailure = (thread: Thread, error: unknown) => {
    deps.signal.throwIfAborted();
    progress.failed++;
    bb.log.warn(`decision history: reading back ${thread.id} failed: ${messageOf(error)}`);
  };

  /** The past of one thread from what bb still has. `metadata` is null without any of a card. */
  const readBackThread = async (
    thread: Thread,
    metadata: Readonly<Record<string, unknown>> | null,
    { recordedFrom, readBackAt }: State,
  ) => {
    const card = storedCardSchema.safeParse(metadata?.[DECISION_CARD_KEY]).data ?? null;
    const finished = metadata === null ? [] : readFinished(metadata, card, Date.now());
    const past = await readPast(thread).catch((error: unknown) => {
      noteFailure(thread, error);
      // The card and the finished items are still worth something without it.
      return { cards: [], actions: [] };
    });
    // Then a message only reads like an answer.
    if (metadata === null && past.cards.length === 0) return;
    const items = pastItems({ ...past, finished, card }, recordedFrom);
    if (items.length === 0) return;
    if (metadata === null && thread.archivedAt === null) {
      // Its card is gone, and nobody knows since when.
      for (const item of items) if (item.outcome === null) item.goneAt ??= item.lastShownAt;
    }
    // The metadata was read a while ago; the item may have been answered since.
    const place = await placeOf(thread.id);
    const kept = items.filter(
      (item) => !isPurged({ ...item, goneAt: item.goneAt ?? thread.archivedAt }),
    );
    store.update(
      place,
      (rows) => {
        const next = readBackAt === null ? withPast(rows, kept) : withMissing(rows, kept);
        progress.added += next.length - rows.length;
        return next;
      },
      Date.now(),
    );
    if (thread.archivedAt !== null) store.leave(thread.id, thread.archivedAt);
  };

  /** Reads a thread back if it had a card. */
  const lookThrough = async (
    thread: Thread,
    metadata: Readonly<Record<string, unknown>> | undefined,
    before: State,
  ) => {
    const stored = [DECISION_CARD_KEY, FINISHED_ITEMS_KEY, CHECKED_OFF_KEY].some(
      (key) => metadata?.[key] !== undefined,
    )
      ? metadata!
      : null;
    if (stored === null && thread.updatedAt < Date.now() - HISTORY_MAX_AGE_MS) return;
    const startedAt = performance.now();
    try {
      if (stored !== null || (await seemsToHaveHadCard(thread))) {
        await readBackThread(thread, stored, before);
      }
    } catch (error) {
      noteFailure(thread, error);
    }
    // As long as it took, so that bb has at least half of the time for others.
    await new Promise((resolve) => setTimeout(resolve, performance.now() - startedAt));
  };

  /** All of a thread that is newer than the recording was recorded. */
  const listOldThreads = async ({ recordedFrom }: State) => {
    const threads = [...(await listThreads(false)), ...(await listThreads(true))];
    const byId = new Map(threads.map((thread) => [thread.id, thread]));
    return [...byId.values()].filter(({ createdAt }) => createdAt < recordedFrom);
  };

  const describeProgress = () => {
    const { threads, seen, added, failed } = progress;
    const failures = failed === 0 ? "" : ` ${failed} could not be read; bb's log says why.`;
    return `looked through ${seen} of ${threads} threads and added ${added} item${added === 1 ? "" : "s"}.${failures}`;
  };

  const readBack = async () => {
    const before = await readState();
    if (isRead(before)) return;
    progress = { threads: 0, seen: 0, added: 0, failed: 0 };
    const threads = await listOldThreads(before);
    progress.threads = threads.length;
    for (let index = 0; index < threads.length; index += METADATA_PAGE) {
      const page = threads.slice(index, index + METADATA_PAGE);
      const { threads: rows } = await bb.sdk.threads.experimental_listPluginMetadata({
        threadIds: page.map(({ id }) => id),
      });
      // A thread with nothing stored has no row.
      const stored = new Map(rows.map(({ threadId, metadata }) => [threadId, metadata]));
      for (const thread of page) {
        deps.signal.throwIfAborted();
        // All of it was deleted meanwhile.
        if (isRead(await readState())) return;
        await lookThrough(thread, stored.get(thread.id), before);
        progress.seen++;
      }
    }
    await changeState({ readBackAt: Date.now(), readBackMethod: READ_BACK_METHOD });
    bb.log.info(`decision history: ${describeProgress()}`);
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
  const readAgain = async () => {
    if (isRead(await readState())) {
      readingBack = null;
      // Kept, so that it goes on after a restart.
      await changeState({ readBackMethod: READ_AGAIN });
    }
    return isCompleteSoon();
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
    "history reread": cliCommand({
      summary: "Read older cards from the threads once more, and add what is missing.",
      description:
        "What is kept already stays as it is. What you purged with this version or a later one stays out. After 20 seconds it goes on in the background, and until it's through `bb decisions history` says that some may be missing.",
      options: {},
      async run() {
        const isWhole = await readAgain();
        const stdout = isWhole
          ? `Done: ${describeProgress()}\n`
          : `Still reading, and it goes on in the background: ${describeProgress()}\n`;
        return { exitCode: 0, stdout };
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
        // Otherwise it would be read back from the threads.
        const { purged, readBackAt } = await readState();
        await changeState({
          purged: [...purged, { since, until }],
          ...(isAll && {
            readBackAt: readBackAt ?? Date.now(),
            readBackMethod: READ_BACK_METHOD,
          }),
        });
        store.remove(ids);
        return { exitCode: 0, stdout: `Deleted ${count}.\n` };
      },
    }),
  };

  return { commands, posted, acted, countAnswered, isComplete, isCompleteSoon };
}
