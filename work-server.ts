// When every issue, pull request and thread of the last week opened and was finished, for
// apps to draw the backlog from. GitHub is read along with the coordinators' numbers.
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { githubRepoFromRemote } from "./lib/decisions.ts";
import { repoKey } from "./lib/coordinator-projects.ts";
import type { ArchiveEntry } from "./lib/coordinator-threads.ts";
import { createReadings } from "./lib/repo-readings.ts";
import { WORK_TAG } from "./lib/work-contract.ts";
import {
  coordinatorOf,
  packWork,
  repoWorkSchema,
  type RepoWork,
  type Span,
  type WorkSource,
  type WorkThread,
} from "./lib/work.ts";

type Thread = Awaited<ReturnType<BbPluginApi["sdk"]["threads"]["list"]>>[number];
type Projects = ReadonlyMap<string, { name: string; remote: string | null; kind: string }>;

const WORK_PREFIX = "decisions:work:v1:";

export interface WorkDeps {
  openThreads(): Promise<Thread[]>;
  /** The threads settled in the last two weeks. */
  archive(): Promise<readonly ArchiveEntry[] | undefined>;
  coordinators(open: Thread[]): Promise<Thread[]>;
  projects(needed: readonly string[]): Promise<Projects>;
  /** Which bb projects each coordinator looks after. */
  coverage(threads: readonly Thread[]): Promise<ReadonlyMap<string, readonly string[]>>;
  /** A coordinator's repositories, if it has a list of them. */
  listedRepos(threadId: string): Promise<readonly string[] | null>;
  /** Has GitHub read soon, unless that was tried lately. */
  readSoon(): void;
}

export function registerWork(bb: BbPluginApi, deps: WorkDeps) {
  const readings = createReadings(bb.storage.kv, WORK_PREFIX, repoWorkSchema);
  const invalidate = () => bb.rpc.experimental_invalidate([WORK_TAG]);

  /** Which coordinators look after each repository, as it's spelled there. */
  const ownersOfRepos = async (coordinators: readonly Thread[], projects: Projects) => {
    const owners = new Map<string, Set<string>>();
    for (const thread of coordinators) {
      const own = githubRepoFromRemote(projects.get(thread.projectId)?.remote);
      const repos = (await deps.listedRepos(thread.id)) ?? (own === null ? [] : [own]);
      for (const repo of repos) {
        const key = repoKey(repo);
        owners.set(key, (owners.get(key) ?? new Set()).add(thread.id));
      }
    }
    return owners;
  };

  /**
   * Each repository once, however it is spelled, with the coordinators that have it.
   * Those the user can only read are apart: their backlog is someone else's.
   */
  const repoSources = async (coordinators: readonly Thread[], projects: Projects) => {
    const owners = await ownersOfRepos(coordinators, projects);
    const read = await readings.read(owners.keys());
    const sources = new Map<string, { repo: RepoWork; coordinators: Set<string> }>();
    let isUnread = false;
    for (const [key, ids] of owners) {
      const repo = read.get(key)?.value;
      if (repo === undefined) {
        isUnread ||= !read.has(key);
        continue;
      }
      const name = repoKey(repo.repo);
      const known = sources.get(name);
      if (known === undefined) sources.set(name, { repo, coordinators: new Set(ids) });
      else for (const id of ids) known.coordinators.add(id);
    }
    if (isUnread) deps.readSoon();
    return {
      sources: [...sources.values()].filter(({ repo }) => repo.isReadOnly !== true),
      readOnly: new Set(
        [...sources].flatMap(([name, { repo }]) => (repo.isReadOnly === true ? [name] : [])),
      ),
      isEmpty: sources.size === 0 && owners.size > 0,
    };
  };

  const threadSources = async (
    open: readonly Thread[],
    coordinators: readonly Thread[],
    projects: Projects,
  ): Promise<WorkSource[]> => {
    const [archive, coverage] = await Promise.all([deps.archive(), deps.coverage(coordinators)]);
    const ids = new Set(coordinators.map((thread) => thread.id));
    const byProject = new Map<string, string>();
    for (const [threadId, projectIds] of coverage) {
      for (const id of projectIds) if (!byProject.has(id)) byProject.set(id, threadId);
    }
    const personal = coordinators.find(
      ({ projectId }) => projects.get(projectId)?.kind === "personal",
    )?.id;
    const all = new Map<string, WorkThread & { isShown: boolean }>();
    for (const thread of archive ?? []) {
      const { id, projectId, parentThreadId, openedAt, resolvedAt, visibility } = thread;
      const isShown = visibility === "visible";
      all.set(id, { id, projectId, parentThreadId, openedAt, finishedAt: resolvedAt, isShown });
    }
    for (const thread of open) {
      const { id, projectId, parentThreadId, createdAt, visibility, deletedAt } = thread;
      const isShown = visibility === "visible" && deletedAt === null;
      all.set(id, {
        id,
        projectId,
        parentThreadId,
        openedAt: createdAt,
        finishedAt: null,
        isShown,
      });
    }
    const parents = new Map([...all].map(([id, { parentThreadId }]) => [id, parentThreadId]));
    const spans = new Map<string | undefined, Span[]>();
    for (const thread of all.values()) {
      if (!thread.isShown || ids.has(thread.id)) continue;
      const owner = coordinatorOf(thread, parents, ids, byProject, personal);
      const own = spans.get(owner) ?? [];
      own.push([thread.openedAt, thread.finishedAt]);
      spans.set(owner, own);
    }
    return [...spans].map(([owner, threads]) => ({
      threads,
      coordinators: owner === undefined ? [] : [owner],
    }));
  };

  const listWork = async ({ known }: { known?: string | undefined }) => {
    const open = await deps.openThreads();
    const coordinators = await deps.coordinators(open);
    const projects = await deps.projects(coordinators.map((thread) => thread.projectId));
    const { sources, isEmpty } = await repoSources(coordinators, projects);
    // Threads alone would look like a small backlog.
    if (coordinators.length === 0 || isEmpty) return { key: null, work: null, readAt: null };
    const threads = await threadSources(open, coordinators, projects);
    const { key, work } = packWork(
      [
        ...sources.map((source) => ({ ...source, coordinators: [...source.coordinators] })),
        ...threads,
      ],
      coordinators.map((thread) => thread.id).sort(),
      Date.now(),
    );
    const readAt =
      sources.length === 0 ? null : Math.min(...sources.map(({ repo }) => repo.readAt));
    return { key, work: key === known ? null : work, readAt };
  };

  return {
    handlers: { listWork },
    invalidate,
    /** Keeps what was read of a repository; what a failed reading had before stays. */
    async keep(repo: string, work: RepoWork | null) {
      const key = repoKey(repo);
      if (work !== null) return readings.write(key, { value: work });
      const last = (await readings.read([key])).get(key)?.value;
      await readings.write(key, { value: last, failedAt: Date.now() });
    },
    /** Which of the coordinators' repositories the user can only read, by `repoKey`. */
    async readOnlyRepos(coordinators: readonly Thread[]): Promise<ReadonlySet<string>> {
      const projects = await deps.projects(coordinators.map((thread) => thread.projectId));
      return (await repoSources(coordinators, projects)).readOnly;
    },
    keepOnly: (repos: Iterable<string>) => readings.keepOnly(new Set(repos)),
  };
}
