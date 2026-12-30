import {
  cliCommand,
  PluginCliError,
  type BbPluginApi,
  type ExperimentalHostClient,
} from "@get-bb/plugin-sdk";
import { listOpenThreads } from "./lib/coordinator-threads.ts";
import {
  listIssuesInputSchema,
  searchWorkInputSchema,
  type ListIssuesInput,
  type ProjectIssues,
  type SearchWorkInput,
  type WorkItem,
} from "./lib/decisions-contract.ts";
import { githubRepoFromRemote } from "./lib/decisions.ts";
import type { GhRunner } from "./lib/gh-cli.ts";
import { parsePrRefFromTitle } from "./lib/github-repo.ts";
import type { gitButlerHostContract } from "./lib/gitbutler-contract.ts";
import { createIssueReader } from "./lib/project-issues.ts";
import { createWorkSearch, type FoundItem, type RankedRepos } from "./lib/work-search.ts";

type Thread = Awaited<ReturnType<BbPluginApi["sdk"]["threads"]["list"]>>[number];
type IndexedPull = {
  environment_id: string;
  owner: string;
  repo: string;
  number: number;
  title: string;
  url: string;
  state: WorkItem["state"];
  attention: string;
};

export interface SearchDeps {
  signal: AbortSignal;
  host: ExperimentalHostClient<typeof gitButlerHostContract>;
  database: ReturnType<BbPluginApi["storage"]["database"]>;
  gh(): Promise<GhRunner | null>;
  projects(): Promise<ReadonlyMap<string, { remote: string | null }>>;
}

/** How long the order of the repositories is good for. */
const RANKED_FRESH_MS = 60_000;
/** Settled threads that tell where somebody worked last. */
const SETTLED_READ = 300;
/** A machine that takes longer to name a checkout's repository isn't waited for. */
const CHECKOUT_TIMEOUT_MS = 3_000;

const pullKey = (repo: string, number: number) => `${repo.toLowerCase()}#${number}`;

