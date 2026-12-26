// Reads what coordinator rows are made of, from GitHub and from bb, and keeps
// the last good reading of each. Server only.
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";
import { MTTR_DAYS } from "./decisions.ts";
import { githubGraphql, isRateLimited, type GhRunner } from "./gh-cli.ts";
import { isRenovateDashboard, RENOVATE_CREATOR } from "./renovate-dashboard.ts";
import type { ProjectWorkers, Reading, RepoMeasurement } from "./repo-metrics.ts";

const DAY_MS = 86_400_000;

const searchPage = z.object({
  issueCount: z.number(),
  pageInfo: z.object({ hasNextPage: z.boolean(), endCursor: z.string().nullable() }),
  nodes: z.array(
    z
      .object({
        id: z.string(),
        createdAt: z.string(),
        mergedAt: z.string().nullable().optional(),
        closedAt: z.string().nullable().optional(),
      })
      .partial(),
  ),
});

/** Everything the search finds, without the issues in `excluded`. */
async function searchAll(
  gh: GhRunner,
  query: string,
  maxPages: number,
  excluded: ReadonlySet<string> = new Set(),
) {
  const resolutions: RepoMeasurement["resolutions"] = [];
  let total = 0;
  let skipped = 0;
  let cursor: string | null = null;
  for (let page = 0; page < maxPages; page++) {
    const after: string = cursor === null ? "" : `, after: ${JSON.stringify(cursor)}`;
    const response = await githubGraphql(
      gh,
      `query { search(type: ISSUE, first: 100${after}, query: ${JSON.stringify(query)}) {
        issueCount pageInfo { hasNextPage endCursor }
        nodes { ... on PullRequest { createdAt mergedAt } ... on Issue { id createdAt closedAt } }
      } }`,
    );
    const parsed = searchPage.safeParse(
      (response.raw as { data?: { search?: unknown } } | null)?.data?.search,
    );
    if (!parsed.success) return { total: total - skipped, resolutions, complete: false };
    total = parsed.data.issueCount;
    for (const node of parsed.data.nodes) {
      if (node.id !== undefined && excluded.has(node.id)) {
        skipped++;
        continue;
      }
      const resolved = node.mergedAt ?? node.closedAt;
      if (node.createdAt && resolved) {
        resolutions.push([Date.parse(node.createdAt), Date.parse(resolved)]);
      }
    }
    if (!parsed.data.pageInfo.hasNextPage) break;
    cursor = parsed.data.pageInfo.endCursor;
  }
  return { total: total - skipped, resolutions, complete: true };
}

const renovateIssues = z.object({
  nodes: z.array(
    z.object({
      id: z.string(),
      author: z.object({ login: z.string() }).nullable(),
      body: z.string(),
    }),
  ),
});

const repoSchema = z.object({
  nameWithOwner: z.string().optional(),
  pullRequests: z.object({
    totalCount: z.number(),
    nodes: z.array(
      z.object({
        isDraft: z.boolean(),
        commits: z.object({
          nodes: z.array(
            z.object({
              commit: z.object({ statusCheckRollup: z.object({ state: z.string() }).nullable() }),
            }),
          ),
        }),
      }),
    ),
  }),
  issues: z.object({ totalCount: z.number() }),
  renovateOpen: renovateIssues,
  renovateClosed: renovateIssues,
});

/**
 * Read one repository, or null when GitHub does not answer for it. `complete`
 * is false when the counts came through but a search for resolved work did not.
 */
