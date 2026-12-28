// Topics and search suggestions. Reads once an hour what threads were asked to do, has the
// host entry find what they are about, and answers an app's search screen from that. What
// somebody types there is never logged.
import { randomUUID } from "node:crypto";
import {
  cliCommand,
  PluginCliError,
  type BbPluginApi,
  type ExperimentalHostClient,
} from "@get-bb/plugin-sdk";
import { z } from "zod";
import { createHaiku } from "./lib/claude-cli.ts";
import { isMachinePrompt } from "./lib/coordinator-classifier.ts";
import { listOpenThreads } from "./lib/coordinator-threads.ts";
import type { gitButlerHostContract } from "./lib/gitbutler-contract.ts";
import {
  describeTopics,
  readTopicNames,
  TOPICS_AT_ONCE,
  type TopicNamer,
} from "./lib/topic-names.ts";
import { sameGroup, suggest, withoutThread, type StoredTopic } from "./lib/topic-search.ts";
import { createTopicStore, type TopicName, type TopicThread } from "./lib/topic-store.ts";
import { TOPIC_TAG, TOPIC_THREADS, type Suggestion, type Topic } from "./lib/topics-contract.ts";
import type { InstructionFiles } from "./vendor/instructions/src/instructions.ts";

type Thread = Awaited<ReturnType<BbPluginApi["sdk"]["threads"]["list"]>>[number];

export interface TopicDeps {
  host: ExperimentalHostClient<typeof gitButlerHostContract>;
  database: ReturnType<BbPluginApi["storage"]["database"]>;
  /** Which of all open threads are coordinators. */
  coordinatorIds(open: readonly Thread[]): Promise<ReadonlySet<string>>;
  namer(): Promise<TopicNamer>;
  text: Pick<InstructionFiles, "read">;
  signal: AbortSignal;
}

const DAY_MS = 86_400_000;
const HOUR_MS = 3_600_000;
/** After a start without topics, when bb has got going. */
const FIRST_MS = 60_000;
const FIND_TIMEOUT_MS = 120_000;
const HAIKU_TIMEOUT_MS = 90_000;
/** Threads without news for longer than this are left out. */
const REACH_MS = 90 * DAY_MS;
/** How long the hours in which a thread worked count, and a little more. */
const HOURS_KEPT_MS = 36 * DAY_MS;
const NAMES_KEPT_MS = 30 * DAY_MS;
const THREAD_PAGE = 500;
const EVENT_PAGE = 100;
const LONGEST_BRIEF = 6_000;
const LONGEST_MESSAGE = 400;
const MOST_MESSAGES = 200;
/** What it takes for a topic to be called rising. */
const RISING = { rise: 1, threadsThisWeek: 3 } as const;

const requestSchema = z.object({
  initiator: z.string(),
  source: z.string().optional(),
  originPluginId: z.string().nullish(),
  input: z.array(
    z.object({ type: z.string(), text: z.string().optional(), visibility: z.string().optional() }),
  ),
});
/** A commit or a run in a message is mostly a script's report. */
const REPORT = /\b(?=[a-f]*\d)[0-9a-f]{7,40}\b|\b\d{8,}\b/u;

/** Adds one request to what is known of a thread. */
function addRequest(row: TopicThread, data: unknown, at: number, isFirst: boolean) {
  const hour = Math.floor(at / HOUR_MS);
  if (row.hours.at(-1) !== hour) row.hours.push(hour);
  const request = requestSchema.safeParse(data).data;
  if (request === undefined) return;
  const text = request.input
    .filter((part) => part.type === "text" && part.visibility !== "agent-only")
    .map((part) => part.text ?? "")
    .join("\n");
  if (isFirst) {
    row.brief = text.slice(0, LONGEST_BRIEF);
    return;
  }
  // Voice input is the one plugin that sends what a person said.
  const isDirect = (request.originPluginId ?? "audio") === "audio";
  const isTyped = request.initiator === "user" && request.source === "tell" && isDirect;
  if (!isTyped || isMachinePrompt(text) || REPORT.test(text)) return;
  row.typed.push({ at, text: text.slice(0, LONGEST_MESSAGE) });
}

const titleOf = (thread: Thread) => thread.title ?? thread.titleFallback ?? "";
/** Settled coordinators from before they were known here still have their name. */
const isNamedCoordinator = (thread: Thread) => /\bcoordinator\s*$/iu.test(titleOf(thread));

