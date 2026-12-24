import { z } from "zod";
import type { ArchiveEntry } from "./coordinator-threads.ts";
import type { CoordinatorRow } from "./decisions-contract.ts";
import { githubGraphql, type GhRunner } from "./gh-cli.ts";
import { isGraphqlRateLimited } from "./pr-watch.ts";

type Counts = NonNullable<CoordinatorRow["archivedPulls"]>;
type Pull = { id: string; state: keyof Counts };
type Source = { entry: ArchiveEntry; repo: string | null; links: string[] };
const nodeSchema = z.object({
  id: z.string(),
  state: z.enum(["OPEN", "CLOSED", "MERGED"]),
  isDraft: z.boolean(),
  createdAt: z.string(),
});
const FIELDS = "id state isDraft createdAt";
const BATCH = 40;

export function reportPullLinks(output: string | null) {
  return output?.match(/https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/[1-9]\d*\b/gi) ?? [];
}

/** Archived worktrees often no longer exist. Check the saved head branch
 * and explicit GitHub PR links in the final report. Never send report text. */
function lookups(sources: Source[]) {
  const fields = new Map<string, Set<ArchiveEntry>>();
  function add(field: string, entry: ArchiveEntry) {
    const targets = fields.get(field) ?? new Set<ArchiveEntry>();
    targets.add(entry);
    fields.set(field, targets);
  }
  for (const { entry, repo, links } of sources) {
    const branch = entry.environmentBranchName;
    if (repo && branch && !/^(main|master|develop|trunk)$/i.test(branch)) {
      const [owner, name] = repo.split("/");
      add(
        `repository(owner:${JSON.stringify(owner)},name:${JSON.stringify(name)}) {
          pullRequests(headRefName:${JSON.stringify(branch)},first:20,orderBy:{field:CREATED_AT,direction:DESC}){
            nodes { ${FIELDS} }
          }
        }`,
        entry,
      );
    }
    for (const url of links) {
      add(
        `resource(url:${JSON.stringify(url.toLowerCase())}) { ... on PullRequest { ${FIELDS} } }`,
        entry,
      );
    }
  }
  return [...fields];
}

function parsePull(raw: unknown, entry: ArchiveEntry, byBranch: boolean): Pull | null {
  const parsed = nodeSchema.safeParse(raw);
  if (!parsed.success) return null;
  const { id, state, isDraft, createdAt } = parsed.data;
  // Shared branches can have older PRs or be reused after the thread closed.
  const created = Date.parse(createdAt);
  if (byBranch && !(entry.openedAt <= created && created <= entry.resolvedAt)) return null;
  if (state === "OPEN") return { id, state: isDraft ? "draft" : "open" };
  return { id, state: state === "MERGED" ? "merged" : "closed" };
}

export async function resolveArchivedPulls(
  sources: Source[],
  getGh: () => Promise<GhRunner | null>,
  signal: AbortSignal,
) {
  const results = new Map(sources.map(({ entry }) => [entry, [] as Pull[]]));
  const fields = lookups(sources);
  if (!fields.length) return results;
  const gh = await getGh();
  if (!gh) throw new Error("GitHub CLI unavailable");
  for (let i = 0; i < fields.length; i += BATCH) {
    signal.throwIfAborted();
    const batch = fields.slice(i, i + BATCH);
    const query = batch.map(([field], j) => `p${j}: ${field}`).join("\n");
    const { raw, aborted, stderr } = await githubGraphql(gh, `query ArchivedPulls { ${query} }`);
    const data = (raw as { data?: Record<string, unknown> } | null)?.data;
    if (aborted || !data || isGraphqlRateLimited(raw, stderr))
      throw new Error("PR lookup unavailable");
    batch.forEach(([field, entries], j) => {
      const value = data[`p${j}`];
      const byBranch = field.startsWith("repository");
      const nodes = byBranch
        ? (value as { pullRequests?: { nodes?: unknown[] } } | null)?.pullRequests?.nodes
        : [value];
      for (const node of nodes ?? []) {
        for (const entry of entries) {
          const pr = parsePull(node, entry, byBranch);
          if (pr) results.get(entry)!.push(pr);
        }
      }
    });
  }
  return results;
}

/** Entries live for one hourly archive snapshot. A change of project ownership
 * reuses the lookups, but counts only PRs in the new scope. */
export function createArchivedPullCounts(
  load: (entries: ArchiveEntry[]) => Promise<Map<ArchiveEntry, Pull[]>>,
  invalidate: () => void,
  signal: AbortSignal,
  warn: (error: unknown) => void,
) {
  const cache = new WeakMap<ArchiveEntry, Pull[]>();
  // Hourly snapshots replace the entry objects. Keep the last complete batch
  // available for the same archives while fetching fresh GitHub states.
  let previous = new Map<string, ArchiveEntry>();
  let loading = false;
  let retryAfter = 0;
  async function fill(missing: ArchiveEntry[]) {
    loading = true;
    try {
      const results = await load(missing);
      for (const [entry, pulls] of results) cache.set(entry, pulls);
    } catch (error) {
      if (!signal.aborted) warn(error);
      retryAfter = Date.now() + 10 * 60_000;
    } finally {
      loading = false;
      if (!signal.aborted) invalidate();
    }
  }
  return (entries: ArchiveEntry[]): Counts | undefined => {
    const missing = entries.filter((entry) => !cache.has(entry));
    if (missing.length) {
      if (!loading && Date.now() >= retryAfter && !signal.aborted) void fill(missing);
    } else {
      previous = new Map(entries.map((entry) => [entry.id, entry]));
    }
    // Iterate only the current scope so restored threads and reassigned
    // projects disappear immediately, even during a refresh.
    const unique = new Map<string, keyof Counts>();
    for (const entry of entries) {
      const old = previous.get(entry.id);
      const pulls =
        cache.get(entry) ?? (old?.resolvedAt === entry.resolvedAt ? cache.get(old) : undefined);
      for (const pr of pulls ?? []) unique.set(pr.id, pr.state);
    }
    if (missing.length && !unique.size) return undefined;
    const counts = { open: 0, draft: 0, merged: 0, closed: 0 };
    for (const state of unique.values()) counts[state]++;
    return counts;
  };
}
