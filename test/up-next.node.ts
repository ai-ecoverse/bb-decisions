import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { createFakePluginHost, makeThreadResponse } from "@get-bb/plugin-sdk/testing";
import type { Cover } from "../lib/covers-contract.ts";
import plugin from "../server.ts";
import type { AutomationRow } from "../lib/automations.ts";
import { UP_NEXT_LIMITS, upNextSchema, type UpNext } from "../lib/up-next-contract.ts";
import { otherThreadsNamed, upNext, type UpNextThread } from "../lib/up-next.ts";

const MINUTE = 60_000;
const file = JSON.parse(readFileSync(new URL("./up-next-cases.json", import.meta.url), "utf8")) as {
  now: string;
  threadDefaults: object;
  cases: Array<{
    name: string;
    threads: Array<{ id: string }>;
    coordinators: string[];
    snoozes: Array<{ threadId: string }>;
    automations: object[];
    expected: {
      running: Array<{ threadId: string; since: number; expectedEnd: number | null }>;
      automations: Array<{ id: string; at: number; threadId: string | null }>;
      snoozes: Array<{ threadId: string; until: number }>;
      unread: number;
    };
  }>;
};
const now = Date.parse(file.now);

/** With times where the file has minutes from now. */
const timed = (value: unknown, key = ""): unknown => {
  if (typeof value === "number") return /(?:At|Until)$/u.test(key) ? now + value * MINUTE : value;
  if (Array.isArray(value)) return value.map((item) => timed(item));
  if (typeof value !== "object" || value === null) return value;
  return Object.fromEntries(Object.entries(value).map(([name, item]) => [name, timed(item, name)]));
};
const minutes = (time: string | null) => (time === null ? null : (Date.parse(time) - now) / MINUTE);

const answer = (
  threads: readonly UpNextThread[],
  rest: Partial<Parameters<typeof upNext>[0]> = {},
): UpNext =>
  upNextSchema.parse(
    upNext({
      threads,
      snoozeRow: () => undefined,
      automations: [],
      coordinators: new Set(),
      projectName: () => undefined,
      hueOf: () => null,
      now,
      ...rest,
    }),
  );
const thread = (id: string, extra: object = {}) =>
  timed({ ...file.threadDefaults, title: id, id, ...extra }) as UpNextThread;
const busy = (id: string, extra: object = {}) =>
  thread(id, { runtime: { displayStatus: "active" }, statusChangedAt: -30, ...extra });
const automation = (id: string, extra: object = {}) =>
  timed({
    automation: {
      id,
      name: id,
      enabled: true,
      nextRunAt: 60,
      execution: { mode: "agent" },
      ...extra,
    },
    project: { id: "proj_garden" },
  }) as AutomationRow;

describe("up next, as in the app", () => {
  for (const one of file.cases) {
    it(one.name, () => {
      const rows = timed(one.snoozes) as Array<{
        threadId: string;
        snoozedUntil: number;
        snoozedAt: number;
      }>;
      const next = answer(
        one.threads.map((given) => thread(given.id, given)),
        {
          coordinators: new Set(one.coordinators),
          automations: timed(one.automations) as AutomationRow[],
          snoozeRow: (id) => rows.find(({ threadId }) => threadId === id),
        },
      );
      assert.deepEqual(
        {
          running: next.running.map(({ threadId, since, expectedEnd }) => ({
            threadId,
            since: minutes(since),
            expectedEnd: minutes(expectedEnd),
          })),
          automations: next.automations!.map(({ id, at, threadId }) => ({
            id,
            at: minutes(at),
            threadId,
          })),
          snoozes: next.snoozes.map(({ threadId, until }) => ({ threadId, until: minutes(until) })),
          unread: next.unread,
        },
        one.expected,
      );
      assert.equal(next.active, one.expected.running.length);
    });
  }
});

