import assert from "node:assert/strict";
import { describe, it, mock } from "node:test";
import {
  createFakePluginHost,
  makePluginAgentConfigurationContext,
  makeThreadResponse,
} from "@get-bb/plugin-sdk/testing";
import plugin from "../server.ts";
import { SELF_SNOOZE_SETTLE_MS } from "../lib/self-snooze.ts";

type LifecycleRow = { threadId: string; snoozedUntil: number | null; snoozedAt: number | null };

async function loadSidebar(agentSelfSnooze: boolean, automaticallyNameThreads = false) {
  const threads = [
    makeThreadResponse({ id: "agent", parentThreadId: null, latestAttentionAt: 100 }),
    makeThreadResponse({ id: "helper", parentThreadId: "agent", latestAttentionAt: 100 }),
  ];
  const { bb, harness } = createFakePluginHost({
    pluginId: "decisions",
    settings: { agentSelfSnooze, automaticallyNameThreads },
    // The manifest's skill: a `configure` naming an unknown one is rejected whole.
    agentSkillIds: ["configure-gtd-naming"],
    sdk: {
      subscribe: () => () => {},
      threads: {
        get: async ({ threadId }) => threads.find((thread) => thread.id === threadId)!,
        // Without a `parentThreadId` the host lists every thread, which the
        // CLI's snoozed tally reads; with one it lists that thread's children.
        list: async (args) =>
          threads.filter(
            (thread) =>
              args?.parentThreadId === undefined || thread.parentThreadId === args.parentThreadId,
          ),
      },
    },
  });
  await plugin(bb);
  // The setting is mirrored for the synchronous configure; let it land.
  await new Promise((resolve) => setTimeout(resolve, 0));
  return harness;
}

async function rows(harness: Awaited<ReturnType<typeof loadSidebar>>): Promise<LifecycleRow[]> {
  return ((await harness.behavior.callRpc("listLifecycle", {})) as { rows: LifecycleRow[] }).rows;
}

const inThread = { threadId: "agent", projectId: "project" };