export function registerTopics(bb: BbPluginApi, deps: TopicDeps) {
  const store = createTopicStore(deps.database);
  /** Waits as long as something took, so that bb has at least half of the time for others. */
  const restAfter = (startedAt: number) =>
    new Promise((resolve) => setTimeout(resolve, performance.now() - startedAt));
  const ask = createHaiku({
    signal: deps.signal,
    timeoutMs: HAIKU_TIMEOUT_MS,
    onMissing: () => bb.log.warn("topics: Claude Code CLI not found; topics keep their own words"),
  });

  // ── Reading ───────────────────────────────────────────────────────────────
  /** The visible threads with news in the last three months, the latest first. */
  const listThreads = async (): Promise<{
    threads: Thread[];
    coordinators: ReadonlySet<string>;
  }> => {
    const since = Date.now() - REACH_MS;
    const open = await listOpenThreads(bb, deps.signal);
    const threads = [...open];
    for (let offset = 0; ; offset += THREAD_PAGE) {
      // The last settled ones come first.
      const page = await bb.sdk.threads.list({
        archived: true,
        offset,
        limit: THREAD_PAGE,
        signal: deps.signal,
      });
      threads.push(...page);
      const isLast = page.length < THREAD_PAGE || (page.at(-1)!.archivedAt ?? 0) < since;
      if (isLast || offset >= TOPIC_THREADS) break;
    }
    return {
      threads: threads
        .filter((thread) => thread.visibility === "visible" && thread.deletedAt === null)
        .filter((thread) => thread.latestAttentionAt > since)
        .sort((one, other) => other.latestAttentionAt - one.latestAttentionAt)
        .slice(0, TOPIC_THREADS),
      coordinators: await deps.coordinatorIds(open),
    };
  };

  /** What is known of a thread, with what it was asked since the last time. */
  const readThread = async (thread: Thread, known: TopicThread | undefined) => {
    const row: TopicThread = {
      threadId: thread.id,
      readSeq: known?.readSeq ?? 0,
      readAt: thread.latestAttentionAt,
      brief: known?.brief ?? "",
      typed: [...(known?.typed ?? [])],
      hours: [...(known?.hours ?? [])],
      isCoordinator: known?.isCoordinator ?? false,
    };
    for (;;) {
      const startedAt = performance.now();
      const events = await bb.sdk.threads.events.list({
        threadId: thread.id,
        types: ["client/turn/requested"],
        afterSeq: row.readSeq,
        order: "asc",
        limit: EVENT_PAGE,
        signal: deps.signal,
      });
      for (const { data, createdAt, seq } of events) {
        addRequest(row, data, createdAt, row.readSeq === 0);
        row.readSeq = seq;
      }
      await restAfter(startedAt);
      if (events.length < EVENT_PAGE || deps.signal.aborted) break;
    }
    const now = Date.now();
    row.hours = row.hours.filter((hour) => now - hour * HOUR_MS < HOURS_KEPT_MS);
    row.typed = row.typed.filter(({ at }) => now - at < REACH_MS).slice(-MOST_MESSAGES);
    return row;
  };

  /** Threads that were deleted while topics are being found. */
  let gone = new Set<string>();
  const update = async (
    thread: Thread,
    known: TopicThread | undefined,
    isCoordinator: boolean,
  ): Promise<TopicThread | undefined> => {
    const isCurrent = known?.readAt === thread.latestAttentionAt;
    if (isCurrent && known.isCoordinator === isCoordinator) return known;
    const read = isCurrent ? known : await readThread(thread, known);
    if (deps.signal.aborted || gone.has(thread.id)) return undefined;
    const row = { ...read, isCoordinator };
    store.writeThread(row);
    return row;
  };

  /** Brings what is known of these threads up to date, and forgets all others. */
  const readThreads = async (threads: readonly Thread[], coordinators: ReadonlySet<string>) => {
    const known = store.threads();
    const rows = new Map<string, TopicThread>();
    const failures: unknown[] = [];
    for (const thread of threads) {
      const before = known.get(thread.id);
      const isCoordinator =
        before?.isCoordinator || coordinators.has(thread.id) || isNamedCoordinator(thread);
      const row = await update(thread, before, isCoordinator).catch((error: unknown) => {
        failures.push(error);
        return before;
      });
      if (deps.signal.aborted) return rows;
      if (row !== undefined) rows.set(thread.id, row);
      known.delete(thread.id);
    }
    for (const id of known.keys()) store.forgetThread(id);
    if (failures.length > 0) {
      const message = `${failures.length} of ${threads.length} threads could not be read: ${String(failures[0])}`;
      if (rows.size === 0) throw new Error(message);
      bb.log.warn(`topics: ${message}`);
    }
    return rows;
  };

  // ── Finding ───────────────────────────────────────────────────────────────
  let findings = store.findings();
  /** The small model's names for the topics there are, by topic. */
  let names: ReadonlyMap<string, TopicName> = new Map();
  const matchNames = () => {
    const known = store.names();
    names = new Map(
      (findings?.topics ?? []).flatMap(({ id, threadIds }) => {
        const name = sameGroup(threadIds, known);
        return name === undefined ? [] : [[id, name] as const];
      }),
    );
  };
  matchNames();
  const tell = () => bb.rpc.experimental_invalidate([TOPIC_TAG]);

  /** The bb server's own machine, so that no text leaves it; null while it isn't connected. */
  const ownMachine = async (): Promise<string | null> => {
    const [{ primaryHostId }, hosts] = await Promise.all([
      bb.sdk.system.config(),
      bb.sdk.hosts.list(),
    ]);
    const own = hosts.find(({ id }) => id === primaryHostId);
    return own?.status === "connected" ? own.id : null;
  };

  const projectNames = async () => {
    const projects = await bb.sdk.projects.list({ includePersonal: true });
    return new Map(projects.map(({ id, name }) => [id, name]));
  };

  /** The projects of these threads, the one with the most first. */
  const projectsOf = (threadIds: readonly string[], projectOf: ReadonlyMap<string, string>) => {
    const counts = new Map<string, number>();
    for (const id of threadIds) {
      const project = projectOf.get(id)!;
      counts.set(project, (counts.get(project) ?? 0) + 1);
    }
    return [...counts].sort((one, other) => other[1] - one[1]).map(([id]) => id);
  };

  const find = async (threads: readonly Thread[], rows: ReadonlyMap<string, TopicThread>) => {
    const hostId = await ownMachine();
    if (hostId === null) throw new Error("the bb server's own machine isn't connected");
    const byProject = await projectNames();
    const read = threads.filter(({ id }) => rows.has(id));
    const now = Date.now();
    const found = await deps.host.call(
      "findTopics",
      {
        now,
        threads: read.map((thread) => {
          const { brief, typed, hours, isCoordinator } = rows.get(thread.id)!;
          return {
            id: thread.id,
            project: byProject.get(thread.projectId) ?? "",
            title: titleOf(thread),
            brief,
            typed,
            hours,
            createdAt: thread.createdAt,
            isCoordinator,
          };
        }),
      },
      { hostId, timeoutMs: FIND_TIMEOUT_MS, signal: deps.signal },
    );
    const before = findings?.topics ?? [];
    const projectOf = new Map(read.map(({ id, projectId }) => [id, projectId]));
    let next = {
      foundAt: now,
      threadIds: read.map(({ id }) => id),
      topics: found.topics.map((topic) => ({
        ...topic,
        id: sameGroup(topic.threadIds, before)?.id ?? `topic_${randomUUID().slice(0, 8)}`,
        projectIds: projectsOf(topic.threadIds, projectOf),
      })),
      phrases: found.phrases,
      words: found.words,
    };
    for (const id of gone) next = withoutThread(next, id);
    findings = next;
    store.writeFindings(next);
    matchNames();
    tell();
  };

  // ── Names ─────────────────────────────────────────────────────────────────
  /** Asks the small model once for topics that have no name of it yet, if that is turned on. */
  const nameTopics = async (threads: readonly Thread[]) => {
    if ((await deps.namer()) === "off" || findings === null) return;
    const unnamed = findings.topics.filter(({ id }) => !names.has(id)).slice(0, TOPICS_AT_ONCE);
    let given: TopicName[] = [];
    if (unnamed.length > 0) {
      const [titles, byProject] = [
        new Map(threads.map((thread) => [thread.id, titleOf(thread)])),
        await projectNames(),
      ];
      const topics = describeTopics(
        unnamed.map(({ threadIds, projectIds }) => ({
          threadIds,
          titles: threadIds.flatMap((id) => titles.get(id) ?? []),
          projects: projectIds.flatMap((id) => byProject.get(id) ?? []),
        })),
      );
      const answer = readTopicNames((await ask(deps.text.read("topic-names", { topics }))) ?? "");
      if (deps.signal.aborted) return;
      given = [...answer].flatMap(([index, name]) => {
        const topic = unnamed[index];
        return topic === undefined ? [] : [{ threadIds: topic.threadIds, ...name }];
      });
      if (given.length === 0) bb.log.warn("topics: Claude Code gave no names this time");
    }
    const now = Date.now();
    store.keepNames([...names.values(), ...given], now, now - NAMES_KEPT_MS);
    if (given.length === 0) return;
    matchNames();
    tell();
  };

  let working: Promise<void> | null = null;
  /** Reads what is new and finds the topics again; one at a time. */
  const refresh = (): Promise<void> => {
    working ??= (async () => {
      gone = new Set();
      try {
        const { threads, coordinators } = await listThreads();
        const rows = await readThreads(threads, coordinators);
        if (deps.signal.aborted) return;
        await find(threads, rows);
        await nameTopics(threads);
      } finally {
        working = null;
      }
    })();
    return working;
  };

  bb.events.on("thread.deleted", ({ thread }) => {
    gone.add(thread.id);
    store.forgetThread(thread.id);
    if (findings === null) return;
    const next = withoutThread(findings, thread.id);
    if (next === findings) return;
    findings = next;
    store.writeFindings(next);
    tell();
  });
  bb.background.schedule("topics", "53 * * * *", refresh);
  if (findings === null) {
    const first = setTimeout(() => {
      void refresh().catch((error: unknown) => {
        if (!deps.signal.aborted) bb.log.warn(`topics: none found yet: ${String(error)}`);
      });
    }, FIRST_MS);
    first.unref();
    deps.signal.addEventListener("abort", () => clearTimeout(first), { once: true });
  }

  // ── Answers ───────────────────────────────────────────────────────────────
  /** The topics as the setting wants them named, the ones that rise the most first. */
  const topicsToShow = async (isShown: (topic: StoredTopic) => boolean): Promise<Topic[]> => {
    const hasNamer = (await deps.namer()) !== "off";
    return (findings?.topics ?? []).filter(isShown).flatMap((topic) => {
      const given = hasNamer ? names.get(topic.id) : undefined;
      if (given?.isMixed) return [];
      const { id, name, phrase, threadIds, projectIds, threadsThisWeek, days } = topic;
      return [
        {
          id,
          name: given?.name ?? name,
          phrase,
          threadIds,
          projectIds,
          threadsThisWeek,
          days,
        },
      ];
    });
  };
  const isRising = ({ rise, threadsThisWeek }: StoredTopic) =>
    rise > RISING.rise && threadsThisWeek >= RISING.threadsThisWeek;

  const handlers = {
    async listTopics({ limit }: { limit: number }) {
      return {
        topics: (await topicsToShow(isRising)).slice(0, limit),
        foundAt: findings?.foundAt ?? null,
      };
    },
    async suggestSearch({ query, limit }: { query: string; limit: number }): Promise<{
      suggestions: Suggestion[];
    }> {
      const topics = await topicsToShow(() => true);
      return {
        suggestions: suggest({ topics, phrases: findings?.phrases ?? [] }, query, limit),
      };
    },
    async listWords() {
      return { words: findings?.words ?? [], foundAt: findings?.foundAt ?? null };
    },
  };

  const json = (value: unknown) => ({
    exitCode: 0,
    stdout: `${JSON.stringify(value, null, 2)}\n`,
  });
  const lines = (list: readonly string[]) => ({ exitCode: 0, stdout: `${list.join("\n")}\n` });
  const count = (threads: number) => `${threads} ${threads === 1 ? "thread" : "threads"}`;

  const commands = {
    topics: cliCommand({
      summary: "List the topics of your threads that rise this week.",
      options: {
        limit: { type: "integer", min: 1, max: 30, default: 8, description: "How many to list." },
        refresh: {
          type: "boolean",
          description:
            "Read what is new and find the topics again first. The first time takes minutes.",
        },
        json: { type: "boolean", description: "Print the whole answer as JSON." },
      },
      async run({ options }) {
        if (options.refresh) {
          await refresh().catch((error: unknown) => {
            throw new PluginCliError(`Topics could not be found: ${String(error)}`, {
              code: "not_found",
            });
          });
        }
        const answer = await handlers.listTopics({ limit: options.limit });
        if (options.json) return json(answer);
        if (answer.foundAt === null) {
          return lines(["No topics yet. They are found once an hour, or now with --refresh."]);
        }
        if (answer.topics.length === 0) return lines(["No topic rises this week."]);
        return lines(
          answer.topics.map(
            ({ name, threadIds, threadsThisWeek }) =>
              `${name}  (${count(threadIds.length)}, ${threadsThisWeek} this week)`,
          ),
        );
      },
    }),
    suggest: cliCommand({
      summary: "Complete the start of a search of your threads, as an app does while you type.",
      positionals: [{ name: "query", description: "The first letters.", required: true }],
      options: {
        limit: { type: "integer", min: 1, max: 20, default: 6, description: "How many to list." },
        json: { type: "boolean", description: "Print the whole answer as JSON." },
      },
      async run({ positionals, options }) {
        const answer = await handlers.suggestSearch({
          query: (positionals.query ?? "").slice(0, 200),
          limit: options.limit,
        });
        if (options.json) return json(answer);
        if (answer.suggestions.length === 0) return lines(["No suggestions."]);
        return lines(
          answer.suggestions.map(
            ({ text, threads, topic }) =>
              `${text}  (${topic === null ? "" : "topic, "}${count(threads)})`,
          ),
        );
      },
    }),
    words: cliCommand({
      summary: "List the words of your threads that an app's keyboard leaves as they are.",
      options: { json: { type: "boolean", description: "Print the whole answer as JSON." } },
      async run({ options }) {
        const answer = await handlers.listWords();
        if (options.json) return json(answer);
        return lines(answer.words.length === 0 ? ["No words yet."] : answer.words);
      },
    }),
  };

  return { handlers, commands };
}
