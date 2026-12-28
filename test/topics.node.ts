import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, it } from "node:test";
import { createFakePluginHost, makeThreadResponse } from "@get-bb/plugin-sdk/testing";
import plugin from "../server.ts";
import type { Suggestion, ThreadText, Topic } from "../lib/topics-contract.ts";
import { findTopics } from "../lib/topics.ts";
import { gardenThreads } from "./topic-threads.ts";

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;
const SERVER = "host_shed";
const NAMES = [
  "Bird camera",
  "Greenhouse vents",
  "Seed catalogue",
  "Shed lock, key card",
  "Watering plan",
];

let dispose = async () => {};
afterEach(() => dispose());

const said = (text: string, extra: Record<string, unknown> = {}) => ({
  initiator: "user",
  source: "tell",
  input: [{ type: "text", text }],
  ...extra,
});

/**
 * A Claude Code that finds the second topic mixed, so that no test asks the real one.
 * Returns its folder, and what it was asked.
 */
function fakeClaude() {
  const folder = mkdtempSync(join(tmpdir(), "fake-claude-"));
  const names = ["Climate under glass", "Odds and ends", "Topic 2", "Topic 3", "Topic 4"];
  const answer = names.map((name, id) => ({ id, name, mixed: id === 1 }));
  writeFileSync(
    join(folder, "claude"),
    `#!/bin/sh
if [ "$1" = --version ]; then exit; fi
{ cat; printf '\\036'; } >> "${folder}/prompts"
if [ -e "${folder}/broken" ]; then exit 1; fi
echo '${JSON.stringify(answer)}'
`,
    { mode: 0o755 },
  );
  const file = join(folder, "prompts");
  const prompts = () =>
    existsSync(file) ? readFileSync(file, "utf8").split("\u001e").slice(0, -1) : [];
  return { folder, prompts, breakClaude: () => writeFileSync(join(folder, "broken"), "") };
}