export function registerSearch(bb: BbPluginApi, deps: SearchDeps) {
  const indexed = (): IndexedPull[] =>
    deps.database
      .prepare(
        `SELECT environment_id, owner, repo, number, title, url, state, attention
           FROM thread_pr_index
          WHERE owner IS NOT NULL AND repo IS NOT NULL AND number IS NOT NULL
            AND title IS NOT NULL AND url IS NOT NULL AND state IS NOT NULL`,
      )
      .all() as IndexedPull[];

  const known = (): FoundItem[] =>
    indexed().map((row) => ({
      kind: "pull",
      repo: `${row.owner}/${row.repo}`,
      number: row.number,
      title: row.title,
      state: row.state,
      inMergeQueue: row.state === "open" && row.attention === "queued",
      reason: null,
      checks:
        row.attention === "checks_failed"
          ? "failing"
          : row.attention === "checks_pending"
            ? "pending"
            : null,
      url: row.url,
      updatedAt: null,
    }));

  /** Open threads before settled ones, then the one with the latest news. */
  const isBetter = (a: Thread, b: Thread) => {
    const isOpen = a.archivedAt === null;
    return isOpen === (b.archivedAt === null) ? a.latestAttentionAt > b.latestAttentionAt : isOpen;
  };

  /** `checkout` is a project whose repository is another than bb has on record. */
  const threadIds = async (
    items: readonly FoundItem[],
    checkout?: { projectId: string; repo: string },
  ) => {
    const urls = new Map(items.map((item) => [pullKey(item.repo, item.number), item.url]));
    const best = new Map<string, Thread>();
    const take = (url: string | undefined, thread: Thread) => {
      if (url === undefined || thread.visibility !== "visible") return;
      const last = best.get(url);
      if (last === undefined || isBetter(thread, last)) best.set(url, thread);
    };
    if (items.length === 0) return new Map<string, string>();
    const environments = new Map<string, string>();
    for (const row of indexed()) {
      const url = urls.get(pullKey(`${row.owner}/${row.repo}`, row.number));
      if (url !== undefined) environments.set(row.environment_id, url);
    }
    const [open, projects] = await Promise.all([listOpenThreads(bb, deps.signal), deps.projects()]);
    for (const thread of open) {
      if (thread.environmentId !== null) take(environments.get(thread.environmentId), thread);
      const named = parsePrRefFromTitle(thread.title ?? "");
      const own =
        thread.projectId === checkout?.projectId
          ? checkout.repo
          : githubRepoFromRemote(projects.get(thread.projectId)?.remote);
      const repo = named?.owner && named.repo ? `${named.owner}/${named.repo}` : own;
      if (named !== null && repo !== null) {
        take(urls.get(pullKey(repo, named.number)), thread);
      }
    }
    // Settled threads are only looked up where no open one has it.
    await Promise.all(
      [...environments]
        .filter(([, url]) => !best.has(url))
        .map(async ([environmentId, url]) => {
          const settled = await bb.sdk.threads
            .list({ environmentId, archived: true, limit: 20, signal: deps.signal })
            .catch(() => []);
          for (const thread of settled) take(url, thread);
        }),
    );
    return new Map([...best].map(([url, thread]) => [url, thread.id]));
  };

  const rank = async (): Promise<RankedRepos> => {
    const [projects, open, settled] = await Promise.all([
      deps.projects(),
      listOpenThreads(bb, deps.signal),
      bb.sdk.threads
        .list({ archived: true, limit: SETTLED_READ, signal: deps.signal })
        .catch((): Thread[] => []),
    ]);
    const latestOf = (threads: readonly Thread[]) => {
      const latest = new Map<string, number>();
      for (const { projectId, latestAttentionAt } of threads) {
        latest.set(projectId, Math.max(latest.get(projectId) ?? 0, latestAttentionAt));
      }
      return latest;
    };
    const [inUse, before] = [latestOf(open), latestOf(settled)];
    const ranked: RankedRepos = { inUse: [], others: [] };
    const taken = new Set<string>();
    const rows = [...projects].map(([id, { remote }]) => ({
      repo: githubRepoFromRemote(remote),
      inUseAt: inUse.get(id),
      usedAt: inUse.get(id) ?? before.get(id) ?? 0,
    }));
    rows.sort(
      (a, b) =>
        Number(b.inUseAt !== undefined) - Number(a.inUseAt !== undefined) || b.usedAt - a.usedAt,
    );
    for (const { repo, inUseAt } of rows) {
      if (repo === null || taken.has(repo.toLowerCase())) continue;
      taken.add(repo.toLowerCase());
      (inUseAt === undefined ? ranked.others : ranked.inUse).push(repo);
    }
    return ranked;
  };

  let ranked: { at: number; repos: Promise<RankedRepos> } | null = null;
  const repos = () => {
    if (ranked === null || Date.now() - ranked.at >= RANKED_FRESH_MS) {
      const next = { at: Date.now(), repos: rank() };
      next.repos.catch(() => {
        if (ranked === next) ranked = null;
      });
      ranked = next;
    }
    return ranked.repos;
  };

  const search = createWorkSearch({
    gh: deps.gh,
    known,
    threadIds,
    repos,
  });
  const searchWork = (input: SearchWorkInput) => search(input);

  const readIssues = createIssueReader({ gh: deps.gh });
  /**
   * The repository a project's checkout has as `origin` now. bb keeps the one from when the
   * project was made, which for a fork made later is still the upstream.
   */
  const checkoutRepo = async (projectId: string): Promise<string | null> => {
    try {
      const { sources } = await bb.sdk.projects.get({ projectId, signal: deps.signal });
      const source = sources.find(({ isDefault }) => isDefault) ?? sources[0];
      if (source === undefined) return null;
      const { owner, repo } = await deps.host.call(
        "githubRepoContext",
        { cwd: source.path },
        { hostId: source.hostId, timeoutMs: CHECKOUT_TIMEOUT_MS, signal: deps.signal },
      );
      return owner === null || repo === null ? null : `${owner}/${repo}`;
    } catch (error) {
      if (!deps.signal.aborted) bb.log.debug(`issues: ${projectId}: ${String(error)}`);
      return null;
    }
  };
  const listIssues = async ({ projectId, limit }: ListIssuesInput): Promise<ProjectIssues> => {
    const own =
      (await checkoutRepo(projectId)) ??
      githubRepoFromRemote((await deps.projects()).get(projectId)?.remote);
    if (own === null) return { repo: null, isUpstream: false, results: [], failure: null };
    const { items, ...answer } = await readIssues(own);
    const shown = items.slice(0, limit);
    const threads = await threadIds(shown, { projectId, repo: own });
    const results = shown.map((item) =>
      Object.assign({}, item, { threadId: threads.get(item.url) ?? null }),
    );
    return { ...answer, results };
  };

  const describe = (item: WorkItem) => {
    const checks = item.checks === null ? "" : `, checks ${item.checks}`;
    const thread = item.threadId === null ? "" : ` · ${item.threadId}`;
    const state = item.inMergeQueue
      ? "in the merge queue"
      : item.reason === "not_planned"
        ? "closed as not planned"
        : item.state;
    return `${item.kind === "pull" ? "PR" : "issue"} ${item.repo}#${item.number} (${state}${checks}) ${item.title}\n  ${item.url}${thread}`;
  };

  const commands = {
    search: cliCommand({
      summary: "Find pull requests and issues of your projects' repositories by title or number.",
      positionals: [
        { name: "query", description: "Words of the title, or a number.", required: true },
      ],
      options: {
        limit: { type: "integer", min: 1, max: 30, default: 10, description: "How many to list." },
        json: { type: "boolean", description: "Print the whole answer as JSON." },
      },
      async run({ positionals, options }) {
        const input = searchWorkInputSchema.safeParse({
          query: positionals.query,
          limit: options.limit,
        });
        if (!input.success) {
          throw new PluginCliError("Search for 2 to 200 characters.", {
            code: "invalid_query",
            exitCode: 2,
          });
        }
        const answer = await searchWork(input.data);
        if (options.json) return { exitCode: 0, stdout: `${JSON.stringify(answer, null, 2)}\n` };
        if (answer.failure !== null && answer.results.length === 0) {
          throw new PluginCliError(answer.failure, { code: "search_failed" });
        }
        const lines = [
          ...answer.results.map(describe),
          ...(answer.results.length === 0 ? ["Nothing found."] : []),
          ...(answer.capped ? ["There are more. Raise --limit or add a word."] : []),
          ...(answer.failure === null ? [] : [answer.failure]),
        ];
        return { exitCode: 0, stdout: `${lines.join("\n")}\n` };
      },
    }),
    issues: cliCommand({
      summary: "List the open issues of a project's repository, the latest news first.",
      positionals: [{ name: "project", description: "The project's id.", required: true }],
      options: {
        limit: { type: "integer", min: 1, max: 30, default: 20, description: "How many to list." },
        json: { type: "boolean", description: "Print the whole answer as JSON." },
      },
      async run({ positionals, options }) {
        const answer = await listIssues(
          listIssuesInputSchema.parse({ projectId: positionals.project, limit: options.limit }),
        );
        if (options.json) return { exitCode: 0, stdout: `${JSON.stringify(answer, null, 2)}\n` };
        if (answer.failure !== null) {
          throw new PluginCliError(answer.failure, { code: "issues_failed" });
        }
        const lines =
          answer.results.length === 0 ? ["No open issues."] : answer.results.map(describe);
        return { exitCode: 0, stdout: `${lines.join("\n")}\n` };
      },
    }),
  };

  return { commands, handlers: { searchWork, listIssues } };
}
