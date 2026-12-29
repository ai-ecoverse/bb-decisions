import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { after, before, beforeEach, describe, it } from "node:test";
import { createFakePluginHost, makeThreadResponse } from "@get-bb/plugin-sdk/testing";
import plugin from "../server.ts";
import type { CoordinatorRow, Queue } from "../lib/decisions-contract.ts";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

// A `gh` that answers from a file and logs every GraphQL query: no test here
// may reach GitHub, and the log shows how often each repository was read.
const GH = `#!${process.execPath}
const fs = require("node:fs"), path = require("node:path");
const query = process.argv.find((arg) => arg.startsWith("query="));
if (process.argv.includes("--version")) process.exit(0);
if (!query) process.exit(1);
fs.appendFileSync(path.join(__dirname, "log"), JSON.stringify(query) + "\\n");
const repos = JSON.parse(fs.readFileSync(path.join(__dirname, "repos.json"), "utf8"));
const search = query.match(/repo:(\\S+) is:(pr|issue)/);
const named = query.match(/repository\\(owner: "([^"]+)", name: "([^"]+)"\\)/);
const slug = search ? search[1] : named ? named[1] + "/" + named[2] : "";
const repo = repos[slug.toLowerCase()];
if (!repo || (search && repo.searchFails)) { console.error("gh: Not Found (HTTP 404)"); process.exit(1); }
if (search) {
  const issues = search[2] === "issue";
  const nodes = (issues ? repo.closed : repo.merged).map(([createdAt, at, id]) =>
    ({ id, createdAt, closedAt: at, ...(issues ? {} : { mergedAt: at, author: null }) }));
  console.log(JSON.stringify({ data: { search: {
    issueCount: nodes.length, pageInfo: { hasNextPage: false, endCursor: null }, nodes } } }));
} else {
  const pull = (isDraft, state) =>
    ({ isDraft, createdAt: "2026-01-01T00:00:00Z", author: null, commits: { nodes: [{ commit: { statusCheckRollup: { state } } }] } });
  const nodes = [
    ...Array(repo.open).fill(pull(false, "SUCCESS")),
    ...Array(repo.draft).fill(pull(true, "FAILURE")),
    ...Array(repo.running ?? 0).fill(pull(false, "PENDING")),
    ...Array(repo.greenDraft ?? 0).fill(pull(true, "SUCCESS")),
  ];
  console.log(JSON.stringify({ data: { repository: { nameWithOwner: slug,
    pullRequests: { totalCount: nodes.length, nodes }, issues: { totalCount: repo.issues, nodes: [] },
    newestIssues: { nodes: [] },
    renovateOpen: { nodes: repo.renovateOpen ?? [] },
    renovateClosed: { nodes: repo.renovateClosed ?? [] } } } }));
}
`;

let dir: string;
const path = process.env.PATH;
before(() => {
  dir = mkdtempSync(join(tmpdir(), "decisions-gh-"));
  writeFileSync(join(dir, "gh"), GH);
  chmodSync(join(dir, "gh"), 0o755);
  process.env.PATH = `${dir}${delimiter}${path}`;
});
after(() => {
  process.env.PATH = path;
  rmSync(dir, { recursive: true, force: true });
});

const iso = (hoursAgo: number) => new Date(Date.now() - hoursAgo * HOUR).toISOString();
const setRepos = (repos: Record<string, unknown>) =>
  writeFileSync(join(dir, "repos.json"), JSON.stringify(repos));
const alpha = { open: 2, draft: 1, issues: 14, closed: [[iso(3), iso(2)]], merged: [] };
const beta = {
  open: 1,
  draft: 0,
  issues: 6,
  closed: [[iso(9), iso(2)]],
  merged: [[iso(5), iso(2)]],
};
const gamma = { open: 0, draft: 2, issues: 100, closed: [], merged: [] };

beforeEach(() => {
  writeFileSync(join(dir, "log"), "");
  setRepos({ "example-org/alpha": alpha, "example-org/beta": beta, "example-org/gamma": gamma });
});