describe("agent self-snooze", () => {
  it("is offered only with the setting on, keeping the plugin's skill either way", async () => {
    for (const enabled of [false, true]) {
      const harness = await loadSidebar(enabled);
      try {
        const config = await harness.behavior.resolveAgentConfiguration(
          makePluginAgentConfigurationContext(),
        );
        assert.deepEqual(
          config.tools.map((tool) => tool.name),
          enabled ? ["snooze_this_thread"] : [],
        );
        assert.deepEqual(config.skills, ["configure-gtd-naming"]);
        assert.equal(config.instructions?.includes("snooze_this_thread") ?? false, enabled);
      } finally {
        await harness.lifecycle.dispose();
      }
    }
  });

  it("offers self-snooze together with agent naming on root threads", async () => {
    const harness = await loadSidebar(true, true);
    try {
      const selection = await harness.behavior.resolveAgentConfiguration(
        makePluginAgentConfigurationContext({
          thread: { parentThreadId: null },
          origin: { pluginId: null },
        }),
      );
      assert.deepEqual(
        selection.tools.map((tool) => tool.name),
        ["snooze_this_thread"],
      );
      assert.match(selection.instructions ?? "", /snooze_this_thread/);
      assert.match(selection.instructions ?? "", /bb decisions rename/);
    } finally {
      await harness.lifecycle.dispose();
    }
  });

  it("refuses with the setting off", async () => {
    const harness = await loadSidebar(false);
    try {
      const result = await harness.behavior.callAgentTool(
        "snooze_this_thread",
        { minutes: 30 },
        inThread,
      );
      assert.equal(typeof result === "object" && result.isError, true);
      assert.deepEqual(await rows(harness), []);
    } finally {
      await harness.lifecycle.dispose();
    }
  });

  it("snoozes the thread and its subthreads, restarting the snooze when the turn ends", async () => {
    const harness = await loadSidebar(true);
    try {
      const before = Date.now();
      const result = await harness.behavior.callAgentTool(
        "snooze_this_thread",
        { minutes: 90 },
        inThread,
      );
      assert.equal(typeof result, "string");
      assert.match(result as string, /^Snoozed until /u);
      const snoozed = await rows(harness);
      assert.deepEqual(snoozed.map((row) => row.threadId).sort(), ["agent", "helper"]);
      for (const row of snoozed) {
        assert.ok(row.snoozedUntil! >= before + 90 * 60_000);
        assert.ok(row.snoozedAt! >= before);
      }

      // The turn ends after the snooze: its last message must not wake it.
      const lastMessageAt = Date.now() + 10_000;
      await harness.behavior.emitThreadEvent("thread.idle", {
        thread: makeThreadResponse({ id: "agent", latestAttentionAt: lastMessageAt }),
        lastAssistantText: "Waiting for CI.",
      });
      for (const row of await rows(harness)) {
        assert.equal(row.snoozedAt, lastMessageAt + SELF_SNOOZE_SETTLE_MS);
      }
    } finally {
      await harness.lifecycle.dispose();
    }
  });

  it("picks the adaptive wake time when given none, and refuses a bad one", async () => {
    const harness = await loadSidebar(true);
    try {
      const adaptive = await harness.behavior.callAgentTool("snooze_this_thread", {}, inThread);
      assert.equal(typeof adaptive, "string");
      const [row] = await rows(harness);
      assert.ok(row!.snoozedUntil! > Date.now());

      const bad = await harness.behavior.callAgentTool(
        "snooze_this_thread",
        { until: "2020-01-01T00:00:00Z" },
        inThread,
      );
      assert.equal(typeof bad === "object" && bad.isError, true);
    } finally {
      await harness.lifecycle.dispose();
    }
  });

  it("snoozes the calling thread from `bb decisions snooze`, sharing the tool's rules", async () => {
    const harness = await loadSidebar(true);
    try {
      const before = Date.now();
      const result = await harness.behavior.runCli(["snooze", "--minutes", "10"], inThread);
      assert.equal(result.exitCode, 0);
      assert.match(result.stdout, /^Snoozed until /u);
      // The tally the inbox's Snoozed section shows: the family counts once.
      assert.match(result.stdout, / · 1 thread snoozed\n$/u);
      for (const row of await rows(harness)) {
        assert.ok(row.snoozedUntil! >= before + 10 * 60_000);
      }
      const bad = await harness.behavior.runCli(["snooze", "--minutes", "0"], inThread);
      assert.notEqual(bad.exitCode, 0);
    } finally {
      await harness.lifecycle.dispose();
    }
    const off = await loadSidebar(false);
    try {
      const refused = await off.behavior.runCli(["snooze", "--minutes", "10"], inThread);
      assert.notEqual(refused.exitCode, 0);
      assert.match(refused.stderr, /turned off/u);
    } finally {
      await off.lifecycle.dispose();
    }
  });

  describe("wake turn", () => {
    async function loadWithSend() {
      const thread = makeThreadResponse({
        id: "agent",
        parentThreadId: null,
        latestAttentionAt: 100,
      });
      const sent: { threadId: string; text: string }[] = [];
      const { bb, harness } = createFakePluginHost({
        pluginId: "decisions",
        settings: { agentSelfSnooze: true },
        agentSkillIds: ["configure-gtd-naming"],
        sdk: {
          subscribe: () => () => {},
          threads: {
            get: async () => thread,
            list: async (args) => (args?.parentThreadId === null ? [thread] : []),
            send: async (args) => {
              const [part] = args.input;
              sent.push({ threadId: args.threadId, text: part?.type === "text" ? part.text : "" });
              return {} as never;
            },
          },
        },
      });
      await plugin(bb);
      await new Promise((resolve) => setTimeout(resolve, 0));
      const snooze = async () => {
        await harness.behavior.callAgentTool("snooze_this_thread", { minutes: 5 }, inThread);
        await harness.behavior.emitThreadEvent("thread.idle", {
          thread: { ...thread, latestAttentionAt: Date.now() },
          lastAssistantText: "Waiting for CI.",
        });
      };
      return { harness, thread, sent, snooze };
    }

    it("sends the agent a turn once its snooze runs out, and only once", async () => {
      const { harness, sent, snooze } = await loadWithSend();
      try {
        await snooze();
        await harness.behavior.runSchedule("agent-wakes");
        assert.deepEqual(sent, [], "not before the wake time");

        mock.timers.enable({ apis: ["Date"], now: Date.now() + 6 * 60_000 });
        await harness.behavior.runSchedule("agent-wakes");
        // `deepEqual` above narrowed `sent` to an empty array.
        const [first] = sent as { threadId: string; text: string }[];
        assert.equal(sent.length, 1);
        assert.equal(first!.threadId, "agent");
        assert.match(first!.text, /Your snooze has ended/u);
        assert.deepEqual(
          (await rows(harness)).filter((row) => row.threadId === "agent"),
          [],
          "the woken thread leaves Snoozed",
        );

        await harness.behavior.runSchedule("agent-wakes");
        assert.equal(sent.length, 1);
      } finally {
        mock.timers.reset();
        await harness.lifecycle.dispose();
      }
    });

    it("owes no turn when the user wrote in the thread or woke it first", async () => {
      const { harness, thread, sent, snooze } = await loadWithSend();
      try {
        await snooze();
        // The user writes while the thread is snoozed: that is the agent's turn.
        thread.latestAttentionAt = Date.now() + 60_000;
        mock.timers.enable({ apis: ["Date"], now: Date.now() + 6 * 60_000 });
        await harness.behavior.runSchedule("agent-wakes");
        assert.deepEqual(sent, []);

        mock.timers.reset();
        await snooze();
        await harness.behavior.callRpc("unsnooze", { threadId: "agent" });
        mock.timers.enable({ apis: ["Date"], now: Date.now() + 6 * 60_000 });
        await harness.behavior.runSchedule("agent-wakes");
        assert.deepEqual(sent, []);
      } finally {
        mock.timers.reset();
        await harness.lifecycle.dispose();
      }
    });
  });

  describe("in a family", () => {
    async function loadFamily() {
      const threads = [
        makeThreadResponse({ id: "agent", parentThreadId: null, latestAttentionAt: 100 }),
        makeThreadResponse({ id: "helper", parentThreadId: "agent", latestAttentionAt: 100 }),
      ];
      const sent: string[] = [];
      const { bb, harness } = createFakePluginHost({
        pluginId: "decisions",
        settings: { agentSelfSnooze: true },
        agentSkillIds: ["configure-gtd-naming"],
        sdk: {
          subscribe: () => () => {},
          threads: {
            get: async ({ threadId }) => threads.find((thread) => thread.id === threadId)!,
            list: async (args) =>
              threads.filter((thread) => thread.parentThreadId === args?.parentThreadId),
            send: async (args) => {
              sent.push(args.threadId);
              return {} as never;
            },
          },
        },
      });
      await plugin(bb);
      await new Promise((resolve) => setTimeout(resolve, 0));
      const snooze = async (threadId: string, minutes: number) => {
        await harness.behavior.callAgentTool(
          "snooze_this_thread",
          { minutes },
          { threadId, projectId: "project" },
        );
        const thread = threads.find((entry) => entry.id === threadId)!;
        await harness.behavior.emitThreadEvent("thread.idle", {
          thread: { ...thread, latestAttentionAt: Date.now() },
          lastAssistantText: "Waiting.",
        });
      };
      return { harness, sent, snooze };
    }

    it("keeps a subthread's own snooze and wake turn when its parent snoozes later", async () => {
      const { harness, sent, snooze } = await loadFamily();
      try {
        await snooze("helper", 5);
        await snooze("agent", 90);
        const helper = (await rows(harness)).find((row) => row.threadId === "helper");
        assert.ok(helper!.snoozedUntil! < Date.now() + 10 * 60_000, "helper keeps its 5 minutes");

        mock.timers.enable({ apis: ["Date"], now: Date.now() + 6 * 60_000 });
        await harness.behavior.runSchedule("agent-wakes");
        assert.deepEqual(sent, ["helper"]);
      } finally {
        mock.timers.reset();
        await harness.lifecycle.dispose();
      }
    });

    it("still covers subthreads that are not waiting on a snooze of their own", async () => {
      const { harness, snooze } = await loadFamily();
      try {
        await snooze("agent", 90);
        const until = (await rows(harness)).map((row) => row.snoozedUntil);
        assert.equal(until.length, 2);
        assert.equal(until[0], until[1]);
      } finally {
        await harness.lifecycle.dispose();
      }
    });
  });
});
