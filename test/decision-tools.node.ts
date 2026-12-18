import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  createFakePluginHost,
  makePluginAgentConfigurationContext,
  makeThreadResponse,
} from "@get-bb/plugin-sdk/testing";
import plugin from "../server.ts";

const DAY = 86_400_000;

async function loadSidebar(agentDecisionCards: boolean) {
  const now = Date.now();
  const threads = [
    // Behaves like a coordinator: old, dispatches, woken by automations.
    makeThreadResponse({
      id: "coord",
      title: "slicc-bios",
      parentThreadId: null,
      status: "idle",
      createdAt: now - 20 * DAY,
      lastReadAt: now - 3 * 3_600_000,
      latestAttentionAt: now - 2 * 3_600_000,
    }),
    // Named like one, but a fresh task.
    makeThreadResponse({
      id: "task",
      title: "Fix the flaky test Coordinator",
      parentThreadId: null,
      status: "active",
      createdAt: now - DAY,
      latestAttentionAt: now - DAY,
    }),
  ];
  const history: Record<string, Array<{ id: string; createdAt: number; input: unknown[] }>> = {
    coord: Array.from({ length: 8 }, (_, index) => ({
      id: `p${index}`,
      createdAt: now - index * DAY,
      input: [{ type: "text", text: "Your snooze has ended. Check CI.", mentions: [] }],
    })),
  };
  const metadata = new Map<string, Record<string, unknown>>();
  const sent: unknown[] = [];
  const { bb, harness } = createFakePluginHost({
    pluginId: "gtd-sidebar",
    settings: { agentDecisionCards },
    agentSkillIds: ["configure-gtd-naming"],
    sdk: {
      subscribe: () => () => {},
      projects: { list: async () => [] },
      files: {
        read: async ({ path }) => {
          if (path !== "/work/a.png") throw new Error("ENOENT");
          return {
            content: Buffer.from("PNGDATA").toString("base64"),
            contentEncoding: "base64",
          } as never;
        },
      },
      threads: {
        get: async ({ threadId }) => threads.find((thread) => thread.id === threadId)!,
        list: async (args) => (args?.archived ? [] : threads),
        count: async (args) => ({ total: args?.parentThreadId === "coord" ? 25 : 0 }),
        promptHistory: async ({ threadId }) => (history[threadId] ?? []) as never,
        output: async () => ({ output: "Nothing needs you. Main is green." }),
        send: async (args) => {
          sent.push(args);
          return {} as never;
        },
        markRead: async () => threads[0]! as never,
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
  await new Promise((resolve) => setTimeout(resolve, 0));
  return { harness, metadata, sent };
}

type Listed = {
  cards: Array<{ threadId: string; items: Array<{ id: string; state: string }> }>;
  fyi: Array<{ threadId: string }>;
};

describe("decision tools", () => {
  it("are offered only with the setting on; the status tool only to threads that behave like coordinators", async () => {
    for (const enabled of [false, true]) {
      const { harness } = await loadSidebar(enabled);
      try {
        await harness.behavior.callRpc("listCoordinators", {});
        await new Promise((resolve) => setTimeout(resolve, 20));
        const listed = (await harness.behavior.callRpc("listCoordinators", {})) as {
          coordinators: Array<{ threadId: string }>;
        };
        assert.deepEqual(
          listed.coordinators.map((row) => row.threadId),
          ["coord"],
        );
        const names = async (id: string) =>
          (
            await harness.behavior.resolveAgentConfiguration(
              makePluginAgentConfigurationContext({ thread: { id, parentThreadId: null } }),
            )
          ).tools.map((tool) => tool.name);
        assert.deepEqual(
          await names("coord"),
          enabled ? ["post_decision_card", "set_coordinator_status"] : [],
        );
        assert.deepEqual(await names("task"), enabled ? ["post_decision_card"] : []);
      } finally {
        await harness.lifecycle.dispose();
      }
    }
  });

  it("a posted card lists on the homepage and its answer goes back to the agent", async () => {
    const { harness, sent } = await loadSidebar(true);
    try {
      const before = (await harness.behavior.callRpc("listDecisions", {
        projectId: null,
      })) as Listed;
      assert.deepEqual(
        before.fyi.map((row) => row.threadId),
        ["coord"],
      );
      await harness.behavior.callAgentTool(
        "post_decision_card",
        {
          summary: "The flake is a product bug.",
          questions: [{ question: "Keep the reflow?", options: ["Keep", "Change"] }],
        },
        { threadId: "coord", projectId: "project" },
      );
      const listed = (await harness.behavior.callRpc("listDecisions", {
        projectId: null,
      })) as Listed;
      assert.equal(listed.cards.length, 1);
      assert.equal(listed.fyi.length, 0);
      const result = await harness.behavior.callRpc("actOnCard", {
        threadId: "coord",
        itemId: "q0",
        action: "answer",
        answer: "Keep",
      });
      assert.deepEqual(result, { ok: true });
      assert.equal(sent.length, 1);
      assert.match(JSON.stringify(sent[0]), /Answer to .*Keep the reflow\?.*: Keep/);
      const after = (await harness.behavior.callRpc("listDecisions", {
        projectId: null,
      })) as Listed;
      assert.equal(after.cards.length, 0);
    } finally {
      await harness.lifecycle.dispose();
    }
  });

  it("a gallery question serves only the images its card lists", async () => {
    const { harness } = await loadSidebar(true);
    try {
      const refused = await harness.behavior.callAgentTool(
        "post_decision_card",
        {
          summary: "Two layouts.",
          questions: [
            {
              question: "Which layout?",
              options: ["A", "B"],
              images: ["/work/a.png", "/work/missing.png"],
            },
          ],
        },
        { threadId: "coord", projectId: "project" },
      );
      assert.equal(typeof refused === "object" && refused.isError, true);
      assert.match(JSON.stringify(refused), /missing\.png/);

      const posted = await harness.behavior.callAgentTool(
        "post_decision_card",
        {
          summary: "Two layouts.",
          questions: [
            {
              question: "Which layout?",
              options: ["A", "B"],
              images: ["/work/a.png", "https://example.com/b.png"],
            },
          ],
        },
        { threadId: "coord", projectId: "project" },
      );
      assert.match(JSON.stringify(posted), /Posted/);
      const served = await harness.behavior.fetchHttp(
        "GET",
        "/decision-image?threadId=coord&itemId=q0&index=0",
      );
      assert.equal(served.status, 200, await served.clone().text());
      assert.equal(served.headers.get("content-type"), "image/png");
      assert.equal(await served.text(), "PNGDATA");
      // A URL is shown as given, never fetched through the route.
      const url = await harness.behavior.fetchHttp(
        "GET",
        "/decision-image?threadId=coord&itemId=q0&index=1",
      );
      assert.equal(url.status, 404);
      const other = await harness.behavior.fetchHttp(
        "GET",
        "/decision-image?threadId=coord&itemId=q0&index=7",
      );
      assert.equal(other.status, 404);
    } finally {
      await harness.lifecycle.dispose();
    }
  });
});