export async function measureRepo(
  gh: GhRunner,
  repo: string,
  signal: AbortSignal,
): Promise<{ measurement: RepoMeasurement; complete: boolean } | null> {
  const [owner, name] = repo.split("/");
  const now = Date.now();
  const since = new Date(now - MTTR_DAYS * DAY_MS).toISOString().slice(0, 10);
  // Renovate has only a few issues of its own, so their bodies fit this query:
  // finding its dashboard takes no further call and no paging through issues.
  const renovate = (filter: string) =>
    `first: 100, orderBy: { field: UPDATED_AT, direction: DESC },
        filterBy: { createdBy: ${JSON.stringify(RENOVATE_CREATOR)}${filter} }`;
  const response = await githubGraphql(
    gh,
    `query { repository(owner: ${JSON.stringify(owner)}, name: ${JSON.stringify(name)}) {
      nameWithOwner
      pullRequests(states: OPEN, first: 100) { totalCount nodes { isDraft
        commits(last: 1) { nodes { commit { statusCheckRollup { state } } } } } }
      issues(states: OPEN) { totalCount }
      renovateOpen: issues(states: OPEN, ${renovate("")}) { nodes { id author { login } body } }
      renovateClosed: issues(states: CLOSED, ${renovate(`, since: "${since}T00:00:00Z"`)}) {
        nodes { id author { login } body } }
    } }`,
  );
  if (response.aborted) return null;
  const parsed = repoSchema.safeParse(
    (response.raw as { data?: { repository?: unknown } } | null)?.data?.repository,
  );
  if (!parsed.success) return null;
  const pulls = parsed.data.pullRequests.nodes;
  const failing = pulls.filter((pull) => {
    const state = pull.commits.nodes[0]?.commit.statusCheckRollup?.state;
    return state === "FAILURE" || state === "ERROR";
  }).length;
  const drafts = pulls.filter((pull) => pull.isDraft).length;
  const openDashboards = parsed.data.renovateOpen.nodes.filter(isRenovateDashboard).length;
  const closedDashboards = new Set(
    parsed.data.renovateClosed.nodes.filter(isRenovateDashboard).map((issue) => issue.id),
  );
  const [merged, closed] = await Promise.all([
    searchAll(gh, `repo:${repo} is:pr is:merged merged:>=${since}`, 5),
    searchAll(gh, `repo:${repo} is:issue is:closed closed:>=${since}`, 5, closedDashboards),
  ]);
  if (signal.aborted) return null;
  return {
    measurement: {
      repo: parsed.data.nameWithOwner ?? repo,
      prOpen: parsed.data.pullRequests.totalCount - drafts,
      prDraft: drafts,
      prFailing: failing,
      issuesOpen: parsed.data.issues.totalCount - openDashboards,
      issuesClosed: closed.total,
      resolutions: [...merged.resolutions, ...closed.resolutions],
      computedAt: now,
    },
    complete: merged.complete && closed.complete,
  };
}

/** Worker threads: every non-root thread of the project in the window. */
export async function readProjectWorkers(
  bb: BbPluginApi,
  projectId: string,
): Promise<ProjectWorkers> {
  const now = Date.now();
  const threads = (
    await Promise.all([
      bb.sdk.threads.list({ projectId, archived: true, limit: 500 }),
      bb.sdk.threads.list({ projectId, archived: false, limit: 500 }),
    ])
  ).flat();
  const windowStart = now - MTTR_DAYS * DAY_MS;
  return {
    spans: threads
      .filter(
        (thread) => thread.parentThreadId !== null && (thread.archivedAt ?? now) > windowStart,
      )
      .map((thread) => [thread.createdAt, thread.archivedAt]),
    computedAt: now,
  };
}

/**
 * The same runner, silent once GitHub reports a rate limit: every further call
 * in this refresh would be refused too, and would prolong a secondary limit.
 */
export function stopOnRateLimit(gh: GhRunner): GhRunner {
  let limited = false;
  return {
    async run(args, timeoutMs) {
      if (limited) return { stdout: "", stderr: "GitHub rate limit", exitCode: 1, aborted: false };
      const result = await gh.run(args, timeoutMs);
      // GraphQL reports its own limit with HTTP 200 and only a message.
      if (result.exitCode !== 0 && (isRateLimited(result) || /rate limit/i.test(result.stderr))) {
        limited = true;
      }
      return result;
    },
  };
}

/**
 * Readings kept one per key-value row: bb caps a row at 256 KB, which one
 * repository stays far below and a list of them might not.
 */
export function createReadings<T>(
  kv: BbPluginApi["storage"]["kv"],
  prefix: string,
  value: z.ZodType<T>,
) {
  const schema = z.object({ value: value.optional(), failedAt: z.number().optional() });
  const cache = new Map<string, Reading<T>>();
  const absent = new Set<string>();
  return {
    /** Current readings of these keys; one never read is absent. */
    async read(keys: Iterable<string>): Promise<ReadonlyMap<string, Reading<T>>> {
      for (const key of keys) {
        if (cache.has(key) || absent.has(key)) continue;
        const stored = schema.safeParse(await kv.get(prefix + key));
        if (stored.success) cache.set(key, stored.data as Reading<T>);
        else absent.add(key);
      }
      return cache;
    },
    async write(key: string, reading: Reading<T>) {
      await kv.set(prefix + key, reading);
      cache.set(key, reading);
    },
    /** Forget everything no coordinator looks after any more. */
    async keepOnly(keys: ReadonlySet<string>) {
      for (const stored of await kv.list(prefix)) {
        const key = stored.slice(prefix.length);
        if (keys.has(key)) continue;
        cache.delete(key);
        await kv.delete(stored);
      }
    },
  };
}
