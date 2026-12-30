// The rules of DoubbleVision's Up next (apps/vision in trieloff/bb), so that a widget says
// what the app says. Its tests read a copy of test/up-next-cases.json: change them together.
import type { AutomationRow } from "./automations.ts";
import type { ThreadLifecycleRow } from "./lifecycle.ts";
import { UP_NEXT_LIMITS, UP_NEXT_TITLE, type UpNext } from "./up-next-contract.ts";

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
/** How long nothing but a command counts as work. After that it's a server or a watcher. */
const COMMAND_MS = 30 * MINUTE_MS;
/** An automation this soon after a snooze is why the thread wakes. */
const SAME_WAKE_MS = 6 * MINUTE_MS;
const AT_WORK: ReadonlySet<string> = new Set(["active", "starting", "stopping", "provisioning"]);

/** What bb says of a thread, as far as it matters here. */
export interface UpNextThread {
  id: string;
  projectId: string;
  title: string | null;
  titleFallback: string | null;
  parentThreadId: string | null;
  originKind: string | null;
  runtime: { displayStatus: string };
  activity?:
    | {
        activeWorkflowCount: number;
        activeBackgroundAgentCount: number;
        activeBackgroundCommandCount: number;
        activePlanModeCount: number;
      }
    | undefined;
  hasPendingInteraction: boolean;
  pinnedAt: number | null;
  lastReadAt: number | null;
  latestAttentionAt: number;
  statusChangedAt?: number | null | undefined;
  updatedAt: number;
}

export interface UpNextSources<T extends UpNextThread> {
  /** Those that are open and visible. */
  threads: readonly T[];
  snoozeRow(threadId: string): Pick<ThreadLifecycleRow, "snoozedUntil" | "snoozedAt"> | undefined;
  /** Null if they couldn't be read. */
  automations: readonly AutomationRow[] | null;
  coordinators: ReadonlySet<string>;
  projectName(projectId: string): string | undefined;
  /** What a thread is called that isn't among `threads`, such as an archived one. */
  otherTitle?: ((threadId: string) => string | undefined) | undefined;
  /** Null for a thread without a colour. */
  hueOf(threadId: string): number | null;
  /** What belongs to the coordinator that is asked about; all without one. */
  isWanted?: ((thread: T) => boolean) | undefined;
  isWantedProject?: ((projectId: string | undefined) => boolean) | undefined;
  now: number;
}

const isUnread = (thread: UpNextThread) => thread.latestAttentionAt > (thread.lastReadAt ?? 0);

export function isAtWork(thread: UpNextThread, now: number): boolean {
  if (thread.hasPendingInteraction) return false;
  const { displayStatus } = thread.runtime;
  if (displayStatus === "error" && isUnread(thread)) return false;
  if (AT_WORK.has(displayStatus)) return true;
  const { activity } = thread;
  if (activity === undefined) return false;
  if (
    activity.activeWorkflowCount > 0 ||
    activity.activeBackgroundAgentCount > 0 ||
    activity.activePlanModeCount > 0
  ) {
    return true;
  }
  if (activity.activeBackgroundCommandCount === 0) return false;
  // It began before the thread came to rest.
  return thread.statusChangedAt == null || now < thread.statusChangedAt + COMMAND_MS;
}

/**
 * Lindy: what has gone on for a while will go on for about as long again. In steps as coarse
 * as the guess; null for what has only begun.
 */
export function expectedEnd(since: number, now: number): number | null {
  const past = now - since;
  if (past < 3 * MINUTE_MS) return null;
  const step = past < HOUR_MS ? 5 * MINUTE_MS : past < 4 * HOUR_MS ? 15 * MINUTE_MS : HOUR_MS;
  return Math.round((now + past) / step) * step;
}

const short = (words: string) => {
  const letters = [...words];
  return letters.length > UP_NEXT_TITLE
    ? `${letters.slice(0, UP_NEXT_TITLE - 1).join("")}…`
    : words;
};

export const wholeTitle = (thread: Pick<UpNextThread, "title" | "titleFallback">) => {
  const title = thread.title?.trim() || thread.titleFallback?.trim() || "Untitled thread";
  return title.replace(/\s+[Cc]oordinator$/u, "") || title;
};

