import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { after, before, beforeEach, it } from "node:test";
import { createFakePluginHost, makeThreadResponse } from "@get-bb/plugin-sdk/testing";
import plugin from "../server.ts";
import type { Work } from "../lib/work-contract.ts";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

// A `gh` that answers from a file, so that no test reaches GitHub.
const GH = `#!${process.execPath}
const fs = require("node:fs"), path = require("node:path");
const query = process.argv.find((arg) => arg.startsWith("query="));
if (process.argv.includes("--version")) process.exit(0);
if (!query) process.exit(1);
fs.appendFileSync(path.join(__dirname, "log"), JSON.stringify(query) + "\\n");
const repos = JSON.parse(fs.readFileSync(path.join(__dirname, "repos.json"), "utf8"));
const search = query.match(/repo:(\\S+) is:(pr|issue)/);
const named = query.match(/repository\\(owner: "([^"]+)", name: "([^"]+)"\\)/);
const repo = repos[(search ? search[1] : named[1] + "/" + named[2]).toLowerCase()];
if (!repo) { console.error("gh: Not Found (HTTP 404)"); process.exit(1); }
const answer = search
  ? { search: { issueCount: 9, pageInfo: { hasNextPage: false, endCursor: null },
      nodes: search[2] === "pr" ? repo.closedPulls : repo.closedIssues } }
  : { repository: { nameWithOwner: repo.name, viewerPermission: repo.permission,
      pullRequests: { totalCount: repo.openPulls.length, nodes: repo.openPulls },
      issues: { totalCount: repo.openIssues.length, nodes: repo.openIssues },
      newestIssues: { nodes: repo.openIssues },
      renovateOpen: { nodes: [{ id: "I_dashboard", author: { login: "renovate" },
        body: "This issue lists Renovate updates and detected dependencies" }] },
      renovateClosed: { nodes: [] } } };
console.log(JSON.stringify({ data: answer }));
`;

let dir: string;
const path = process.env.PATH;
before(() => {
  dir = mkdtempSync(join(tmpdir(), "decisions-work-"));
  writeFileSync(join(dir, "gh"), GH);
  chmodSync(join(dir, "gh"), 0o755);
  process.env.PATH = `${dir}${delimiter}${path}`;
});
after(() => {
  process.env.PATH = path;
  rmSync(dir, { recursive: true, force: true });
});

const iso = (hoursAgo: number) => new Date(Date.now() - hoursAgo * HOUR).toISOString();
const person = { login: "someone" };
const renovate = { login: "renovate" };
const alpha = {
  name: "example-org/Alpha",
  openIssues: [
    { id: "I_dashboard", createdAt: iso(2_000) },
    { id: "I_old", createdAt: iso(1_000) },
    { id: "I_new", createdAt: iso(2) },
  ],
  openPulls: [
    { isDraft: false, createdAt: iso(5), author: person, commits: { nodes: [] } },
    { isDraft: false, createdAt: iso(5), author: renovate, commits: { nodes: [] } },
  ],
  closedIssues: [{ id: "I_done", createdAt: iso(30), closedAt: iso(20) }],
  closedPulls: [
    { createdAt: iso(9), mergedAt: iso(8), closedAt: iso(8), author: person },
    { createdAt: iso(7), mergedAt: null, closedAt: iso(6), author: person },
    { createdAt: iso(7), mergedAt: iso(6), closedAt: iso(6), author: renovate },
  ],
};
const beta = {
  name: "example-org/beta",
  openIssues: [],
  openPulls: [],
  closedIssues: [],
  closedPulls: [{ createdAt: iso(4), mergedAt: iso(3), closedAt: iso(3), author: person }],
};
const setRepos = (repos: Record<string, unknown>) =>
  writeFileSync(join(dir, "repos.json"), JSON.stringify(repos));

beforeEach(() => {
  writeFileSync(join(dir, "log"), "");
  setRepos({ "example-org/alpha": alpha, "example-org/beta": beta });
});

type Answer = { key: string | null; work: Work | null; readAt: number | null };

