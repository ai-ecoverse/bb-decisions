import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { after, before, describe, it } from "node:test";
import { createFakePluginHost, makeThreadResponse } from "@get-bb/plugin-sdk/testing";
import plugin from "../server.ts";
import type { CoordinatorRow } from "../lib/decisions-contract.ts";
import { checkMinute } from "../lib/coordinator-check.ts";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

// A `gh` that answers from a file: no test here may reach GitHub.
const GH = `#!${process.execPath}
const fs = require("node:fs"), path = require("node:path");
const query = process.argv.find((arg) => arg.startsWith("query="));
if (process.argv.includes("--version")) process.exit(0);
const named = query && query.match(/repository\\(owner: "([^"]+)", name: "([^"]+)"\\)/);
const repos = JSON.parse(fs.readFileSync(path.join(__dirname, "repos.json"), "utf8"));
const repo = named && repos[named[1] + "/" + named[2]];
if (!repo || !query.includes("history(")) { console.error("gh: Not Found (HTTP 404)"); process.exit(1); }
console.log(JSON.stringify({ data: { repository: {
  defaultBranchRef: { target: { history: { nodes: repo.commits ?? [] } } },
  issues: { nodes: repo.issues ?? [] }, pullRequests: { nodes: repo.pulls ?? [] } } } }));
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

const setRepos = (repos: Record<string, unknown>) =>
  writeFileSync(join(dir, "repos.json"), JSON.stringify(repos));
const ago = (time: number) => new Date(Date.now() - time).toISOString();
const person = { login: "someone", kind: "User" };
const bot = { login: "renovate", kind: "Bot" };

type Automation = { id: string; projectId: string; [key: string]: unknown };

async function load(settings: Record<string, string> = {}) {
  const now = Date.now();
  const thread = (id: string, projectId: string, extra = {}) =>
    makeThreadResponse({
      id,
      projectId,
      title: id,
      parentThreadId: null,
      status: "idle",
      createdAt: now - 3 * HOUR,
      latestAttentionAt: now - 3 * HOUR,
      updatedAt: now - 3 * HOUR,
      ...extra,
    });
  const threads = new Map(
    [
      thread("fresh", "proj_a"),
      thread("wide", "proj_b"),
      thread("pm", "proj_personal"),
      thread("worker", "proj_a", { parentThreadId: "fresh" }),
    ].map((item) => [item.id, item]),
  );
  const metadata = new Map<string, Record<string, unknown>>([
    ["wide", { coordinatorOverride: "on", coordinatorProjects: ["proj_b", "example-org/gamma"] }],
    ["pm", { coordinatorOverride: "on" }],
  ]);
  const automations: Automation[] = [];
  const sent: Array<{ threadId: string; text: string }> = [];
  const state = { automationsFail: false, sendFails: false };
  const project = (id: string, name: string, gitRemoteUrl: string | null) => ({
    id,
    name,
    kind: id === "proj_personal" ? "personal" : "standard",
    gitRemoteUrl,
  });
  const calls: Record<string, (input: never) => unknown> = {
    automations_create: (input: Automation) => {
      const automation = { ...input, id: `auto_${automations.length + 1}` };
      automations.push(automation);
      return automation;
    },
    automations_list: ({ projectId }: { projectId: string }) =>
      automations.filter((automation) => automation.projectId === projectId),
    automations_delete: ({ automationId }: { automationId: string }) => {
      const index = automations.findIndex(({ id }) => id === automationId);
      if (index < 0) throw new Error("Automation not found");
      automations.splice(index, 1);
      return { ok: true };
    },
    automations_overview: () => ({ automations: [] }),
  };
  const { bb, harness } = createFakePluginHost({
    pluginId: "decisions",
    settings,
    agentSkillIds: ["configure-gtd-naming"],
    sdk: {
      subscribe: () => () => {},
      plugins: {
        callRpc: async ({ method, input }: { method: string; input?: unknown }) => {
          if (state.automationsFail) throw new Error("automations is off");
          return calls[method]!(input as never) as never;
        },
        list: async () => ({ plugins: [] }) as never,
      },
      projects: {
        list: async () =>
          [
            project("proj_personal", "Personal", null),
            project("proj_a", "Alpha", "https://github.com/example-org/alpha.git"),
            project("proj_docs", "Alpha docs", "git@github.com:Example-Org/alpha.git"),
            project("proj_b", "Beta", "https://github.com/example-org/beta"),
            project("proj_c", "Gamma", "https://github.com/example-org/gamma"),
            project("proj_plain", "Notes", null),
          ] as never,
      },
      threads: {
        interactions: { list: async () => [] },
        get: async ({ threadId }) => threads.get(threadId)!,
        list: async (args) =>
          (args.archived ? [] : [...threads.values()])
            .filter((item) => !args.threadIds || args.threadIds.includes(item.id))
            .slice(args.offset ?? 0),
        count: async () => ({ total: 0 }),
        promptHistory: async () => [],
        output: async () => ({ output: "Done." }),
        update: async ({ threadId, title }) => {
          const next = { ...threads.get(threadId)!, title: title ?? null };
          threads.set(threadId, next);
          return next as never;
        },
        send: async ({ threadId, input }: { threadId: string; input: unknown }) => {
          if (state.sendFails) throw new Error("no room");
          sent.push({ threadId, text: (input as Array<{ text: string }>)[0]!.text });
          return {} as never;
        },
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
  const rpc = async <T>(method: string, input: unknown) =>
    (await harness.behavior.callRpc(method, input)) as T;
  const cli = (...args: string[]) => harness.behavior.runCli(args, {});
  const check = async (...args: string[]) =>
    (await cli("coordinator-check", "fresh", ...args)).stdout.trim();
  /** Sets the time of the last reminder, as if it had gone out then. */
  const lastReminder = async (time: number) => {
    const key = "coordinator-check:v1:fresh";
    const stored = (await bb.storage.kv.get(key)) as Record<string, unknown>;
    await bb.storage.kv.set(key, { ...stored, remindedAt: Date.now() - time });
  };
  const change = (id: string, extra: Record<string, unknown>) =>
    threads.set(id, { ...threads.get(id)!, ...extra } as never);
  return {
    harness,
    rpc,
    cli,
    check,
    lastReminder,
    change,
    threads,
    metadata,
    automations,
    sent,
    state,
  };
}

type Loaded = Awaited<ReturnType<typeof load>>;
const withPlugin = (
  name: string,
  run: (loaded: Loaded) => Promise<void>,
  settings?: Record<string, string>,
) =>
  it(name, async () => {
    const loaded = await load(settings);
    try {
      await run(loaded);
    } finally {
      await loaded.harness.lifecycle.dispose();
    }
  });

/** A coordinator whose last reminder is two hours old, in a repository without news. */
const withCheck = (name: string, run: (loaded: Loaded) => Promise<void>) =>
  withPlugin(name, async (loaded) => {
    setRepos({ "example-org/alpha": {} });
    await loaded.rpc("startCoordinator", { threadId: "fresh" });
    await loaded.lastReminder(2 * HOUR);
    await run(loaded);
  });

type Setup = { title: string; brief: string; coordinators: string[] };

describe("starting a coordinator", () => {
  withPlugin("a project's setup has its brief and who looks after it", async ({ rpc }) => {
    const alpha = await rpc<Setup>("coordinatorSetup", { projectId: "proj_a" });
    assert.equal(alpha.title, "Alpha Coordinator");
    assert.match(
      alpha.brief,
      /coordinator for Alpha\*\* \(bb project proj_a, repository example-org\/alpha\)/,
    );
    assert.doesNotMatch(alpha.brief, /{{/);
    assert.deepEqual(alpha.coordinators, []);
    const gamma = await rpc<Setup>("coordinatorSetup", { projectId: "proj_c" });
    assert.deepEqual(gamma.coordinators, ["wide"], "covered through the list of another project");
    const plain = await rpc<Setup>("coordinatorSetup", { projectId: "proj_plain" });
    assert.match(plain.brief, /none on GitHub/);
  });

  withPlugin(
    "the user's own brief replaces the one that comes along",
    async ({ rpc }) => {
      const { brief } = await rpc<Setup>("coordinatorSetup", { projectId: "proj_a" });
      assert.equal(brief, "Look after Alpha, {{whatever}} else.");
    },
    { coordinatorBrief: "Look after {{ project }}, {{whatever}} else.\n" },
  );

  withPlugin("starting marks, names and checks it, once", async (loaded) => {
    const { rpc, threads, automations } = loaded;
    const first = await rpc<{ ok: boolean; title: string; hasCheck: boolean }>("startCoordinator", {
      threadId: "fresh",
    });
    assert.deepEqual(first, { ok: true, title: "Alpha Coordinator", hasCheck: true });
    assert.equal(threads.get("fresh")!.title, "Alpha Coordinator");
    assert.equal(automations.length, 1);
    const [automation] = automations;
    assert.equal(automation!.createdByThreadId, "fresh");
    assert.deepEqual(automation!.trigger, {
      triggerType: "schedule",
      cron: `${checkMinute("fresh")} * * * *`,
      timezone: "UTC",
    });
    assert.match((automation!.execution as { script: string }).script, /coordinator-check fresh/);
    assert.deepEqual(await rpc("startCoordinator", { threadId: "fresh" }), first);
    assert.equal(automations.length, 1);

    const { coordinators } = await rpc<{ coordinators: CoordinatorRow[] }>("listCoordinators", {});
    const covered = new Map(coordinators.map((row) => [row.threadId, row.projectIds]));
    assert.deepEqual(covered.get("fresh"), ["proj_a", "proj_docs"], "a second checkout counts");
    assert.deepEqual(covered.get("wide"), ["proj_b", "proj_c"]);
    assert.deepEqual(covered.get("pm"), []);
  });

  withPlugin("a name that says what it does stays", async ({ rpc, change, threads }) => {
    change("fresh", { title: "Alpha releases coordinator" });
    await rpc("startCoordinator", { threadId: "fresh" });
    assert.equal(threads.get("fresh")!.title, "Alpha releases coordinator");
  });

  withPlugin("without automations it is a coordinator without a check", async (loaded) => {
    loaded.state.automationsFail = true;
    const result = await loaded.rpc<{ ok: boolean; hasCheck: boolean; reason: string }>(
      "startCoordinator",
      { threadId: "fresh" },
    );
    assert.equal(result.ok, true);
    assert.equal(result.hasCheck, false);
    assert.match(result.reason, /automations is off/);
    assert.equal(loaded.metadata.get("fresh")!.coordinatorOverride, "on");
  });

  withPlugin("a worker can't be one", async ({ rpc, automations }) => {
    const result = await rpc<{ ok: boolean }>("startCoordinator", { threadId: "worker" });
    assert.equal(result.ok, false);
    assert.equal(automations.length, 0);
  });

  withPlugin("the CLI starts one and prints the brief", async ({ cli, automations }) => {
    const brief = await cli("coordinator-brief", "proj_c");
    assert.match(brief.stdout, /coordinator for Gamma/);
    assert.match(brief.stderr ?? "", /wide/);
    const started = await cli("coordinator", "fresh", "--start");
    assert.match(started.stdout, /Alpha Coordinator: checked every hour/);
    assert.equal(automations.length, 1);
  });
});

describe("the hourly check", () => {
  it("spreads coordinators over the hour, away from the full five minutes", () => {
    const minutes = Array.from({ length: 200 }, (_, index) => checkMinute(`thr_${index}`));
    assert.ok(minutes.every((minute) => minute > 0 && minute < 60 && minute % 5 !== 0));
    assert.ok(new Set(minutes).size > 40);
  });

  withCheck("leaves a quiet project alone, and a bot is no news", async ({ check, sent }) => {
    setRepos({
      "example-org/alpha": {
        commits: [
          { messageHeadline: "chore(release): 1.2.3", author: { name: "Someone", user: person } },
          { messageHeadline: "fix: bump", author: { name: "renovate[bot]", user: null } },
        ],
        issues: [{ updatedAt: ago(HOUR), author: bot }],
        pulls: [{ updatedAt: ago(3 * HOUR), author: person }],
      },
    });
    assert.equal(await check(), "Skipped: quiet.");
    assert.equal(sent.length, 0);
  });

  withCheck("reminds once of news, and only counts what went out", async (loaded) => {
    const { check, sent, state } = loaded;
    setRepos({ "example-org/alpha": { issues: [{ updatedAt: ago(HOUR), author: person }] } });
    assert.equal(await check("--dry-run"), "Would remind: news.");
    state.sendFails = true;
    await assert.rejects(async () => {
      const result = await loaded.cli("coordinator-check", "fresh");
      if (result.exitCode !== 0) throw new Error(result.stderr);
    });
    state.sendFails = false;
    assert.equal(await check(), "Reminded: news.");
    assert.equal(sent.length, 1);
    assert.match(
      sent[0]!.text,
      /^Coordinator check \(automated reminder\)\. Projects: example-org\/alpha\./,
    );
    assert.doesNotMatch(sent[0]!.text, /{{/);
    assert.equal(await check(), "Skipped: quiet.");
  });

  withCheck("waits for a coordinator that works or has a message waiting", async (loaded) => {
    const { check, change, lastReminder } = loaded;
    await lastReminder(2 * DAY);
    change("fresh", { status: "active" });
    assert.equal(await check(), "Skipped: at work.");
    change("fresh", { status: "idle", queuedWork: "waiting" });
    assert.equal(await check(), "Skipped: a message to it still waits.");
    change("fresh", { queuedWork: "none", latestAttentionAt: Date.now() - 60_000 });
    assert.equal(await check("--dry-run"), "Would remind: a day since the last reminder.");
    await lastReminder(2 * HOUR);
    assert.equal(await check(), "Skipped: worked within the hour.");
  });

  withCheck("reminds of a worker that failed or fell silent, once", async (loaded) => {
    const { check, change } = loaded;
    change("fresh", { latestAttentionAt: Date.now() - 60_000 });
    change("worker", { status: "active", updatedAt: Date.now() - 2.5 * HOUR });
    assert.equal(await check("--dry-run"), "Would remind: 1 worker in trouble.");
    change("worker", { status: "error", statusChangedAt: Date.now() - HOUR });
    assert.equal(await check(), "Reminded: 1 worker in trouble.");
    assert.equal(await check(), "Skipped: worked within the hour.");
  });

  withCheck("doesn't take silence from GitHub for a quiet project", async (loaded) => {
    setRepos({});
    assert.equal(await loaded.check(), "Skipped: GitHub did not answer.");
    await loaded.lastReminder(4 * HOUR);
    assert.equal(await loaded.check(), "Reminded: GitHub did not answer.");
  });

  withCheck("ends with the coordinator", async ({ check, threads, automations }) => {
    threads.delete("fresh");
    assert.equal(await check("--dry-run"), "Would end: no open coordinator.");
    assert.equal(automations.length, 1);
    assert.equal(await check(), "Ended: no open coordinator.");
    assert.equal(automations.length, 0);
  });

  withCheck("ends when the thread is taken off", async ({ rpc, automations }) => {
    await rpc("setCoordinator", { threadId: "fresh", value: "off" });
    assert.equal(automations.length, 0);
  });
});
