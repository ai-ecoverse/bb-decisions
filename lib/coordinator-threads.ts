import type { BbPluginApi } from "@get-bb/plugin-sdk";
import type { CoordinatorRow } from "./decisions-contract.ts";
import { MTTR_DAYS, mttrSeries, type Resolution } from "./decisions.ts";

type Thread = Awaited<ReturnType<BbPluginApi["sdk"]["threads"]["list"]>>[number];
export type ThreadScope = NonNullable<CoordinatorRow["threadStats"]>["scope"];
export type ArchiveEntry = Resolution &
  Pick<Thread, "id" | "projectId" | "parentThreadId" | "environmentBranchName" | "visibility">;
const WINDOW_MS = MTTR_DAYS * 86_400_000;
const PAGE_SIZE = 500;

/** The same open roster drives both ownership and the counts, even past page one. */
export async function listOpenThreads(bb: BbPluginApi, signal: AbortSignal) {
  const open: Thread[] = [];
  for (let offset = 0; ; offset += PAGE_SIZE) {
    const page = await bb.sdk.threads.list({
      archived: false,
      includeHidden: true,
      offset,
      limit: PAGE_SIZE,
      signal,
    });
    open.push(...page);
    if (page.length < PAGE_SIZE || signal.aborted) return open;
  }
}

function recordThread(
  archive: Map<string, ArchiveEntry>,
  thread: Pick<
    Thread,
    "id" | "parentThreadId" | "projectId" | "createdAt" | "archivedAt" | "deletedAt" | "visibility"
  > & { environmentBranchName?: string | null },
) {
  const { id, parentThreadId, projectId, createdAt, archivedAt, deletedAt } = thread;
  if (deletedAt !== null || archivedAt === null || archivedAt < createdAt) {
    archive.delete(id);
    return;
  }
  archive.set(id, {
    id,
    projectId,
    parentThreadId,
    visibility: thread.visibility,
    environmentBranchName: thread.environmentBranchName ?? null,
    openedAt: createdAt,
    resolvedAt: archivedAt,
  });
}

async function readArchive(bb: BbPluginApi, signal: AbortSignal) {
  const archive = new Map<string, ArchiveEntry>();
  const start = Date.now() - WINDOW_MS;
  // bb returns archived threads newest archive first. A busy installation
  // can have several pages inside the sparkline's two-week window.
  for (let offset = 0; ; offset += PAGE_SIZE) {
    const page = await bb.sdk.threads.list({
      archived: true,
      includeHidden: true,
      offset,
      limit: PAGE_SIZE,
      signal,
    });
    for (const thread of page) {
      if (thread.archivedAt !== null && thread.archivedAt <= start) return archive;
      recordThread(archive, thread);
    }
    if (page.length < PAGE_SIZE || signal.aborted) return archive;
  }
}

/** Cache dates and ownership inputs, never the assignment to a coordinator. */
export function createCoordinatorHistory(
  bb: BbPluginApi,
  signal: AbortSignal,
  invalidate: () => void,
) {
  let history: Promise<Map<string, ArchiveEntry> | undefined> | undefined;
  bb.events.on("thread.created", () => {
    if (history) invalidate();
  });
  bb.events.on("thread.archived", async ({ thread }) => {
    if (!history) return;
    const entries = await history;
    if (!entries) return;
    recordThread(entries, thread);
    const archived = entries.get(thread.id);
    // Archive events omit the saved branch that the thread list carries.
    const [row] = await bb.sdk.threads
      .list({
        archived: true,
        includeHidden: true,
        threadIds: [thread.id],
        limit: 1,
        signal,
      })
      .catch(() => []);
    // A restore or deletion can arrive while the branch lookup is in flight.
    if (row && archived && entries.get(thread.id) === archived) recordThread(entries, row);
    invalidate();
  });
  const remove = async ({ thread }: { thread: { id: string } }) => {
    if (!history) return;
    (await history)?.delete(thread.id);
    invalidate();
  };
  bb.events.on("thread.unarchived", remove);
  bb.events.on("thread.deleted", remove);
  return {
    async read() {
      history ??= readArchive(bb, signal).catch((error: unknown) => {
        history = undefined;
        if (!signal.aborted) bb.log.warn(`decisions: archived threads failed: ${String(error)}`);
        return undefined;
      });
      const entries = await history;
      return entries ? [...entries.values()] : undefined;
    },
    reset() {
      if (!history) return;
      history = undefined;
      invalidate();
    },
  };
}

export function coordinatorThreadTotals(
  coordinators: readonly Thread[],
  scopes: ReadonlyMap<string, ThreadScope>,
  open: readonly Thread[],
  archive: readonly ArchiveEntry[] | undefined,
  now: number,
  /** Projects each coordinator with a list looks after instead of its own. */
  listed: ReadonlyMap<string, readonly string[]> = new Map(),
) {
  const ids = new Set(coordinators.map((thread) => thread.id));
  const owned = new Set(
    coordinators.flatMap((thread) => {
      const projectIds = listed.get(thread.id);
      if (projectIds) return projectIds;
      return scopes.get(thread.projectId) === "personal" ? [] : [thread.projectId];
    }),
  );
  const openByProject = new Map<string, number>();
  const personalOpen: Thread[] = [];
  const hasPersonal = [...scopes.values()].includes("personal");
  for (const thread of open) {
    if (ids.has(thread.id) || thread.deletedAt !== null) continue;
    if (hasPersonal && !owned.has(thread.projectId)) personalOpen.push(thread);
    if (thread.visibility !== "visible") continue;
    openByProject.set(thread.projectId, (openByProject.get(thread.projectId) ?? 0) + 1);
  }
  const recent = archive?.filter(
    (item) => item.resolvedAt > now - WINDOW_MS && item.resolvedAt <= now,
  );
  const personalArchive = hasPersonal
    ? recent?.filter((item) => !owned.has(item.projectId))
    : undefined;
  const totalsFor = (thread: Thread) => {
    const projectIds = listed.get(thread.id);
    if (projectIds) {
      const open = [...new Set(projectIds)].map((id) => openByProject.get(id) ?? 0);
      return { openThreads: open.reduce((sum, count) => sum + count, 0) };
    }
    const scope = scopes.get(thread.projectId);
    const openThreads =
      scope === "personal" ? personalOpen.length : (openByProject.get(thread.projectId) ?? 0);
    if (!scope || !recent) return { openThreads };
    const entries =
      scope === "personal"
        ? personalArchive!
        : recent.filter((item) => item.parentThreadId === thread.id);
    return {
      openThreads,
      threadStats: { scope, resolved: entries.length, mttr: mttrSeries(entries, now) },
    };
  };
  return { totalsFor, personalOpen, personalArchive };
}