const MENTION =
  /(?:\b(thread|project)\s+)?(?:@(?:thread|project):)?\b(thr|proj)_[a-z0-9]+\b(?:#msg=\d+)?/giu;

/** Names in the place of ids, as nobody knows a thread by its id. */
function withNames(words: string, nameOf: (id: string) => string | undefined): string {
  return words.replace(MENTION, (all: string, before: string | undefined, prefix: string) => {
    const id = /(?:thr|proj)_[a-z0-9]+/iu.exec(all)![0];
    const name = nameOf(id);
    const kind = prefix.toLowerCase() === "thr" ? "thread" : "project";
    if (name !== undefined) return before === undefined ? name : `${before} ${name}`;
    // "The thread thr_…" has said so already.
    return before?.toLowerCase() === kind ? before : [before, kind].filter(Boolean).join(" ");
  });
}

const iso = (time: number) => new Date(time).toISOString();

const byTime = (one: { at: number; id: string }, other: { at: number; id: string }) =>
  one.at - other.at || (one.id < other.id ? -1 : 1);

/** Finds the first of a thread's family, as far up as `goesOn` lets. */
function headFinder<T extends UpNextThread>(byId: ReadonlyMap<string, T>) {
  const parentOf = (thread: T) =>
    thread.originKind === "fork" || thread.parentThreadId === null
      ? undefined
      : byId.get(thread.parentThreadId);
  return (thread: T, goesOn: (parent: T) => boolean = () => true): T => {
    const seen = new Set([thread.id]);
    let head = thread;
    for (;;) {
      const parent = parentOf(head);
      if (parent === undefined || seen.has(parent.id) || !goesOn(parent)) return head;
      seen.add(parent.id);
      head = parent;
    }
  };
}
type HeadOf<T> = (thread: T, goesOn?: (parent: T) => boolean) => T;

/** Until when each thread sleeps. One that works, asks or got news since is back early. */
function sleepersOf<T extends UpNextThread>(
  { threads, snoozeRow, now }: UpNextSources<T>,
  working: ReadonlySet<string>,
): ReadonlyMap<string, number> {
  return new Map(
    threads.flatMap((thread) => {
      const row = snoozeRow(thread.id);
      if (row === undefined || thread.hasPendingInteraction || working.has(thread.id)) return [];
      const isAsleep = row.snoozedUntil > now && thread.latestAttentionAt <= row.snoozedAt;
      return isAsleep ? [[thread.id, row.snoozedUntil] as const] : [];
    }),
  );
}

/** The automations to come. One that only runs a script wants nobody. */
function agenda(automations: readonly AutomationRow[], now: number) {
  return automations
    .flatMap(({ automation, project }) => {
      const { id, name, enabled, nextRunAt, execution, problem } = automation;
      if (enabled !== true || problem || !nextRunAt || nextRunAt <= now) return [];
      if (id === undefined || execution?.mode !== "agent") return [];
      const threadId = execution.targetThreadId ?? null;
      return [{ id, name: name ?? "", at: nextRunAt, threadId, project }];
    })
    .sort(byTime);
}

/** The next to wake of each family, but for those that work or run before anyway. */
function wakesOf<T extends UpNextThread>(
  threads: readonly T[],
  headOf: HeadOf<T>,
  sleepers: ReadonlyMap<string, number>,
  working: ReadonlySet<string>,
  ahead: ReturnType<typeof agenda>,
) {
  const runTimes = new Map<string, number>();
  for (const { threadId, at } of ahead) {
    if (threadId !== null && !runTimes.has(threadId)) runTimes.set(threadId, at);
  }
  const wakes = new Map<string, { thread: T; id: string; at: number }>();
  for (const thread of threads) {
    const at = sleepers.get(thread.id);
    if (at === undefined) continue;
    const head = headOf(thread).id;
    const runsAnyway = [thread.id, head].some(
      (id) => (runTimes.get(id) ?? Infinity) <= at + SAME_WAKE_MS,
    );
    if (working.has(head) || runsAnyway) continue;
    const wake = { thread, id: thread.id, at };
    const known = wakes.get(head);
    if (known === undefined || byTime(wake, known) < 0) wakes.set(head, wake);
  }
  return [...wakes.values()].sort(byTime);
}

/**
 * As the section Unread in the app's Work counts them: what a coordinator started is a
 * piece of work of its own, and coordinators themselves are elsewhere.
 */
function countUnread<T extends UpNextThread>(
  threads: readonly T[],
  headOf: HeadOf<T>,
  sleepers: ReadonlyMap<string, number>,
  coordinators: ReadonlySet<string>,
): number {
  const awake = threads.filter(
    (thread) => isUnread(thread) && !coordinators.has(thread.id) && !sleepers.has(thread.id),
  );
  const heads = awake.map((thread) =>
    headOf(thread, ({ id }) => !coordinators.has(id) && !sleepers.has(id)),
  );
  return new Set(heads.filter(({ pinnedAt }) => pinnedAt === null).map(({ id }) => id)).size;
}

/** Those to come that belong to the coordinator that is asked about. */
function wantedAgenda<T extends UpNextThread>(
  { isWanted = () => true, isWantedProject = () => true }: UpNextSources<T>,
  ahead: ReturnType<typeof agenda>,
  byId: ReadonlyMap<string, T>,
) {
  return ahead.filter(({ threadId, project }) => {
    const thread = threadId === null ? undefined : byId.get(threadId);
    return thread === undefined ? isWantedProject(project?.id) : isWanted(thread);
  });
}

/** The threads that the automations on show name and `threads` don't have. */
export function otherThreadsNamed<T extends UpNextThread>(sources: UpNextSources<T>): string[] {
  const byId = new Map(sources.threads.map((thread) => [thread.id, thread]));
  const shown = wantedAgenda(sources, agenda(sources.automations ?? [], sources.now), byId);
  const named = shown
    .slice(0, UP_NEXT_LIMITS.automations)
    .flatMap(({ name }) => name.match(MENTION) ?? [])
    .flatMap((mention) => /thr_[a-z0-9]+/iu.exec(mention)?.[0] ?? []);
  return [...new Set(named)].filter((id) => !byId.has(id));
}

export function upNext<T extends UpNextThread>(sources: UpNextSources<T>): UpNext {
  const { threads, coordinators, now } = sources;
  const isWanted = sources.isWanted ?? (() => true);
  const byId = new Map(threads.map((thread) => [thread.id, thread]));
  const headOf = headFinder(byId);

  const atWork = threads
    .filter((thread) => isAtWork(thread, now))
    .map((thread) => ({ id: thread.id, thread, at: thread.statusChangedAt ?? thread.updatedAt }))
    .sort(byTime);
  const working = new Set(atWork.map(({ id }) => id));
  const sleepers = sleepersOf(sources, working);
  const ahead = agenda(sources.automations ?? [], now);

  const running = atWork.filter(({ thread }) => isWanted(thread));
  const automations = wantedAgenda(sources, ahead, byId);
  const snoozes = wakesOf(threads, headOf, sleepers, working, ahead).filter(({ thread }) =>
    isWanted(thread),
  );
  const nameOf = (id: string) => {
    const thread = byId.get(id);
    if (thread !== undefined) return wholeTitle(thread);
    return /^thr_/iu.test(id) ? sources.otherTitle?.(id) : sources.projectName(id);
  };
  const isKnown = sources.automations !== null;
  const beyond = (all: readonly unknown[], most: number) => Math.max(0, all.length - most);
  return {
    running: running.slice(0, UP_NEXT_LIMITS.running).map(({ thread, at }) => {
      const end = expectedEnd(at, now);
      return {
        threadId: thread.id,
        title: short(wholeTitle(thread)),
        since: iso(at),
        expectedEnd: end === null ? null : iso(end),
        hue: sources.hueOf(thread.id),
      };
    }),
    automations: isKnown
      ? automations
          .slice(0, UP_NEXT_LIMITS.automations)
          .map(({ id, name, at, threadId, project }) => ({
            id,
            name: short(withNames(name, nameOf)),
            at: iso(at),
            threadId,
            projectName: project?.name ?? null,
          }))
      : null,
    snoozes: snoozes.slice(0, UP_NEXT_LIMITS.snoozes).map(({ thread, at }) => ({
      threadId: thread.id,
      title: short(wholeTitle(thread)),
      until: iso(at),
    })),
    omitted: {
      running: beyond(running, UP_NEXT_LIMITS.running),
      automations: isKnown ? beyond(automations, UP_NEXT_LIMITS.automations) : null,
      snoozes: beyond(snoozes, UP_NEXT_LIMITS.snoozes),
    },
    active: running.length,
    unread: countUnread(threads.filter(isWanted), headOf, sleepers, coordinators),
    generatedAt: iso(now),
  };
}