describe("up next, for a widget", () => {
  it("has so many of each, and counts the rest", () => {
    const ids = Array.from({ length: 20 }, (_, index) => `t${String(index).padStart(2, "0")}`);
    const next = answer([...ids.map((id) => busy(`busy-${id}`)), ...ids.map((id) => thread(id))], {
      automations: ids.map((id, index) => automation(id, { nextRunAt: 100 - index })),
      snoozeRow: (id) =>
        ids.includes(id)
          ? { snoozedUntil: now + (100 - ids.indexOf(id)) * MINUTE, snoozedAt: now - MINUTE }
          : undefined,
    });
    assert.equal(next.running.length, UP_NEXT_LIMITS.running);
    assert.equal(next.active, 20);
    assert.deepEqual(next.omitted, { running: 12, automations: 8, snoozes: 8 });
    assert.deepEqual(
      [next.automations![0]!.id, next.snoozes[0]!.threadId, next.snoozes.at(-1)!.threadId],
      ["t19", "t19", "t08"],
    );
  });

  it("says what isn't known, and no more than a widget shows", () => {
    const next = answer([busy("one"), busy("two")], {
      automations: null,
      hueOf: (id) => (id === "one" ? 210 : null),
    });
    assert.equal(next.automations, null);
    assert.equal(next.omitted.automations, null);
    assert.deepEqual(next.running, [
      {
        threadId: "one",
        title: "one",
        since: "2027-01-15T07:30:00.000Z",
        expectedEnd: "2027-01-15T08:30:00.000Z",
        hue: 210,
      },
      {
        threadId: "two",
        title: "two",
        since: "2027-01-15T07:30:00.000Z",
        expectedEnd: "2027-01-15T08:30:00.000Z",
        hue: null,
      },
    ]);
  });

  it("calls things by their names, not too long", () => {
    const next = answer(
      [
        busy("thr_a", { title: " Garden Coordinator" }),
        busy("thr_b", { title: "", titleFallback: "🌱".repeat(100) }),
        busy("thr_c", { title: null }),
      ],
      {
        projectName: (id) => (id === "proj_garden" ? "Garden" : undefined),
        automations: [
          "Ask @thread:thr_a about proj_garden",
          "Wake the thread thr_gone",
          "Look at thr_gone#msg=4",
        ].map((name, index) => automation(`a${index}`, { name })),
      },
    );
    assert.deepEqual(
      next.running.map(({ title }) => title),
      ["Garden", `${"🌱".repeat(79)}…`, "Untitled thread"],
    );
    assert.deepEqual(
      next.automations!.map(({ name }) => name),
      ["Ask Garden about Garden", "Wake the thread", "Look at thread"],
    );
  });

  it("says each automation's project, and null where bb doesn't", () => {
    const { automations } = answer([], {
      automations: [
        { ...automation("a"), project: { id: "proj_garden", name: "Garden" } },
        automation("b"),
      ],
    });
    assert.deepEqual(
      automations!.map(({ projectName }) => projectName),
      ["Garden", null],
    );
  });

  it("looks only for the threads it names and doesn't have", () => {
    const names = ["thr_a, @thread:thr_b and thread thr_c#msg=2", "thr_c, proj_garden", "x"];
    const automations = [
      ...names.map((name, index) => automation(`a${index}`, { name })),
      automation("script", { name: "thr_d", execution: { mode: "script" } }),
      ...Array.from({ length: 9 }, (_, index) => automation(`b${index}`)),
      automation("beyond", { name: "thr_e", nextRunAt: 90 }),
    ];
    const sources = {
      threads: [thread("thr_a")],
      snoozeRow: () => undefined,
      automations,
      coordinators: new Set<string>(),
      projectName: () => undefined,
      hueOf: () => null,
      now,
    };
    assert.deepEqual(otherThreadsNamed(sources), ["thr_b", "thr_c"]);
  });
});

