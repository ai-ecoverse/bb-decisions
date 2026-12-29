// What an app's list of projects can't tell from bb's open threads: when a project was last
// used, though all its threads are archived by now, and whether its repository is archived.
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import type { ProjectState } from "./lib/covers-contract.ts";

type Thread = Pick<
  Awaited<ReturnType<BbPluginApi["sdk"]["threads"]["list"]>>[number],
  "projectId" | "latestAttentionAt" | "visibility"
>;

export interface ProjectStateDeps {
  /** Whether each project's repository is archived. */
  archived(): Promise<ReadonlyMap<string, boolean>>;
  signal: AbortSignal;
}

const PAGE_SIZE = 500;
const HOUR_MS = 3_600_000;

export function registerProjectStates(bb: BbPluginApi, deps: ProjectStateDeps) {
  const { signal } = deps;
  /** By project: when something last happened in one of its archived threads. */
  let uses: Promise<Map<string, number>> | null = null;
  let readAt = 0;

  const note = (found: Map<string, number>, thread: Thread) => {
    if (thread.visibility !== "visible") return;
    // Not when it was archived: tidying up isn't using it.
    const last = found.get(thread.projectId) ?? 0;
    found.set(thread.projectId, Math.max(last, thread.latestAttentionAt));
  };

  const readArchive = async () => {
    const found = new Map<string, number>();
    for (let offset = 0; ; offset += PAGE_SIZE) {
      const page = await bb.sdk.threads.list({ archived: true, offset, limit: PAGE_SIZE, signal });
      for (const thread of page) note(found, thread);
      if (page.length < PAGE_SIZE || signal.aborted) return found;
    }
  };

  const lastUses = async (): Promise<ReadonlyMap<string, number>> => {
    if (uses === null || Date.now() - readAt > HOUR_MS) {
      readAt = Date.now();
      uses = readArchive();
    }
    const reading = uses;
    try {
      return await reading;
    } catch (error) {
      if (uses === reading) uses = null;
      throw error;
    }
  };

  bb.events.on("thread.archived", async ({ thread }) => {
    const found = await uses?.catch(() => null);
    if (found) note(found, thread);
  });

  const handlers = {
    async listProjectStates() {
      const [archived, used] = await Promise.all([deps.archived(), lastUses()]);
      return {
        projects: [...archived].map(([projectId, isArchived]): ProjectState => ({
          projectId,
          archivedThreadUsedAt: used.get(projectId) ?? null,
          isArchived,
        })),
      };
    },
  };
  return { handlers };
}
