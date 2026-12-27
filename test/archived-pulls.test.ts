import { expect, test } from "bun:test";
import {
  createArchivedPullCounts,
  reportPullLinks,
  resolveArchivedPulls,
} from "../lib/archived-pulls";
import type { ArchiveEntry } from "../lib/coordinator-threads";
import type { GhRunner } from "../lib/gh-cli";

const branch: ArchiveEntry = {
  id: "worker",
  projectId: "proj",
  parentThreadId: "root",
  environmentBranchName: "bb/work",
  visibility: "visible",
  openedAt: 1000,
  resolvedAt: 3000,
};
const root = { ...branch, id: "root", parentThreadId: null, environmentBranchName: "main" };
const signal = new AbortController().signal;

test("deduplicates PRs across saved branches, reports and threads as ownership changes", async () => {
  const merged = {
    id: "M",
    createdAt: new Date(2000).toISOString(),
    isDraft: false,
    state: "MERGED",
  };
  const nodes = [
    merged,
    { ...merged, id: "older", createdAt: new Date(0).toISOString() },
    { ...merged, id: "future", createdAt: new Date(4000).toISOString() },
    { ...merged, id: "C", state: "CLOSED" },
  ];
  const data = {
    p0: { pullRequests: { nodes } },
    p1: merged,
    p2: { ...merged, id: "D", state: "OPEN", isDraft: true },
    p3: { ...merged, id: "O", state: "OPEN" },
  };
  const requests: string[] = [];
  const gh: GhRunner = {
    async run(args) {
      requests.push(args.at(-1)!);
      return { stdout: JSON.stringify({ data }), stderr: "", exitCode: 0, aborted: false };
    },
  };
  const repo = "org/repo";
  const results = await resolveArchivedPulls(
    [
      {
        entry: branch,
        repo,
        links: reportPullLinks("Shipped [#42](https://github.com/Org/Repo/pull/42/files) and #30."),
      },
      {
        entry: root,
        repo,
        links: reportPullLinks(
          "https://github.com/org/repo/pull/42?x=1 https://github.com/org/repo/pull/43 https://github.com/org/repo/pull/44 https://github.com/org/repo/issues/45",
        ),
      },
    ],
    async () => gh,
    signal,
  );
  expect(requests).toHaveLength(1);
  expect(requests[0]).toContain('headRefName:"bb/work"');
  expect(requests[0]).not.toMatch(/main|Shipped|issues|p4:|x=1/);
  let finish!: () => void;
  const done = new Promise<void>((resolve) => {
    finish = resolve;
  });
  let calls = 0;
  const read = createArchivedPullCounts(
    async () => {
      calls++;
      return results;
    },
    finish,
    signal,
    () => {},
  );
  expect(read([branch, root])).toBeUndefined();
  expect(read([branch])).toBeUndefined();
  await done;
  expect(read([branch, root])).toEqual({ merged: 1, closed: 1, draft: 1, open: 1 });
  expect(read([root])).toEqual({ merged: 1, closed: 0, draft: 1, open: 1 });
  expect(read([branch])).toEqual({ merged: 1, closed: 1, draft: 0, open: 0 });
  expect(calls).toBe(1);
});

test("keeps badges while refreshing only the archives still in scope", async () => {
  let finish!: () => void;
  const updated = () =>
    new Promise<void>((resolve) => {
      finish = resolve;
    });
  let done = updated();
  const read = createArchivedPullCounts(
    async (entries) =>
      new Map(
        entries.map((entry) => [
          entry,
          [{ id: entry.id, state: entry === branch ? ("open" as const) : ("merged" as const) }],
        ]),
      ),
    () => finish(),
    signal,
    () => {},
  );
  expect(read([branch, root])).toBeUndefined();
  await done;
  const both = { open: 1, draft: 0, merged: 1, closed: 0 };
  expect(read([branch, root])).toEqual(both);

  // The hourly snapshot has new object identities. GitHub has since merged the branch.
  done = updated();
  const refreshed = { ...branch };
  expect(read([refreshed, { ...root }])).toEqual(both);
  expect(read([refreshed])).toEqual({ ...both, merged: 0 });
  expect(read([{ ...branch, resolvedAt: 4000 }])).toBeUndefined();
  await done;
  expect(read([refreshed])).toEqual({ ...both, open: 0 });

  // Adding a newly archived thread should not blank the known counts, either.
  done = updated();
  const added = { ...root, id: "another" };
  expect(read([refreshed, added])).toEqual({ ...both, open: 0 });
  await done;
  expect(read([refreshed, added])).toEqual({ ...both, open: 0, merged: 2 });
  expect(read([])).toEqual({ ...both, open: 0, merged: 0 });
});

test("no PR evidence needs no GitHub connection", async () => {
  const results = await resolveArchivedPulls(
    [{ entry: root, repo: "org/repo", links: reportPullLinks("Closed #12") }],
    async () => {
      throw new Error("unexpected gh call");
    },
    signal,
  );
  expect(results.get(root)).toEqual([]);
});

test("a failed lookup leaves counts unknown and backs off across refreshes", async () => {
  let finish!: () => void;
  const done = new Promise<void>((resolve) => {
    finish = resolve;
  });
  let calls = 0;
  const warnings: unknown[] = [];
  const read = createArchivedPullCounts(
    async () => {
      calls++;
      return resolveArchivedPulls(
        [{ entry: branch, repo: "org/repo", links: [] }],
        async () => null,
        signal,
      );
    },
    finish,
    signal,
    (error) => warnings.push(error),
  );
  expect(read([branch])).toBeUndefined();
  await done;
  expect(read([branch])).toBeUndefined();
  expect(warnings).toHaveLength(1);
  expect(calls).toBe(1);
});
