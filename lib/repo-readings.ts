// Reads what coordinator rows are made of, from GitHub and from bb, and keeps
// the last good reading of each. Server only.
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";
import { MTTR_DAYS } from "./decisions.ts";
import { githubGraphql, isRateLimited, type GhRunner } from "./gh-cli.ts";
import { isByRenovate, isRenovateDashboard, RENOVATE_CREATOR } from "./renovate-dashboard.ts";
import type { ProjectWorkers, Reading, RepoMeasurement } from "./repo-metrics.ts";
import { openedTimes, type RepoWork, type Span } from "./work.ts";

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
        author: z.object({ login: z.string() }).nullable(),
      })
      .partial(),
  ),
});

type Resolved = z.output<typeof searchPage>["nodes"][number];

/** Undefined for one that isn't finished. */
function resolvedSpan({ createdAt, mergedAt, closedAt }: Resolved): [number, number] | undefined {
  const finished = mergedAt ?? closedAt;
  return createdAt && finished ? [Date.parse(createdAt), Date.parse(finished)] : undefined;
}

/**
 * Everything the search finds, without the issues in `excluded`: the medians count what
 * was resolved, and the backlog also what was dropped, but nothing of Renovate's.
 */
async function searchAll(
  gh: GhRunner,
  query: string,
  maxPages: number,
  excluded: ReadonlySet<string> = new Set(),
) {
  const resolutions: RepoMeasurement["resolutions"] = [];
  const done: Span[] = [];
  const dropped: Span[] = [];
  let total = 0;
  let skipped = 0;
  let cursor: string | null = null;
  for (let page = 0; page < maxPages; page++) {
    const after: string = cursor === null ? "" : `, after: ${JSON.stringify(cursor)}`;
    const response = await githubGraphql(
      gh,
      `query { search(type: ISSUE, first: 100${after}, query: ${JSON.stringify(query)}) {
        issueCount pageInfo { hasNextPage endCursor }
        nodes { ... on PullRequest { createdAt mergedAt closedAt author { login } }
          ... on Issue { id createdAt closedAt } }
      } }`,
    );
    const parsed = searchPage.safeParse(
      (response.raw as { data?: { search?: unknown } } | null)?.data?.search,
    );
    if (!parsed.success) {
      return { total: total - skipped, resolutions, done, dropped, complete: false };
    }
    total = parsed.data.issueCount;
    for (const node of parsed.data.nodes) {
      if (node.id !== undefined && excluded.has(node.id)) {
        skipped++;
        continue;
      }
      const span = resolvedSpan(node);
      if (span === undefined) continue;
      // Only a pull request has `mergedAt`, null if it was closed without a merge.
      const isDropped = node.mergedAt === null;
      if (!isDropped) resolutions.push(span);
      if (!isByRenovate(node)) (isDropped ? dropped : done).push(span);
    }
    if (!parsed.data.pageInfo.hasNextPage) break;
    cursor = parsed.data.pageInfo.endCursor;
  }
  return { total: total - skipped, resolutions, done, dropped, complete: true };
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

const opened = { id: z.string(), createdAt: z.string() };
const openIssues = z.object({ totalCount: z.number(), nodes: z.array(z.object(opened)) });

const repoSchema = z.object({
  nameWithOwner: z.string().optional(),
  viewerPermission: z.string().nullish(),
  pullRequests: z.object({
    totalCount: z.number(),
    nodes: z.array(
      z.object({
        isDraft: z.boolean(),
        createdAt: z.string(),
        author: z.object({ login: z.string() }).nullable(),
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
  issues: openIssues,
  newestIssues: openIssues.pick({ nodes: true }),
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
): Promise<{ measurement: RepoMeasurement; work: RepoWork; complete: boolean } | null> {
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
      nameWithOwner viewerPermission
      pullRequests(states: OPEN, first: 100) { totalCount nodes { isDraft createdAt author { login }
        commits(last: 1) { nodes { commit { statusCheckRollup { state } } } } } }
      issues(states: OPEN, first: 100, orderBy: { field: CREATED_AT, direction: ASC }) {
        totalCount nodes { id createdAt } }
      newestIssues: issues(states: OPEN, first: 100, orderBy: { field: CREATED_AT, direction: DESC }) {
        nodes { id createdAt } }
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
  const checksOf = (pull: (typeof pulls)[number]) =>
    pull.commits.nodes[0]?.commit.statusCheckRollup?.state;
  const failing = pulls.filter((pull) => {
    const state = checksOf(pull);
    return state === "FAILURE" || state === "ERROR";
  });
  const passing = pulls.filter((pull) => !pull.isDraft && checksOf(pull) === "SUCCESS").length;
  const drafts = pulls.filter((pull) => pull.isDraft).length;
  const openDashboards = new Set(
    parsed.data.renovateOpen.nodes.filter(isRenovateDashboard).map((issue) => issue.id),
  );
  const closedDashboards = new Set(
    parsed.data.renovateClosed.nodes.filter(isRenovateDashboard).map((issue) => issue.id),
  );
  const [merged, closed] = await Promise.all([
    searchAll(gh, `repo:${repo} is:pr is:closed closed:>=${since} sort:updated-desc`, 5),
    searchAll(
      gh,
      `repo:${repo} is:issue is:closed closed:>=${since} sort:updated-desc`,
      5,
      closedDashboards,
    ),
  ]);
  if (signal.aborted) return null;
  const issuesOpen = parsed.data.issues.totalCount - openDashboards.size;
  const openedOf = (issues: z.output<typeof openIssues>["nodes"]) =>
    issues.flatMap(({ id, createdAt }) =>
      openDashboards.has(id) ? [] : [{ id, openedAt: Date.parse(createdAt) }],
    );
  const stillOpen = (openedAt: number): Span => [openedAt, null];
  return {
    work: {
      repo: parsed.data.nameWithOwner ?? repo,
      issues: [
        ...openedTimes(
          openedOf(parsed.data.issues.nodes),
          openedOf(parsed.data.newestIssues.nodes),
          issuesOpen,
        ).map(stillOpen),
        ...closed.done,
      ],
      pulls: [
        ...pulls
          .filter((pull) => !isByRenovate(pull))
          .map((pull) => stillOpen(Date.parse(pull.createdAt))),
        ...merged.done,
      ],
      dropped: merged.dropped,
      isReadOnly: parsed.data.viewerPermission === "READ",
      readAt: now,
    },
    measurement: {
      repo: parsed.data.nameWithOwner ?? repo,
      prOpen: parsed.data.pullRequests.totalCount - drafts,
      prDraft: drafts,
      prFailing: failing.length,
      prDraftFailing: failing.filter((pull) => pull.isDraft).length,
      prPassing: passing,
      prMergedLastDay: merged.complete
        ? merged.resolutions.filter(([, mergedAt]) => mergedAt > now - DAY_MS).length
        : null,
      issuesOpen,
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