/** Reads of a repository's counts since the last reset. */
const readsOf = (repo: string) => {
  const [owner, name] = repo.split("/");
  return readFileSync(join(dir, "log"), "utf8")
    .split("\n")
    .filter((line) => line.includes(`owner: \\"${owner}\\", name: \\"${name}\\"`)).length;
};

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
    thread("pm", "proj_personal"),
    thread("worker-a", "proj_a", { parentThreadId: "coord", createdAt: now - 7 * DAY + 60_000 }),
    thread("worker-b", "proj_b", { parentThreadId: "coord", createdAt: now - 7 * DAY + 60_000 }),
    thread("loose", "proj_docs"),
  ];
  const metadata = new Map<string, Record<string, unknown>>();
  const project = (id: string, name: string, gitRemoteUrl: string | null) => ({
    id,
    name,
    kind: id === "proj_personal" ? "personal" : "standard",
    gitRemoteUrl,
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
            project("proj_personal", "Personal", null),
            project("proj_a", "Alpha", "https://github.com/example-org/alpha.git"),
            project("proj_docs", "Alpha docs", "https://github.com/example-org/alpha"),
            project("proj_b", "Beta", "https://github.com/example-org/beta"),
          ] as never,
      },
      threads: {
        interactions: { list: async () => [] },
        get: async ({ threadId }) => open.find((item) => item.id === threadId)!,
        list: async (args) =>
          (args.archived ? [] : open)
            .filter(
              (item) =>
                (!args.threadIds || args.threadIds.includes(item.id)) &&
                (!args.projectId || args.projectId === item.projectId),
            )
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
  const cli = async (...args: string[]) =>
    harness.behavior.runCli(["coordinator", ...args], { threadId: "coord" });
  const row = async (id = "coord") => {
    const { coordinators } = (await harness.behavior.callRpc("listCoordinators", {})) as {
      coordinators: CoordinatorRow[];
    };
    return coordinators.find((item) => item.threadId === id);
  };
  const queue = async () => (await harness.behavior.callRpc("listQueue", {})) as Queue;
  const refresh = () => harness.behavior.runSchedule("coordinator-metrics");
  const on = (threadId: string) =>
    harness.behavior.callRpc("setCoordinator", { threadId, value: "on" });
  return { bb, harness, metadata, cli, row, queue, refresh, on };
}

type Loaded = Awaited<ReturnType<typeof load>>;
const withCoordinators = (name: string, run: (loaded: Loaded) => Promise<void>) =>
  it(name, async () => {
    const loaded = await load();
    try {
      await loaded.on("coord");
      await run(loaded);
    } finally {
      await loaded.harness.lifecycle.dispose();
    }
  });

