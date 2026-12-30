// What goes on and what comes, for a widget: bb's own lists are megabytes, this is a few
// kilobytes. Nothing is asked of GitHub, and of threads only the names.
import { cliCommand, type BbPluginApi } from "@get-bb/plugin-sdk";
import type { AutomationRow } from "./lib/automations.ts";
import { listOpenThreads } from "./lib/coordinator-threads.ts";
import type { ThreadLifecycleRow } from "./lib/lifecycle.ts";
import { coordinatorFinder } from "./lib/thread-families.ts";
import type { UpNext } from "./lib/up-next-contract.ts";
import { otherThreadsNamed, upNext, wholeTitle } from "./lib/up-next.ts";

type Thread = Awaited<ReturnType<BbPluginApi["sdk"]["threads"]["list"]>>[number];

export interface UpNextDeps {
  signal: AbortSignal;
  snoozeRow(threadId: string): ThreadLifecycleRow | undefined;
  automations(): Promise<readonly AutomationRow[]>;
  coordinatorThreads(open: Thread[]): Promise<Thread[]>;
  projects(needed: readonly string[]): Promise<ReadonlyMap<string, { name: string; kind: string }>>;
  /** The colours of these threads, the same as their covers'. */
  huesOf(threads: readonly Thread[]): Promise<ReadonlyMap<string, number>>;
}

export function registerUpNext(bb: BbPluginApi, deps: UpNextDeps) {
  /** Most are archived. One that's gone or can't be read is only "thread". */
  const titlesOf = async (threadIds: string[]): Promise<ReadonlyMap<string, string>> => {
    if (threadIds.length === 0) return new Map();
    try {
      const { signal } = deps;
      const limit = threadIds.length;
      const threads = await bb.sdk.threads.list({ threadIds, archived: true, limit, signal });
      return new Map(threads.map((thread) => [thread.id, wholeTitle(thread)]));
    } catch (error) {
      bb.log.warn(`up next: archived threads could not be read: ${String(error)}`);
      return new Map();
    }
  };

  const listUpNext = async ({
    coordinatorId,
  }: {
    coordinatorId?: string | undefined;
  }): Promise<UpNext> => {
    const [listed, automations] = await Promise.all([
      listOpenThreads(bb, deps.signal),
      deps.automations().catch((error: unknown) => {
        bb.log.warn(`up next: automations could not be read: ${String(error)}`);
        return null;
      }),
    ]);
    const open = listed.filter((thread) => thread.archivedAt === null && thread.deletedAt === null);
    const threads = open.filter((thread) => thread.visibility === "visible");
    const [coordinators, projects, hues] = await Promise.all([
      deps.coordinatorThreads(open),
      deps.projects([...new Set(threads.map((thread) => thread.projectId))]),
      deps.huesOf(threads).catch((error: unknown) => {
        bb.log.warn(`up next: colours could not be read: ${String(error)}`);
        return null;
      }),
    ]);
    const { ofThread, ofProject } = coordinatorFinder(open, coordinators, projects);
    const sources = {
      threads,
      automations,
      snoozeRow: deps.snoozeRow,
      coordinators: new Set(coordinators.map((thread) => thread.id)),
      projectName: (id: string) => projects.get(id)?.name,
      hueOf: (threadId: string) => hues?.get(threadId) ?? null,
      now: Date.now(),
      ...(coordinatorId !== undefined && {
        isWanted: (thread: Thread) => ofThread(thread)?.id === coordinatorId,
        isWantedProject: (id: string | undefined) =>
          id !== undefined && ofProject(id)?.id === coordinatorId,
      }),
    };
    const titles = await titlesOf(otherThreadsNamed(sources));
    return upNext({ ...sources, otherTitle: (id) => titles.get(id) });
  };

  const time = (iso: string) => iso.slice(0, 16).replace("T", " ");

  const commands = {
    "up-next": cliCommand({
      summary:
        "Show which threads are at work, and which automations and ends of snoozes come next. Times are in UTC.",
      options: {
        coordinator: { type: "string", description: "Only what belongs to this coordinator." },
        json: { type: "boolean", description: "Print it as JSON." },
      },
      async run({ options }) {
        const next = await listUpNext({ coordinatorId: options.coordinator });
        if (options.json) return { exitCode: 0, stdout: `${JSON.stringify(next, null, 2)}\n` };
        const more = (count: number | null) => (count ? [`  and ${count} more`] : []);
        const lines = [
          `${next.active} at work, ${next.unread} with news`,
          ...next.running.map(
            ({ title, since, expectedEnd }) =>
              `  ${title}: since ${time(since)}${expectedEnd === null ? "" : `, maybe until ${time(expectedEnd)}`}`,
          ),
          ...more(next.omitted.running),
          "Automations",
          ...(next.automations?.map(({ name, at }) => `  ${time(at)}  ${name}`) ?? [
            "  could not be read",
          ]),
          ...more(next.omitted.automations),
          "Snoozed",
          ...next.snoozes.map(({ title, until }) => `  ${time(until)}  ${title}`),
          ...more(next.omitted.snoozes),
        ];
        return { exitCode: 0, stdout: `${lines.join("\n")}\n` };
      },
    }),
  };

  return { handlers: { listUpNext }, commands };
}