describe("listUpNext", () => {
  const load = async (automations: () => unknown) => {
    const started = Date.now();
    const calls = { lists: 0, automations: 0, archived: [] as unknown[] };
    const make = (id: string, projectId: string, extra: object = {}) =>
      makeThreadResponse({
        id,
        projectId,
        title: `Title of ${id}`,
        parentThreadId: null,
        status: "active",
        runtime: { displayStatus: "active", failure: null },
        createdAt: started - 60 * MINUTE,
        statusChangedAt: started - 20 * MINUTE,
        ...extra,
      } as never);
    const open = [
      make("lead", "proj_garden"),
      make("worker", "proj_kitchen", { parentThreadId: "lead" }),
      make("same-project", "proj_garden"),
      make("elsewhere", "proj_kitchen"),
      make("hidden", "proj_garden", { visibility: "hidden" }),
    ];
    const { bb, harness } = createFakePluginHost({
      pluginId: "decisions",
      settings: { agentDecisionCards: true },
      agentSkillIds: ["configure-gtd-naming"],
      sdk: {
        subscribe: () => () => {},
        plugins: {
          list: async () =>
            ({ plugins: [{ id: "automations", enabled: true, status: "running" }] }) as never,
          callRpc: async () => {
            calls.automations += 1;
            await new Promise((resolve) => setTimeout(resolve, 10));
            return automations() as never;
          },
        },
        projects: {
          list: async () =>
            ["proj_garden", "proj_kitchen"].map((id) => ({
              id,
              name: id,
              kind: "standard",
              gitRemoteUrl: null,
              sources: [],
            })) as never,
        },
        threads: {
          interactions: { list: async () => [] },
          get: async ({ threadId }) => open.find(({ id }) => id === threadId)!,
          list: async (args) => {
            calls.lists += 1;
            if (args.archived && args.threadIds) calls.archived.push(args.threadIds);
            const settled = [make("thr_old", "proj_garden", { title: "Old Coordinator" })];
            return (args.archived ? settled : open)
              .filter(({ id }) => !args.threadIds || args.threadIds.includes(id))
              .slice(args.offset ?? 0);
          },
          count: async () => ({ total: 0 }),
          promptHistory: async () => [],
          output: async () => ({ output: "Done." }),
          experimental_listPluginMetadata: async ({ threadIds }) => ({
            threads: threadIds.map((threadId) => ({
              threadId,
              metadata: (threadId === "lead" ? { coordinatorOverride: "on" } : {}) as never,
            })),
          }),
          updatePluginMetadata: async () => ({ metadata: {} }) as never,
        },
      },
    });
    await plugin(bb);
    const list = async (input: object = {}) =>
      (await harness.behavior.callRpc("listUpNext", input)) as UpNext;
    return { harness, calls, list };
  };
  const rows = () => ({
    automations: [
      { ...automation("mine"), project: { id: "proj_garden" } },
      { ...automation("other"), project: { id: "proj_kitchen" } },
    ].map(({ automation: one, project }) => ({
      automation: { ...one, nextRunAt: Date.now() + MINUTE },
      project,
    })),
  });

  it("has what belongs to one coordinator, by the queue's rule", async () => {
    const { harness, list } = await load(rows);
    try {
      const ids = (next: UpNext) => next.running.map(({ threadId }) => threadId).sort();
      const all = await list();
      assert.deepEqual(ids(all), ["elsewhere", "lead", "same-project", "worker"]);
      assert.equal(all.automations!.length, 2);
      const own = await list({ coordinatorId: "lead" });
      assert.deepEqual(ids(own), ["lead", "same-project", "worker"]);
      assert.equal(own.active, 3);
      assert.deepEqual(
        own.automations!.map(({ id }) => id),
        ["mine"],
      );
    } finally {
      await harness.lifecycle.dispose();
    }
  });

  it("says the colours that covers have, whoever is asked first", async () => {
    const { harness, list } = await load(rows);
    try {
      const inUpNext = async () =>
        Object.fromEntries((await list()).running.map(({ threadId, hue }) => [threadId, hue]));
      const inCovers = async (threadIds: string[]) => {
        const { covers } = (await harness.behavior.callRpc("listCovers", { threadIds })) as {
          covers: Cover[];
        };
        return Object.fromEntries(covers.map(({ threadId, hue }) => [threadId, hue]));
      };
      const first = await inUpNext();
      assert.ok(Object.values(first).every((hue) => typeof hue === "number"));
      assert.deepEqual(await inCovers(Object.keys(first)), first);
      await harness.behavior.callRpc("setCover", { threadId: "worker", hue: 123 });
      const next = await inUpNext();
      assert.deepEqual(next, { ...first, worker: 123 });
      assert.deepEqual(await inCovers(Object.keys(first)), next);
    } finally {
      await harness.lifecycle.dispose();
    }
  });

  it("has the title of an archived thread, and asks for none without need", async () => {
    let name = "Wake thr_old, then thr_gone";
    const { harness, calls, list } = await load(() => {
      const next = rows();
      for (const { automation: one } of next.automations) one.name = name;
      return next;
    });
    try {
      const names = async () => (await list()).automations!.map((row) => row.name);
      assert.deepEqual(await names(), Array(2).fill("Wake Old, then thread"));
      assert.deepEqual(calls.archived, [["thr_old", "thr_gone"]]);
      name = "Wake up";
      assert.deepEqual(await names(), Array(2).fill("Wake up"));
      assert.equal(calls.archived.length, 1);
    } finally {
      await harness.lifecycle.dispose();
    }
  });

  it("reads the automations once for the queue and itself, and does without them", async () => {
    let fails = false;
    const { harness, calls, list } = await load(() => {
      if (fails) throw new Error("busy");
      return rows();
    });
    try {
      calls.automations = 0;
      await Promise.all([list(), harness.behavior.callRpc("listQueue", {})]);
      assert.equal(calls.automations, 1);
      fails = true;
      const next = await list();
      assert.equal(next.automations, null);
      assert.equal(next.active, 4);
      const printed = await harness.behavior.runCli(["up-next"]);
      assert.match(printed.stdout, /^4 at work, \d+ with news\n {2}Title of /);
      assert.match(printed.stdout, /could not be read/);
    } finally {
      await harness.lifecycle.dispose();
    }
  });
});
