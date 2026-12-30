import assert from "node:assert/strict";
import { mkdtemp, readdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it, mock } from "node:test";
import { createFakePluginHost, makeThreadResponse } from "@get-bb/plugin-sdk/testing";
import plugin from "../server.ts";
import type { ProjectIssues, WorkSearch } from "../lib/decisions-contract.ts";

const node = (typename: string, number: number, title: string) => ({
  __typename: typename,
  number,
  title,
  url: `https://github.com/example/garden/${typename === "Issue" ? "issues" : "pull"}/${number}`,
  state: "OPEN",
  updatedAt: new Date(number * 1000).toISOString(),
  isDraft: false,
  repository: { nameWithOwner: "example/garden" },
});

const thread = (id: string, extra: Record<string, unknown>) =>
  makeThreadResponse({
    id,
    projectId: "proj_garden",
    title: id,
    visibility: "visible",
    archivedAt: null,
    latestAttentionAt: 1,
    ...extra,
  } as never);

async function withSearch(
  run: (
    app: ReturnType<typeof createFakePluginHost>["harness"],
    asked: () => Promise<string[]>,
  ) => Promise<void>,
  origin = async () => ({ owner: "example", repo: "garden" }),
) {
  const folder = await mkdtemp(join(tmpdir(), "fake-gh-"));
  const nodes = [
    node("PullRequest", 12, "Water the roses"),
    node("PullRequest", 9, "Prune the roses"),
    node("Issue", 4, "Roses wilt"),
  ];
  const reply = JSON.stringify({
    data: {
      found: { issueCount: 3, nodes },
      repository: {
        nameWithOwner: "me/garden",
        hasIssuesEnabled: true,
        issues: {
          nodes: [{ ...node("Issue", 4, "Mine"), repository: { nameWithOwner: "me/garden" } }],
        },
        parent: null,
      },
    },
  });
  // The searches run at the same time, so each call has a file of its own.
  await writeFile(
    join(folder, "gh"),
    `#!/bin/sh\nprintf '%s' "$*" > "${folder}/asked.$$"\ncat <<'END'\n${reply}\nEND\n`,
    { mode: 0o755 },
  );
  const path = process.env.PATH;
  process.env.PATH = `${folder}:${path}`;
  const open = [
    thread("thr_old", { environmentId: "env_a", latestAttentionAt: 1 }),
    thread("thr_new", { environmentId: "env_a", latestAttentionAt: 5 }),
    thread("thr_hidden", { environmentId: "env_a", latestAttentionAt: 9, visibility: "hidden" }),
    thread("thr_issue", { title: "Look into #4" }),
  ];
  const settled = [thread("thr_settled", { environmentId: "env_b", archivedAt: 7 })];
  const { bb, harness } = createFakePluginHost({
    pluginId: "decisions",
    agentSkillIds: ["configure-gtd-naming"],
    experimental_callHostRpc: origin,
    sdk: {
      subscribe: () => () => {},
      projects: {
        get: async () =>
          ({ sources: [{ hostId: "host_shed", path: "/garden", isDefault: true }] }) as never,
        list: async () =>
          [
            {
              id: "proj_garden",
              name: "Garden",
              kind: "standard",
              gitRemoteUrl: "git@github.com:example/garden.git",
            },
            {
              id: "proj_shed",
              name: "Shed",
              kind: "standard",
              gitRemoteUrl: "https://github.com/example/shed",
            },
          ] as never,
      },
      threads: {
        list: async (args) =>
          (args.archived ? settled : open).filter(
            (row) => !args.environmentId || row.environmentId === args.environmentId,
          ) as never,
      },
    },
  });
  try {
    await plugin(bb);
    const index = bb.storage
      .database()
      .prepare(
        `INSERT INTO thread_pr_index VALUES (?, 'example', 'garden', ?, 'Roses', ?, 'open', 'none', 1)`,
      );
    index.run("env_a", 12, "https://github.com/example/garden/pull/12");
    index.run("env_b", 9, "https://github.com/example/garden/pull/9");
    // However slow the machine is, no search is given up as late.
    mock.timers.enable({ apis: ["setTimeout"] });
    await run(harness, async () => {
      const calls = (await readdir(folder)).filter((name) => name.startsWith("asked."));
      return Promise.all(calls.map((name) => readFile(join(folder, name), "utf8")));
    });
  } finally {
    mock.timers.reset();
    await harness.lifecycle.dispose();
    process.env.PATH = path;
  }
}

describe("searching pull requests and issues", () => {
  it("names the thread that works on each, an open one first", async () => {
    await withSearch(async ({ behavior }, asked) => {
      const answer = (await behavior.callRpc("searchWork", { query: "roses" })) as WorkSearch;
      assert.equal(answer.failure, null);
      assert.deepEqual(
        answer.results.map(({ kind, number, threadId }) => [kind, number, threadId]),
        [
          ["pull", 12, "thr_new"],
          ["pull", 9, "thr_settled"],
          ["issue", 4, "thr_issue"],
        ],
      );
      // The one without an open thread doesn't hold up the other.
      const searches = (await asked()).filter((call) => call.includes("repo:"));
      assert.equal(searches.length, 2);
      assert.ok(searches.every((search) => search.split("repo:").length === 2));
    });
  });

  it("prints them as a command", async () => {
    await withSearch(async ({ behavior }) => {
      const found = await behavior.runCli(["search", "roses", "--limit", "2"]);
      assert.equal(found.exitCode, 0);
      assert.match(found.stdout, /PR example\/garden#12 \(open\) Water the roses\n.*thr_new/);
      assert.match(found.stdout, /There are more/);
      assert.equal((await behavior.runCli(["search", "r"])).exitCode, 2);
    });
  });
});

describe("the issues of a project", () => {
  it("come from the fork its checkout has as origin, not from what bb has on record", async () => {
    await withSearch(
      async ({ behavior }, asked) => {
        const answer = (await behavior.callRpc("listIssues", {
          projectId: "proj_garden",
        })) as ProjectIssues;
        assert.equal(answer.repo, "me/garden");
        assert.deepEqual(
          answer.results.map(({ title, threadId }) => [title, threadId]),
          [["Mine", "thr_issue"]],
        );
        assert.match((await asked()).join("\n"), /owner: "me", name: "garden"/);
      },
      async () => ({ owner: "me", repo: "garden" }),
    );
  });

  it("come from the repository on record while the machine is away", async () => {
    await withSearch(
      async ({ behavior }, asked) => {
        await behavior.callRpc("listIssues", { projectId: "proj_garden" });
        assert.match((await asked()).join("\n"), /owner: "example", name: "garden"/);
      },
      async () => Promise.reject(new Error("away")),
    );
  });
});
