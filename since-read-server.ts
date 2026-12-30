// How much a thread did since the user last read it. bb has no such number: the calls are
// counted from the thread's events, of which only the new ones are read each time.
import { cliCommand, type BbPluginApi, type ExperimentalHostClient } from "@get-bb/plugin-sdk";
import { createCoalescer } from "./lib/coalesce.ts";
import type { gitButlerHostContract } from "./lib/gitbutler-contract.ts";
import type { SinceRead } from "./lib/since-read-contract.ts";
import { barsOf, isCall } from "./lib/since-read.ts";

type Thread = Awaited<ReturnType<BbPluginApi["sdk"]["threads"]["list"]>>[number];

const PAGE = 100;
/** Of a thread that wasn't read for days, the latest calls are enough. */
const MOST_PAGES = 40;
const KEPT_MS = 20_000;
const AT_ONCE = 4;

interface Calls {
  /** The time from which all calls are in `times`. */
  from: number;
  lastSeq: number;
  times: number[];
}

export function registerSinceRead(
  bb: BbPluginApi,
  deps: { signal: AbortSignal; host: ExperimentalHostClient<typeof gitButlerHostContract> },
) {
  const { signal } = deps;
  const known = new Map<string, Calls>();
  const answers = createCoalescer<SinceRead>(KEPT_MS);

  const page = (threadId: string, place: { afterSeq?: number; beforeSeq?: number }) =>
    bb.sdk.threads.events.list({
      threadId,
      types: ["item/started"],
      order: place.afterSeq === undefined ? "desc" : "asc",
      limit: PAGE,
      ...place,
      signal,
    });

  /** Goes back from the latest event to the time the user read the thread. */
  const readBack = async (threadId: string, since: number): Promise<Calls> => {
    const calls: Calls = { from: since, lastSeq: 0, times: [] };
    let beforeSeq: number | undefined;
    for (let pages = 0; pages < MOST_PAGES; pages++) {
      const events = await page(threadId, beforeSeq === undefined ? {} : { beforeSeq });
      if (pages === 0) calls.lastSeq = events[0]?.seq ?? 0;
      for (const { createdAt, data } of events) {
        if (createdAt >= since && isCall(data)) calls.times.push(createdAt);
      }
      const last = events.at(-1);
      if (last === undefined || events.length < PAGE || last.createdAt < since) break;
      beforeSeq = last.seq;
    }
    calls.times.reverse();
    return calls;
  };

  const readOn = async (threadId: string, calls: Calls) => {
    for (let pages = 0; pages < MOST_PAGES; pages++) {
      const events = await page(threadId, { afterSeq: calls.lastSeq });
      for (const { createdAt, data } of events) if (isCall(data)) calls.times.push(createdAt);
      calls.lastSeq = events.at(-1)?.seq ?? calls.lastSeq;
      if (events.length < PAGE) return;
    }
  };

  /** What was asked for each thread last. Two at once would both add the same events. */
  const turns = new Map<string, Promise<readonly number[]>>();
  const callsSince = (threadId: string, since: number) => {
    const before = turns.get(threadId)?.catch(() => {}) ?? Promise.resolve();
    const turn = before.then(() => countSince(threadId, since));
    turns.set(threadId, turn);
    const end = () => void (turns.get(threadId) === turn && turns.delete(threadId));
    turn.then(end, end);
    return turn;
  };

  const countSince = async (threadId: string, since: number): Promise<readonly number[]> => {
    let calls = known.get(threadId);
    if (calls === undefined || calls.from > since) {
      calls = await readBack(threadId, since);
      known.set(threadId, calls);
    } else {
      await readOn(threadId, calls);
      calls.from = since;
      calls.times = calls.times.filter((time) => time >= since);
    }
    return calls.times;
  };

  const workOf = async (thread: Thread, since: number) => {
    const { environmentPath: cwd, environmentHostId: hostId } = thread;
    if (cwd === null || hostId === null) return null;
    try {
      return await deps.host.call("workSince", { cwd, since }, { hostId, signal });
    } catch (error) {
      if (!signal.aborted) bb.log.debug(`since read: ${thread.id}: ${String(error)}`);
      return null;
    }
  };

  const read = (thread: Thread): Promise<SinceRead> => {
    const since = thread.lastReadAt ?? thread.createdAt;
    return answers.get(`${thread.id} ${since}`, async () => {
      const [times, work] = await Promise.all([
        callsSince(thread.id, since),
        workOf(thread, since),
      ]);
      const bars = barsOf(times, since, Date.now());
      return { threadId: thread.id, since, calls: times.length, bars, work };
    });
  };

  const listSinceRead = async ({ threadIds }: { threadIds: string[] }) => {
    const ids = [...new Set(threadIds)];
    const waiting = await bb.sdk.threads.list({ threadIds: ids, limit: ids.length, signal });
    const threads: SinceRead[] = [];
    const next = async (): Promise<void> => {
      for (let thread = waiting.shift(); thread !== undefined; thread = waiting.shift()) {
        const { id } = thread;
        // One that fails is left out, for the others to be there.
        const row = await read(thread).catch((error: unknown) => {
          bb.log.warn(`since read: ${id} could not be read: ${String(error)}`);
          return null;
        });
        if (row !== null) threads.push(row);
      }
    };
    await Promise.all(Array.from({ length: AT_ONCE }, next));
    return { now: Date.now(), threads };
  };

  const forget = ({ thread }: { thread: { id: string } }) => void known.delete(thread.id);
  bb.events.on("thread.archived", forget);
  bb.events.on("thread.deleted", forget);

  const commands = {
    "since-read": cliCommand({
      summary: "Show how much a thread did since you last read it: calls, commits and lines.",
      positionals: [
        { name: "threadId", description: "Defaults to the thread this command runs from." },
      ],
      options: { json: { type: "boolean", description: "Print it as JSON." } },
      async run({ positionals, options }, context) {
        const threadId = positionals.threadId ?? context.threadId;
        if (!threadId) return { exitCode: 1, stderr: "Which thread? Pass its id.\n" };
        const row = (await listSinceRead({ threadIds: [threadId] })).threads[0];
        if (row === undefined) return { exitCode: 1, stderr: `No thread ${threadId}.\n` };
        if (options.json) return { exitCode: 0, stdout: `${JSON.stringify(row, null, 2)}\n` };
        const { since, calls, work } = row;
        const lines = work && `, ${work.commits} commits, +${work.added} -${work.removed} lines`;
        const time = new Date(since).toISOString().slice(0, 16).replace("T", " ");
        return { exitCode: 0, stdout: `Since ${time} UTC: ${calls} calls${lines ?? ""}\n` };
      },
    }),
  };

  return { handlers: { listSinceRead }, commands };
}
