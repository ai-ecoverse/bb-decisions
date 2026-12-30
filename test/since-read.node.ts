import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setImmediate as nextTurn } from "node:timers/promises";
import { after, before, describe, it } from "node:test";
import { createFakePluginHost, makeThreadResponse } from "@get-bb/plugin-sdk/testing";
import type { SinceRead } from "../lib/since-read-contract.ts";
import { barsOf } from "../lib/since-read.ts";
import { workSince } from "../lib/since-read-host.ts";
import plugin from "../server.ts";

const MINUTE = 60_000;

describe("the lines of a folder", () => {
  let cwd: string;
  let isEmpty = true;
  const day = (hour: number) => `2026-12-29T${String(hour).padStart(2, "0")}:00:00Z`;
  const git = (hour: number, ...args: string[]) =>
    execFileSync("git", args, {
      cwd,
      env: {
        ...process.env,
        GIT_CONFIG_GLOBAL: "/dev/null",
        GIT_AUTHOR_DATE: day(hour),
        GIT_COMMITTER_DATE: day(hour),
      },
    });
  const commit = async (hour: number, name: string, text: string) => {
    await writeFile(join(cwd, name), text);
    git(hour, "add", name);
    // Without "git commit", which some machines wrap in tools of their own.
    const parent = isEmpty ? [] : ["-p", "HEAD"];
    isEmpty = false;
    const tree = git(hour, "write-tree").toString().trim();
    const made = git(hour, "commit-tree", tree, ...parent, "-m", name)
      .toString()
      .trim();
    git(hour, "update-ref", "HEAD", made);
  };
  const since = (hour: number) =>
    workSince({ cwd, since: Date.parse(day(hour)) }, new AbortController().signal);

  before(async () => {
    cwd = await mkdtemp(join(tmpdir(), "since-read-"));
    git(1, "init", "-qb", "main");
    git(1, "config", "user.name", "Gardener");
    git(1, "config", "user.email", "gardener@example.com");
    await commit(1, "beds.txt", "one\ntwo\n");
    await commit(9, "others.txt", "of the others\n");
    git(9, "update-ref", "refs/remotes/origin/main", "HEAD");
    git(9, "checkout", "-qb", "work");
  });
  after(() => rm(cwd, { recursive: true, force: true }));

  it("leaves out what others wrote, what was read, and what a tool wrote", async () => {
    assert.deepEqual(await since(8), { commits: 0, added: 0, removed: 0 });
    await commit(10, "read.txt", "read\n");
    await commit(12, "beds.txt", "one\n2\nthree\n");
    // Pushed, it's still the thread's own.
    git(12, "update-ref", "refs/remotes/origin/work", "HEAD");
    assert.deepEqual(await since(11), { commits: 1, added: 2, removed: 1 });
    await commit(13, "bun.lock", "a\nb\nc\n");
    await commit(13, "made.txt", "x\n".repeat(5_001));
    assert.deepEqual(await since(11), { commits: 3, added: 2, removed: 1 });
  });

  it("has what isn't committed yet", async () => {
    await writeFile(join(cwd, "beds.txt"), "one\n2\n");
    await writeFile(join(cwd, "new.txt"), "a\nb");
    assert.deepEqual(await since(20), { commits: 0, added: 2, removed: 1 });
  });

  it("says nothing of a folder without Git", async () => {
    const signal = new AbortController().signal;
    assert.equal(await workSince({ cwd: join(cwd, "gone"), since: 0 }, signal), null);
  });
});