/** A bb with the garden's threads: work on the greenhouse is new, all other goes on for weeks. */
async function load(settings: Record<string, string> = {}) {
  const now = Date.now();
  const threads = new Map<string, ReturnType<typeof makeThreadResponse>>();
  const requests = new Map<string, Array<{ seq: number; createdAt: number; data: unknown }>>();
  const reads: Array<[threadId: string, afterSeq: number]> = [];
  const asked: Array<{ hostId: string; threads: ThreadText[] }> = [];
  const state = {
    isServerUp: true,
    whileReading: async (_threadId: string) => {},
    whileFinding: async () => {},
  };
  const add = (id: string, extra: Record<string, unknown> = {}) => {
    const thread = {
      id,
      projectId: "proj_garden",
      title: id,
      visibility: "visible",
      archivedAt: null,
      createdAt: now - 40 * DAY_MS,
      latestAttentionAt: now - HOUR_MS,
      ...extra,
    };
    threads.set(id, makeThreadResponse(thread as never));
  };
  /** Gives a thread work, and it has news. */
  const give = (id: string, data: unknown, daysAgo = 0) => {
    const list = requests.get(id) ?? [];
    list.push({ seq: 10 * (list.length + 1), createdAt: now - daysAgo * DAY_MS - 1, data });
    requests.set(id, list);
    const thread = threads.get(id)!;
    Object.assign(thread, { latestAttentionAt: thread.latestAttentionAt + 1 });
  };
  for (const [index, { id, subject, title, brief }] of gardenThreads().entries()) {
    const isNew = subject === "greenhouse";
    add(id, {
      title,
      projectId: subject === "birds" && index % 2 === 0 ? "proj_birds" : "proj_garden",
      archivedAt: index % 3 === 0 ? now - DAY_MS : null,
    });
    const daysAgo = isNew ? [3, 0] : [22, 15, 8, 1].map((day) => day + (index % 5));
    for (const [turn, days] of daysAgo.entries()) {
      give(id, said(turn === 0 ? brief : `Done by the ${id}.`, { initiator: "agent" }), days);
    }
  }

  const created = createFakePluginHost({
    pluginId: "decisions",
    agentSkillIds: ["configure-gtd-naming"],
    settings,
    experimental_callHostRpc: async (call: { hostId: string; method: string; input: unknown }) => {
      assert.equal(call.method, "findTopics");
      const given = call.input as { now: number; threads: ThreadText[] };
      asked.push({ hostId: call.hostId, threads: given.threads });
      await state.whileFinding();
      return findTopics(given, async () => {});
    },
    sdk: {
      subscribe: () => () => {},
      plugins: { list: async () => ({ plugins: [] }) as never },
      system: { config: async () => ({ primaryHostId: SERVER }) as never },
      hosts: {
        list: async () =>
          [
            { id: "host_laptop", status: "connected" },
            { id: SERVER, status: state.isServerUp ? "connected" : "disconnected" },
          ] as never,
      },
      projects: {
        list: async () =>
          [
            { id: "proj_garden", name: "Garden", kind: "standard", gitRemoteUrl: null },
            { id: "proj_birds", name: "Aviary", kind: "standard", gitRemoteUrl: null },
          ] as never,
      },
      threads: {
        list: async (query: { threadIds?: string[]; archived?: boolean; offset?: number } = {}) =>
          (query.offset ?? 0) > 0
            ? []
            : [...threads.values()].filter(
                (thread) =>
                  (query.threadIds?.includes(thread.id) ?? true) &&
                  (query.archived === undefined || query.archived === (thread.archivedAt !== null)),
              ),
        count: async () => ({ total: 0 }) as never,
        promptHistory: async () => [] as never,
        output: async () => ({ output: null }) as never,
        experimental_listPluginMetadata: async () => ({ threads: [] }) as never,
        events: {
          list: async ({ threadId, afterSeq = 0 }: { threadId: string; afterSeq?: number }) => {
            reads.push([threadId, afterSeq]);
            await state.whileReading(threadId);
            return (requests.get(threadId) ?? []).filter(({ seq }) => seq > afterSeq) as never;
          },
        },
      },
    },
  } as never);
  let { harness } = created;
  const claude = fakeClaude();
  const path = process.env.PATH;
  process.env.PATH = `${claude.folder}:${path}`;
  dispose = async () => {
    process.env.PATH = path;
    await harness.lifecycle.dispose();
  };
  await plugin(created.bb as never);
  const listTopics = async (input = {}) =>
    (await harness.callRpc("listTopics", input)) as { topics: Topic[]; foundAt: number | null };
  const words = async () =>
    (await harness.callRpc("listWords", {})) as { words: string[]; foundAt: number | null };
  return {
    threads,
    reads,
    asked,
    prompts: claude.prompts,
    breakClaude: claude.breakClaude,
    state,
    add,
    give,
    find: () => harness.runSchedule("topics"),
    listTopics,
    words,
    /** All topics there are, by name, as somebody would get them who types their first letters. */
    named: async () => {
      const letters = await Promise.all(
        [..."abcdefghijklmnopqrstuvwxyz"].map((one) => suggest(one)),
      );
      const topics = letters.flat().flatMap(({ topic }) => topic ?? []);
      return new Map(topics.map((topic) => [topic.name, topic]));
    },
    suggest,
    texts: async (query: string) => (await suggest(query)).map(({ text }) => text),
    cli: (...argv: string[]) => harness.behavior.runCli(argv),
    set: (values: Record<string, string>) => harness.setSettings(values),
    remove: (id: string) => {
      const thread = threads.get(id)!;
      threads.delete(id);
      return harness.emitThreadEvent("thread.deleted", { thread });
    },
    warnings: () =>
      harness.inspection.logEntries
        .filter(({ level }) => level === "warn")
        .map(({ message }) => message),
    told: () =>
      harness.inspection.experimental_rpcInvalidations.filter((tags) => tags?.includes("topics")),
    stored: () =>
      (
        created.bb.storage
          .database()
          .prepare(`SELECT thread_id FROM topic_threads ORDER BY thread_id`)
          .all() as Array<{ thread_id: string }>
      ).map((row) => row.thread_id),
    reload: async () => {
      ({ harness } = await harness.lifecycle.reload(plugin));
    },
  };
  async function suggest(query: string) {
    const answer = await harness.callRpc("suggestSearch", { query });
    return (answer as { suggestions: Suggestion[] }).suggestions;
  }
}