async function load() {
  const now = Date.now();
  const thread = (id: string, projectId: string, extra = {}) =>
    makeThreadResponse({
      id,
      projectId,
      title: id,
      parentThreadId: null,
      status: "idle",
      createdAt: now - DAY,
      latestAttentionAt: now - DAY,
      ...extra,
    });
  const open = [
    thread("coord", "proj_a"),
    thread("other", "proj_b"),
    thread("worker", "proj_b", { parentThreadId: "coord" }),
    thread("beside", "proj_b"),
    thread("hidden", "proj_b", { visibility: "hidden" }),
    thread("loose", "proj_x"),
  ];
  const settled = [
    thread("settled", "proj_a", { parentThreadId: "coord", archivedAt: now - HOUR }),
  ];
  const metadata = new Map<string, Record<string, unknown>>();
  const project = (id: string, remote: string | null) => ({
    id,
    name: id,
    kind: "standard",
    gitRemoteUrl: remote,
  });
  const { bb, harness } = createFakePluginHost({
    pluginId: "decisions",
    settings: { agentDecisionCards: true },
    agentSkillIds: ["configure-gtd-naming"],
    sdk: {
      subscribe: () => () => {},
      projects: {
        list: async () =>
          [
            project("proj_a", "https://github.com/example-org/alpha.git"),
            project("proj_b", "https://github.com/example-org/beta"),
            project("proj_x", null),
          ] as never,
      },
      threads: {
        interactions: { list: async () => [] },
        get: async ({ threadId }) => open.find((item) => item.id === threadId)!,
        list: async (args) =>
          (args.archived ? settled : open)
            .filter((item) => !args.threadIds || args.threadIds.includes(item.id))
            .filter((item) => !args.projectId || args.projectId === item.projectId)
            .slice(args.offset ?? 0),
        count: async () => ({ total: 0 }),
        promptHistory: async () => [],
        output: async () => ({ output: "Done." }),
        experimental_listPluginMetadata: async ({ threadIds }) => ({
          threads: threadIds.map((threadId) => ({
            threadId,
            metadata: (metadata.get(threadId) ?? {}) as never,
          })),
        }),
        updatePluginMetadata: async ({ threadId, set, remove }) => {
          const next = { ...metadata.get(threadId), ...set };
          for (const key of remove ?? []) delete next[key];
          metadata.set(threadId, next);
          return { metadata: next } as never;
        },
      },
    },
  });
  await plugin(bb);
  const work = async (known?: string) =>
    (await harness.behavior.callRpc("listWork", known ? { known } : {})) as Answer;
  /** How many of each kind the groups of a coordinator have. */
  const countsOf = ({ groups, coordinators }: Work, threadId: string) => {
    const own = coordinators.find((item) => item.threadId === threadId)!.groups;
    const count = (kind: "issues" | "pulls" | "dropped" | "threads") =>
      own.reduce((sum, index) => sum + groups[index]![kind].length / 2, 0);
    return [count("issues"), count("pulls"), count("dropped"), count("threads")];
  };
  return {
    harness,
    work,
    countsOf,
    on: (threadId: string) => harness.behavior.callRpc("setCoordinator", { threadId, value: "on" }),
    refresh: () => harness.behavior.runSchedule("coordinator-metrics"),
  };
}

it("lists each coordinator's work, without Renovate's, from the hourly reading", async () => {
  const { harness, work, countsOf, on, refresh } = await load();
  try {
    assert.deepEqual(await work(), { key: null, work: null, readAt: null });
    await on("coord");
    await on("other");
    await refresh();
    const queries = readFileSync(join(dir, "log"), "utf8").trim().split("\n").length;
    // One for what's open and two searches, for each of two repositories.
    assert.equal(queries, 6);

    const { key, work: all, readAt } = await work();
    assert.ok(readAt! > Date.now() - 60_000);
    assert.deepEqual(countsOf(all!, "coord"), [3, 2, 1, 2]);
    assert.deepEqual(countsOf(all!, "other"), [0, 1, 0, 1]);
    const threads = all!.groups.reduce((sum, group) => sum + group.threads.length / 2, 0);
    // And the one that nobody looks after.
    assert.equal(threads, 4);

    assert.deepEqual(await work(key!), { key, work: null, readAt });
    assert.equal(readFileSync(join(dir, "log"), "utf8").trim().split("\n").length, queries);
  } finally {
    await harness.lifecycle.dispose();
  }
});

it("has a repository that two coordinators look after only once", async () => {
  const { harness, work, countsOf, on, refresh } = await load();
  try {
    await on("coord");
    await on("other");
    await harness.behavior.runCli(
      ["coordinator", "--projects", "example-org/ALPHA,example-org/beta"],
      { threadId: "coord" },
    );
    await refresh();
    const { work: all } = await work();
    assert.deepEqual(countsOf(all!, "coord").slice(0, 3), [3, 3, 1]);
    assert.deepEqual(countsOf(all!, "other").slice(0, 3), [0, 1, 0]);
    const pulls = all!.groups.reduce((sum, group) => sum + group.pulls.length / 2, 0);
    assert.equal(pulls, 3);
  } finally {
    await harness.lifecycle.dispose();
  }
});

it("keeps what it had of a repository that stops answering", async () => {
  const { harness, work, countsOf, on, refresh } = await load();
  try {
    await on("coord");
    await refresh();
    setRepos({ "example-org/beta": beta });
    await refresh();
    assert.deepEqual(countsOf((await work()).work!, "coord").slice(0, 3), [3, 2, 1]);
  } finally {
    await harness.lifecycle.dispose();
  }
});

it("leaves out repositories that the user can only read, but not from their row", async () => {
  const { harness, work, countsOf, on, refresh } = await load();
  try {
    setRepos({
      "example-org/alpha": { ...alpha, permission: "READ" },
      "example-org/beta": { ...beta, openIssues: [alpha.openIssues[2]], permission: "TRIAGE" },
    });
    await on("coord");
    await on("other");
    // Named with another spelling, by a coordinator that has both.
    await harness.behavior.runCli(
      ["coordinator", "--projects", "example-org/ALPHA,example-org/beta"],
      { threadId: "coord" },
    );
    await refresh();
    assert.deepEqual(countsOf((await work()).work!, "coord").slice(0, 3), [1, 1, 0]);
    const queue = (await harness.behavior.callRpc("listQueue", {})) as {
      issues: number;
      pulls: { open: number };
    };
    assert.equal(queue.pulls.open, 0);
    // The fake lists one dashboard for every repository, which counts as none of its issues.
    assert.equal(queue.issues, 0);
    const { coordinators } = (await harness.behavior.callRpc("listCoordinators", {})) as {
      coordinators: Array<{ threadId: string; metrics: { issuesOpen: number; prOpen: number } }>;
    };
    const row = coordinators.find(({ threadId }) => threadId === "coord")!.metrics;
    assert.deepEqual([row.issuesOpen, row.prOpen], [2, 2]);
  } finally {
    await harness.lifecycle.dispose();
  }
});