describe("coordinators of several projects", () => {
  withCoordinators(
    "without a list, a row covers its own project",
    async ({ bb, cli, row, refresh }) => {
      await refresh();
      const own = await row();
      assert.equal(own!.metrics!.repo, "example-org/alpha");
      assert.equal(own!.metrics!.issuesOpen, 14);
      assert.equal(own!.metrics!.prOpen, 2);
      assert.equal(own!.metrics!.prDraft, 1);
      assert.equal(own!.metrics!.prFailing, 1);
      assert.equal(own!.metrics!.closedPerDay, 0.1);
      assert.equal(own!.metrics!.drainDays, 196);
      assert.equal(own!.metrics!.threadsForWeek, 14);
      assert.equal(own!.metrics!.mttr[13], 1);
      assert.equal(own!.openThreads, 1);
      assert.equal("projects" in own!, false);
      assert.deepEqual(await bb.storage.kv.list("decisions:repo-metrics"), []);
      assert.deepEqual(await bb.storage.kv.list("decisions:project-workers"), []);
      assert.doesNotMatch((await cli()).stdout, /project/i);
    },
  );

  withCoordinators(
    "sets, shows and clears the list from the CLI",
    async ({ cli, metadata, row, refresh }) => {
      const set = await cli("--projects", "proj_a, Beta, example-org/gamma");
      assert.equal(set.exitCode, 0, set.stderr);
      assert.match(set.stdout, /Looks after 3 projects:/);
      assert.deepEqual(metadata.get("coord")!.coordinatorProjects, [
        "proj_a",
        "proj_b",
        "example-org/gamma",
      ]);
      await refresh();
      const shown = await cli("coord");
      assert.match(
        shown.stdout,
        /Alpha \(example-org\/alpha\): 14 open issues, 2 open PRs, 1 draft, 1 failing\n/,
      );
      assert.match(shown.stdout, /\n {2}example-org\/gamma: 100 open issues, 0 open PRs, 2 draft/);
      assert.equal((await row())!.metrics!.issuesOpen, 120);

      const bad = await cli("--projects", "Beta,Delta");
      assert.equal(bad.exitCode, 2);
      assert.match(bad.stderr, /Unknown project "Delta"\. Use a bb project id/);
      assert.equal((metadata.get("coord")!.coordinatorProjects as string[]).length, 3);

      const elsewhere = await cli("--projects", "Beta");
      assert.match(elsewhere.stdout, /Its own project, Alpha, is not on the list/);

      const cleared = await cli("--projects", "auto");
      assert.match(cleared.stdout, /Project list cleared/);
      assert.equal("coordinatorProjects" in metadata.get("coord")!, false);
      await refresh();
      assert.equal((await row())!.metrics!.issuesOpen, 14);
    },
  );

  withCoordinators(
    "pools all listed projects and names each one's part",
    async ({ cli, row, refresh }) => {
      await cli("--projects", "Alpha,Alpha docs,Beta,example-org/gamma");
      await refresh();
      const { metrics, projects, openThreads } = (await row())!;
      assert.deepEqual(
        projects!.map((project) => [project.label, project.state, project.counts!.issuesOpen]),
        [
          ["Alpha + Alpha docs", "counted", 14],
          ["Beta", "counted", 6],
          ["example-org/gamma", "counted", 100],
        ],
      );
      assert.equal(metrics!.issuesOpen, 120);
      assert.equal(metrics!.prOpen, 3);
      assert.equal(metrics!.prDraft, 3);
      // 1 h, 3 h and 7 h resolved today across two repositories.
      assert.equal(metrics!.mttr[13], 3);
      // Two closes in 14 days by two workers busy half the window each.
      assert.equal(metrics!.drainDays, 840);
      assert.equal(metrics!.threadsForWeek, 120);
      // Both workers, "loose" and "other", which is no coordinator here.
      assert.equal(openThreads, 4);
    },
  );

  withCoordinators("reads each repository once however many rows list it", async (loaded) => {
    const { harness, cli, on, refresh } = loaded;
    await refresh();
    await on("other");
    await on("pm");
    writeFileSync(join(dir, "log"), "");
    await cli("coord", "--projects", "Alpha,Alpha docs,Beta");
    await harness.behavior.runCli(["coordinator", "pm", "--projects", "example-org/ALPHA,Beta"]);
    // "other" has no list and lives in Beta.
    writeFileSync(join(dir, "log"), "");
    await refresh();
    assert.equal(readsOf("example-org/alpha") + readsOf("example-org/ALPHA"), 1);
    assert.equal(readsOf("example-org/beta"), 1);
    const searches = readFileSync(join(dir, "log"), "utf8").match(/repo:\S+ is:issue/g);
    assert.equal(searches!.length, 2);
  });

  const renovateIssue = (id: string, body: string) => ({ id, author: { login: "renovate" }, body });
  const dashboard = (id: string) =>
    renovateIssue(id, " - [ ] <!-- rebase-all-open-prs -->**Click on this checkbox**");
  const configError = (id: string) =>
    renovateIssue(id, "There is an error with this repository's Renovate configuration.");
  const widgets = {
    open: 0,
    draft: 0,
    issues: 5,
    // The dashboard was open for 100 days; the config error took 2 hours to fix.
    closed: [
      [iso(4), iso(2), "I_error"],
      [iso(2400), iso(1), "I_dashboard"],
    ],
    merged: [],
    renovateOpen: [dashboard("I_open"), configError("I_open_error")],
    renovateClosed: [dashboard("I_dashboard"), configError("I_error")],
  };
  const gadgets = { ...gamma, draft: 0, issues: 1, renovateOpen: [dashboard("I_gadgets")] };

  withCoordinators(
    "leaves Renovate's dashboard out of counts, estimate and sparkline",
    async ({ bb, cli, row, refresh }) => {
      setRepos({ "example-org/alpha": widgets, "acme/widgets": widgets, "acme/gadgets": gadgets });
      const outdated = [
        "decisions:coordinator-metrics:v1",
        "decisions:repo-metrics:v1:acme/widgets",
      ];
      for (const key of outdated) await bb.storage.kv.set(key, {});
      await refresh();
      const own = (await row())!.metrics!;
      assert.equal(own.issuesOpen, 4);
      // One close in 14 days, not two.
      assert.equal(own.drainDays, 56);
      assert.equal(own.mttr[13], 2);
      for (const key of outdated) assert.deepEqual(await bb.storage.kv.list(key), []);

      await cli("--projects", "acme/widgets,acme/gadgets");
      writeFileSync(join(dir, "log"), "");
      await refresh();
      const { metrics, projects } = (await row())!;
      assert.deepEqual(
        projects!.map(({ counts }) => [counts!.issuesOpen, counts!.issuesClosed]),
        [
          [4, 1],
          [0, 0],
        ],
      );
      assert.equal(metrics!.issuesOpen, 4);
      assert.equal(metrics!.drainDays, 56);
      assert.equal(metrics!.mttr[13], 2);
      // Still one query for the counts and two searches per repository.
      assert.equal(readFileSync(join(dir, "log"), "utf8").trim().split("\n").length, 6);
    },
  );

  withCoordinators(
    "says which repository is missing and still shows the others",
    async ({ cli, row, refresh }) => {
      // Beta answers with its counts, but not with what it closed.
      setRepos({ "example-org/alpha": alpha, "example-org/beta": { ...beta, searchFails: true } });
      await cli("--projects", "Alpha,Beta,example-org/gamma");
      await refresh();
      const first = (await row())!;
      assert.equal(first.metrics!.issuesOpen, 14);
      assert.deepEqual(
        first.projects!.map((project) => [project.label, project.note]),
        [
          ["Alpha", null],
          ["Beta", "could not be read, not in the total"],
          ["example-org/gamma", "could not be read, not in the total"],
        ],
      );
      // Once read, a repository that stops answering keeps its last numbers.
      setRepos({ "example-org/alpha": alpha, "example-org/beta": beta });
      await refresh();
      setRepos({ "example-org/alpha": alpha });
      await refresh();
      const later = (await row())!;
      assert.equal(later.metrics!.issuesOpen, 20);
      assert.equal(later.projects![1]!.state, "stale");
      assert.match((await cli()).stdout, /Beta .*6 open issues.*last read 1h ago/);
    },
  );

  withCoordinators(
    "the queue counts what passed and what was merged, each repository once",
    async ({ bb, cli, on, row, queue, refresh }) => {
      const merged = [
        [iso(80), iso(30)],
        [iso(9), iso(23)],
        [iso(5), iso(1)],
      ];
      setRepos({
        "example-org/alpha": { ...alpha, running: 3, greenDraft: 1, merged },
        "example-org/beta": beta,
        "example-org/gamma": gamma,
      });
      assert.equal((await queue()).pulls, null);
      assert.equal((await queue()).mergedLastDay, null);
      await on("pm");
      await on("other");
      await cli("pm", "--projects", "Alpha,Beta,example-org/gamma");
      writeFileSync(join(dir, "log"), "");
      await refresh();
      // As before: one query for the counts and two searches for each repository.
      assert.equal(readFileSync(join(dir, "log"), "utf8").trim().split("\n").length, 9);
      const known = await queue();
      assert.deepEqual(known.pulls, { open: 6, draft: 4, failing: 3, draftFailing: 3, passing: 3 });
      assert.equal(known.mergedLastDay, 3);
      const own = (await row())!.metrics!;
      assert.deepEqual([own.prPassing, own.prMergedLastDay], [2, 2]);

      // What was stored before these two were counted says nothing about them.
      await cli("pm", "--projects", "auto");
      const key = "decisions:coordinator-metrics:v2";
      const stored = (await bb.storage.kv.get(key)) as Record<string, Record<string, unknown>>;
      delete stored.proj_a!.prDraftFailing;
      delete stored.proj_a!.prPassing;
      delete stored.proj_a!.prMergedLastDay;
      await bb.storage.kv.set(key, stored);
      const older = await queue();
      assert.deepEqual(older.pulls, {
        open: 6,
        draft: 2,
        failing: 1,
        draftFailing: null,
        passing: null,
      });
      assert.equal(older.mergedLastDay, null);
    },
  );

  withCoordinators(
    "merged ones are unknown, not none, when the search for them fails",
    async ({ queue, refresh }) => {
      setRepos({ "example-org/alpha": { ...alpha, searchFails: true } });
      await refresh();
      const { pulls, mergedLastDay } = await queue();
      assert.equal(pulls!.passing, 2);
      assert.equal(mergedLastDay, null);
    },
  );

  withCoordinators(
    "Personal leaves listed projects to the coordinator that lists them",
    async (loaded) => {
      const { cli, on, row } = loaded;
      await on("pm");
      assert.equal((await row("pm"))!.openThreads, 3);
      await cli("--projects", "Alpha,Alpha docs,Beta");
      const personal = (await row("pm"))!;
      assert.equal(personal.threadStats!.scope, "personal");
      assert.equal(personal.openThreads, 0);
    },
  );
});