describe("rising topics", () => {
  it("are found on the bb server's own machine, from what the threads are about", async () => {
    const { listTopics, words, suggest, named, find, asked, told, threads } = await load();
    assert.deepEqual(await listTopics(), { topics: [], foundAt: null });
    assert.deepEqual(await suggest("gre"), []);
    assert.deepEqual(await words(), { words: [], foundAt: null });
    await find();
    assert.ok((await words()).words.includes("greenhouse"));
    assert.deepEqual(
      asked.map(({ hostId, threads: given }) => [hostId, given.length]),
      [[SERVER, threads.size]],
    );
    assert.deepEqual(told(), [["topics"]]);

    const { topics, foundAt } = await listTopics();
    assert.ok(Date.now() - foundAt! < 60_000);
    const [rising] = topics;
    assert.deepEqual(
      topics.map(({ name, phrase, threadsThisWeek }) => [name, phrase, threadsThisWeek]),
      [["Greenhouse vents", "greenhouse vents", 8]],
    );
    assert.deepEqual(rising!.days, [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 8, 0, 0, 8]);
    assert.deepEqual(rising!.projectIds, ["proj_garden"]);
    // Settled threads count as well.
    assert.ok(rising!.threadIds.some((id) => threads.get(id)!.archivedAt !== null));

    const all = await named();
    assert.deepEqual([...all.keys()].sort(), NAMES);
    assert.deepEqual([...all.get("Bird camera")!.projectIds].sort(), ["proj_birds", "proj_garden"]);
    assert.deepEqual((await suggest("gre"))[0], {
      text: "Greenhouse vents",
      threads: rising!.threadIds.length,
      topic: rising,
    });
  });

  it("stay as they were while that machine is away, and after a restart", async () => {
    const { listTopics, find, state, asked, reload } = await load();
    await find();
    const before = await listTopics();
    state.isServerUp = false;
    await assert.rejects(find(), /isn't connected/u);
    assert.equal(asked.length, 1);
    assert.deepEqual(await listTopics(), before);
    await reload();
    assert.deepEqual(await listTopics(), before);
  });

  it("go on with what is known of threads that can't be read", async () => {
    const { find, listTopics, named, give, state, reads, warnings } = await load();
    const readAll = state.whileReading;
    state.whileReading = async () => {
      throw new Error("The server is busy.");
    };
    await assert.rejects(find(), /^Error: 40 of 40 threads could not be read: .*busy/u);
    assert.equal((await listTopics()).foundAt, null);
    state.whileReading = readAll;
    await find();
    const groups = async () =>
      [...(await named())].map(([name, { id, threadIds }]) => [name, id, [...threadIds].sort()]);
    const before = await groups();
    assert.deepEqual(before.map(([name]) => name).sort(), NAMES);

    give("thr_seeds_0", said("Also list the peas."));
    state.whileReading = async () => {
      throw new Error("The server is busy.");
    };
    await find();
    assert.deepEqual(await groups(), before);
    assert.match(warnings().at(-1)!, /^topics: 1 of 40 threads could not be read: .*busy/u);
    state.whileReading = readAll;
    reads.length = 0;
    await find();
    assert.deepEqual(reads, [["thr_seeds_0", 40]]);
  });

  it("keep their ids, and only what is new is read", async () => {
    const { named, find, reads, add, give, threads } = await load();
    await find();
    const before = await named();
    assert.deepEqual(new Set(reads.map(([id]) => id)), new Set(threads.keys()));
    reads.length = 0;
    await find();
    assert.deepEqual(reads, []);
    give("thr_seeds_0", said("Also list the peas."));
    add("thr_seeds_new", { title: "Seed catalogue without beans" });
    give("thr_seeds_new", said("Leave the beans out."));
    await find();
    assert.deepEqual(reads, [
      ["thr_seeds_0", 40],
      ["thr_seeds_new", 0],
    ]);
    const after = await named();
    for (const [name, { id }] of before) assert.equal(after.get(name)!.id, id, name);
    assert.ok(after.get("Seed catalogue")!.threadIds.includes("thr_seeds_new"));
  });

  it("know what the user typed from what programs sent", async () => {
    const { find, asked, give } = await load();
    const given: Array<[text: string, extra?: Record<string, unknown>]> = [
      ["Paint the pergola blue."],
      ["And a bench for it.", { originPluginId: "audio" }],
      ["Water the lawn.", { initiator: "agent" }],
      ["Mow the lawn.", { originPluginId: "github" }],
      ["Rake the lawn.", { source: "spawn" }],
      ["[bb automation] Check the lawn."],
      ["The lawn is done in 3f2a9bc1."],
    ];
    for (const [text, extra] of given) give("thr_shed_1", said(text, extra));
    give("thr_shed_1", {
      ...said(""),
      input: [
        { type: "text", text: "Is the pergola dry?" },
        { type: "text", text: "Rules for the lawn.", visibility: "agent-only" },
        { type: "localImage", path: "/pergola.png" },
      ],
    });
    give("thr_shed_1", { note: "not a request that is known" });
    await find();
    const { brief, typed } = asked[0]!.threads.find(({ id }) => id === "thr_shed_1")!;
    assert.equal(brief, gardenThreads().find(({ id }) => id === "thr_shed_1")!.brief);
    assert.deepEqual(
      typed.map(({ text }) => text),
      ["Paint the pergola blue.", "And a bench for it.", "Is the pergola dry?"],
    );
  });

  it("leave out hidden and long quiet threads, and know the coordinators", async () => {
    const { find, asked, add, stored } = await load();
    add("thr_hidden", { visibility: "hidden" });
    add("thr_quiet", { latestAttentionAt: Date.now() - 91 * DAY_MS });
    add("thr_boss", { title: "Garden coordinator", archivedAt: Date.now() });
    await find();
    const given = new Map(asked[0]!.threads.map((thread) => [thread.id, thread]));
    assert.deepEqual([given.has("thr_hidden"), given.has("thr_quiet")], [false, false]);
    assert.deepEqual(
      [...given.values()].filter(({ isCoordinator }) => isCoordinator).map(({ id }) => id),
      ["thr_boss"],
    );
    assert.deepEqual(stored(), [...given.keys()].sort());
  });

  it("forget a deleted thread at once, also one deleted while they are found", async () => {
    const { find, listTopics, suggest, give, remove, stored, state, told } = await load();
    await find();
    const [first, second, third] = (await listTopics()).topics[0]!.threadIds;
    await remove(first!);
    assert.equal(told().length, 2);
    assert.ok(!(await listTopics()).topics[0]!.threadIds.includes(first!));
    assert.equal((await suggest("greenhouse v"))[0]!.threads, 7);
    assert.ok(!stored().includes(first!));

    give(second!, said("Oil the hinges."));
    state.whileReading = async () => {
      await remove(second!);
    };
    state.whileFinding = async () => {
      await remove(third!);
    };
    await find();
    for (const id of [second!, third!]) {
      assert.ok(!(await listTopics()).topics[0]!.threadIds.includes(id));
      assert.ok(!stored().includes(id));
    }
  });

  it("are listed on the command line too", async () => {
    const { cli, state } = await load();
    assert.match((await cli("topics")).stdout, /^No topics yet\./u);
    assert.equal((await cli("suggest", "gre")).stdout, "No suggestions.\n");
    assert.equal(
      (await cli("topics", "--refresh")).stdout,
      "Greenhouse vents  (8 threads, 8 this week)\n",
    );
    assert.equal(
      (await cli("suggest", "KEY")).stdout,
      "Shed lock, key card  (topic, 8 threads)\nkey card  (4 threads)\n",
    );
    assert.equal(
      (await cli("suggest", "KEY", "--limit", "1")).stdout,
      "Shed lock, key card  (topic, 8 threads)\n",
    );
    const json = JSON.parse((await cli("topics", "--json")).stdout) as { topics: Topic[] };
    assert.equal(json.topics[0]!.days.length, 14);
    state.isServerUp = false;
    const failed = await cli("topics", "--refresh");
    assert.equal(failed.exitCode, 1);
    assert.match(failed.stderr, /isn't connected/u);
    assert.equal((await cli("suggest")).exitCode, 2);
  });
});

describe("names of topics", () => {
  it("are words of their titles, and nothing is asked, unless the user wants it", async () => {
    const { find, named, prompts } = await load();
    await find();
    assert.deepEqual([...(await named()).keys()].sort(), NAMES);
    assert.deepEqual(prompts(), []);
  });

  it("come from the small model if the user wants it, once for each topic", async () => {
    const { find, listTopics, named, texts, set, give, told, reload, prompts } = await load({
      topicNames: "claude-haiku",
    });
    await find();
    assert.equal((await listTopics()).topics[0]!.name, "Climate under glass");
    assert.equal(told().length, 2);
    const expected = ["Climate under glass", "Topic 2", "Topic 3", "Topic 4"];
    assert.deepEqual([...(await named()).keys()].sort(), expected);
    // The words of its titles still find it.
    assert.equal((await texts("greenhouse"))[0], "Climate under glass");

    const [prompt] = prompts();
    assert.match(prompt!, /Topic 0 \(8 threads in Garden\)\n(?:- .+\n){8}\nTopic 1 /u);
    assert.match(prompt!, /- Frost alarm for the greenhouse\n/u);
    // Titles are all that is sent of a thread.
    assert.ok(gardenThreads().every(({ brief }) => !prompt!.includes(brief.slice(0, 20))));

    give("thr_seeds_0", said("Also list the peas."));
    await find();
    await reload();
    assert.deepEqual([...(await named()).keys()].sort(), expected);
    assert.equal(prompts().length, 1);
    await set({ topicNames: "off" });
    assert.deepEqual([...(await named()).keys()].sort(), NAMES);
  });

  it("stay words of their titles while the small model doesn't answer", async () => {
    const { find, named, prompts, warnings, breakClaude } = await load({
      topicNames: "claude-haiku",
    });
    breakClaude();
    await find();
    assert.equal(prompts().length, 1);
    assert.deepEqual([...(await named()).keys()].sort(), NAMES);
    assert.deepEqual(warnings(), ["topics: Claude Code gave no names this time"]);
  });
});