describe("listSinceRead", () => {
  const load = async (lastReadAt: number | null) => {
    const start = Date.now() - 60 * MINUTE;
    const events: Array<{ seq: number; createdAt: number; data: unknown }> = [];
    const add = (minute: number, type = "commandExecution") =>
      events.push({
        seq: events.length + 1,
        createdAt: start + minute * MINUTE,
        data: { item: { type } },
      });
    const pages: object[] = [];
    const line = { isOpen: Promise.resolve() };
    const thread = makeThreadResponse({
      id: "thr_a",
      projectId: "proj_garden",
      title: "Weeds",
      createdAt: start,
      lastReadAt,
      environmentPath: "/garden",
      environmentHostId: "host_shed",
    } as never);
    const { bb, harness } = createFakePluginHost({
      pluginId: "decisions",
      settings: { agentDecisionCards: true },
      agentSkillIds: ["configure-gtd-naming"],
      experimental_callHostRpc: async () => ({ commits: 1, added: 20, removed: 3 }),
      sdk: {
        subscribe: () => () => {},
        plugins: { list: async () => ({ plugins: [] }) as never },
        projects: { list: async () => [] },
        threads: {
          list: async () => [{ ...thread }],
          count: async () => ({ total: 0 }),
          events: {
            list: async (args: { afterSeq?: number; beforeSeq?: number; order: string }) => {
              pages.push(args);
              await line.isOpen;
              const some = events.filter(
                ({ seq }) => seq > (args.afterSeq ?? 0) && seq < (args.beforeSeq ?? Infinity),
              );
              return (args.order === "desc" ? some.reverse() : some).slice(0, 100);
            },
          },
        },
      },
    } as never);
    await plugin(bb);
    const list = async () => {
      const { threads } = (await harness.behavior.callRpc("listSinceRead", {
        threadIds: ["thr_a"],
      })) as { threads: SinceRead[] };
      return threads[0]!;
    };
    return { add, harness, line, list, pages, start, thread };
  };

  it("counts the calls since the last read, over pages, and then only the new ones", async (test) => {
    const now = Date.now();
    test.mock.timers.enable({ apis: ["Date"], now });
    const { add, list, pages, start, thread } = await load(now - 30 * MINUTE);
    for (let count = 0; count < 20; count++) add(10);
    for (let count = 0; count < 150; count++) add(40);
    add(41, "reasoning");
    const first = await list();
    assert.equal(first.calls, 150);
    assert.equal(first.since, start + 30 * MINUTE);
    assert.deepEqual(first.work, { commits: 1, added: 20, removed: 3 });
    assert.equal(first.bars[20], 150);
    assert.equal(pages.length, 2);

    add(59, "fileChange");
    // Nothing is asked anew right away.
    assert.equal((await list()).calls, 150);
    test.mock.timers.setTime(now + 30_000);
    assert.equal((await list()).calls, 151);
    assert.equal(pages.length, 3);

    thread.lastReadAt = start + 50 * MINUTE;
    assert.equal((await list()).calls, 1);
    assert.equal(pages.length, 4);
  });

  it("counts a call once when two ask at the same time", async (test) => {
    const now = Date.now();
    test.mock.timers.enable({ apis: ["Date"], now });
    const { add, line, list, start, thread } = await load(now - 30 * MINUTE);
    add(40);
    assert.equal((await list()).calls, 1);
    add(59);
    test.mock.timers.setTime(now + 30_000);
    let open = () => {};
    line.isOpen = new Promise((resolve) => (open = resolve));
    const first = list();
    await nextTurn();
    // The user looked into it in between.
    thread.lastReadAt = start + 35 * MINUTE;
    const second = list();
    await nextTurn();
    open();
    assert.deepEqual([(await first).calls, (await second).calls], [2, 2]);
  });

  it("goes back to the beginning of a thread that was never read", async () => {
    const { add, harness, list, start } = await load(null);
    add(0);
    add(5);
    const row = await list();
    assert.equal(row.since, start);
    assert.equal(row.calls, 2);
    const { stdout } = await harness.behavior.runCli(["since-read", "thr_a"]);
    assert.match(stdout!, /: 2 calls, 1 commits, \+20 -3 lines\n$/u);
  });
});

it("puts each call in its stretch, the last moment too", () => {
  const bars = barsOf([0, 999, 1_000, 60_000], 0, 60_000);
  assert.deepEqual([bars[0], bars[1], bars[59]], [2, 1, 1]);
});
