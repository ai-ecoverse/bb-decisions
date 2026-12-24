import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  createFakePluginHost,
  makePluginAgentConfigurationContext,
  makeThreadResponse,
} from "@get-bb/plugin-sdk/testing";
import plugin from "../server.ts";
import type { CoordinatorRow } from "../lib/decisions-contract.ts";
import { cardFromInput, DECISION_CARD_KEY } from "../lib/decisions.ts";

const DAY = 86_400_000;

async function loadSidebar(
  agentDecisionCards: boolean,
  archived: ReturnType<typeof makeThreadResponse>[] = [],
  extraOpen: ReturnType<typeof makeThreadResponse>[] = [],
) {
  const now = Date.now();
  const threads = [
    // Behaves like a coordinator: old, dispatches, woken by automations.
    makeThreadResponse({
      id: "coord",
      projectId: "owned",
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
      projectId: "proj_personal",
      pinnedAt: now - DAY,
      parentThreadId: null,
      status: "active",
      createdAt: now - DAY,
      latestAttentionAt: now - DAY,
    }),
    ...extraOpen,
  ];
  const history: Record<string, Array<{ id: string; createdAt: number; input: unknown[] }>> = {
    coord: Array.from({ length: 8 }, (_, index) => ({
      id: `p${index}`,
      createdAt: now - index * DAY,
      input: [{ type: "text", text: "Your snooze has ended. Check CI.", mentions: [] }],
    })),
  };
  const metadata = new Map<string, Record<string, unknown>>();
  const interactions = new Map<string, unknown[]>();
  const sent: unknown[] = [];
  const { bb, harness } = createFakePluginHost({
    pluginId: "decisions",
    settings: { agentDecisionCards },
    agentSkillIds: ["configure-gtd-naming"],
    sdk: {
      subscribe: () => () => {},
      projects: {
        list: async () =>
          [
            { id: "proj_personal", name: "Personal", kind: "personal", gitRemoteUrl: null },
            { id: "owned", name: "Owned", kind: "standard", gitRemoteUrl: null },
          ] as never,
      },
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
        interactions: {
          list: async ({ threadId }) => (interactions.get(threadId) ?? []) as never,
        },
        get: async ({ threadId }) => threads.find((thread) => thread.id === threadId)!,
        list: async (args) => {
          const offset = args.offset ?? 0;
          return (args.archived ? archived : threads)
            .filter(
              (thread) =>
                (!args.threadIds || args.threadIds.includes(thread.id)) &&
                (!args.parentThreadId || args.parentThreadId === thread.parentThreadId) &&
                (args.hasParent === undefined ||
                  args.hasParent === (thread.parentThreadId !== null)) &&
                (!args.projectId || args.projectId === thread.projectId),
            )
            .slice(offset, offset + args.limit);
        },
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
  return { harness, metadata, interactions, sent };
}

type Listed = {
  cards: Array<{ threadId: string; items: Array<{ id: string; state: string }> }>;
  fyi: Array<{ threadId: string }>;
  snoozed: Array<{ threadId: string; title: string; snoozedUntil: number }>;
};

describe("decision tools", () => {
  it("counts unanswered questions on the Personal coordinator and live threads in its scope", async () => {
    const now = Date.now();
    const extra = ["owned", "unowned"].map((projectId) =>
      Object.assign(
        makeThreadResponse({
          id: projectId,
          projectId,
          parentThreadId: "task",
          createdAt: now,
        }),
        { hasPendingInteraction: true },
      ),
    );
    const archived = [makeThreadResponse({ id: "past", projectId: "unowned", archivedAt: now })];
    const { harness, metadata, interactions } = await loadSidebar(true, archived, extra);
    try {
      for (const id of ["task", "owned", "unowned", "past"]) {
        const card = cardFromInput(
          {
            summary: "Pick a target",
            questions: [{ question: "Which version?" }, { question: "Which platform?" }],
            nextSteps: ["Run the release"],
          },
          now,
        );
        card.items[1]!.state = "answered";
        metadata.set(id, { [DECISION_CARD_KEY]: card });
      }
      const payload = {
        kind: "user_question",
        questions: [
          { id: "a", prompt: "A?" },
          { id: "b", prompt: "B?" },
        ],
      };
      interactions.set("unowned", [
        { status: "pending", payload },
        { status: "pending", payload: { kind: "approval" } },
        { status: "resolved", payload },
      ]);
      const asked = async () => {
        const { coordinators } = (await harness.behavior.callRpc("listCoordinators", {})) as {
          coordinators: CoordinatorRow[];
        };
        return coordinators.find((row) => row.threadId === "task")?.openQuestions;
      };
      await harness.behavior.callRpc("setCoordinator", { threadId: "coord", value: "on" });
      await harness.behavior.callRpc("setCoordinator", { threadId: "task", value: "on" });
      assert.equal(await asked(), 4);
      await harness.behavior.callRpc("setCoordinator", { threadId: "coord", value: "off" });
      assert.equal(await asked(), 5);
      interactions.clear();
      assert.equal(await asked(), 3);
    } finally {
      await harness.lifecycle.dispose();
    }
  });

  it("gives Personal roots and children in every project without its own coordinator", async () => {
    const now = Date.now();
    const archivedThread = (
      id: string,
      projectId: string,
      hours: number,
      parentThreadId: string | null = null,
    ) =>
      makeThreadResponse({
        id,
        projectId,
        parentThreadId,
        createdAt: now - 60_000 - hours * 3_600_000,
        archivedAt: now - 60_000,
      });
    const archived = [
      // The eligible threads begin on page two. The PM even dispatched one
      // worker inside the coordinated project, which belongs to that project.
      ...Array.from({ length: 500 }, (_, i) =>
        archivedThread(`owned-${i}`, "owned", 20, i === 0 ? "task" : null),
      ),
      archivedThread("personal", "proj_personal", 1),
      archivedThread("unowned-root", "unowned", 3),
      archivedThread("unowned-child", "unowned", 5, "unowned-root"),
      {
        ...archivedThread("old", "unowned", 10),
        createdAt: now - 16 * DAY,
        archivedAt: now - 15 * DAY,
      },
    ];
    const extra = ["owned", "unowned", "proj_personal"].map((projectId) =>
      makeThreadResponse({
        id: `open-${projectId}`,
        projectId,
        parentThreadId: null,
        createdAt: now,
      }),
    );
    const { harness } = await loadSidebar(true, archived, extra);
    try {
      const row = async (id = "task") => {
        const { coordinators } = (await harness.behavior.callRpc("listCoordinators", {})) as {
          coordinators: CoordinatorRow[];
        };
        return coordinators.find((item) => item.threadId === id);
      };
      const set = (threadId: string, value: "on" | "off") =>
        harness.behavior.callRpc("setCoordinator", { threadId, value });
      await set("coord", "on");
      assert.equal(await row(), undefined);
      assert.deepEqual(await set("task", "on"), { ok: true, isCoordinator: true });
      const current = await row();
      assert.equal(current?.headline, "Main is green");
      assert.equal(current.metrics, null);
      assert.equal(current.openThreads, 2);
      assert.deepEqual(current.threadStats, {
        scope: "personal",
        resolved: 3,
        mttr: [...Array(13).fill(null), 3],
      });
      assert.equal((await row("coord"))?.openThreads, 1);
      // Ownership changes must also reassign past work, without waiting an hour.
      await set("coord", "off");
      assert.equal((await row())?.threadStats?.resolved, 503);
      assert.equal((await row())?.openThreads, 4);
      await set("coord", "on");
      const latest = archivedThread("new", "unowned", 7);
      archived.unshift(latest);
      await harness.behavior.emitThreadEvent("thread.archived", { thread: latest });
      assert.deepEqual((await row())?.threadStats, {
        scope: "personal",
        resolved: 4,
        mttr: [...Array(13).fill(null), 4],
      });
      archived.shift();
      await harness.behavior.emitThreadEvent("thread.unarchived", {
        thread: { ...latest, archivedAt: null },
      });
      assert.equal((await row())?.threadStats?.resolved, 3);
      assert.deepEqual(await set("task", "off"), { ok: true, isCoordinator: false });
      assert.equal(await row(), undefined);
    } finally {
      await harness.lifecycle.dispose();
    }
  });

  it("keeps a standard coordinator without a repository scoped to its dispatched workers", async () => {
    const now = Date.now();
    const archived = [null, "coord", "other"].map((parentThreadId, i) =>
      makeThreadResponse({
        id: `thread-${i}`,
        parentThreadId,
        projectId: "other",
        createdAt: now - 3_600_000,
        archivedAt: now,
      }),
    );
    const { harness } = await loadSidebar(true, archived);
    try {
      await harness.behavior.callRpc("setCoordinator", { threadId: "coord", value: "on" });
      const { coordinators } = (await harness.behavior.callRpc("listCoordinators", {})) as {
        coordinators: CoordinatorRow[];
      };
      assert.deepEqual(coordinators[0]?.threadStats, {
        scope: "workers",
        resolved: 1,
        mttr: [...Array(13).fill(null), 1],
      });
    } finally {
      await harness.lifecycle.dispose();
    }
  });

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

  // The count is context, so it has to survive an inbox with nothing in it;
  // a family snooze still has to read as one thread.
  it("lists the snoozed threads alongside the decisions, one per family", async () => {
    const now = Date.now();
    const worker = makeThreadResponse({
      id: "worker",
      projectId: "proj_personal",
      parentThreadId: "task",
      createdAt: now - DAY,
      latestAttentionAt: now - DAY,
    });
    const { harness } = await loadSidebar(true, [], [worker]);
    try {
      const before = (await harness.behavior.callRpc("listDecisions", {
        projectId: null,
      })) as Listed;
      assert.deepEqual(before.snoozed, []);
      const wakeAt = now + 3_600_000;
      await harness.behavior.callRpc("snooze", { threadId: "task", snoozedUntil: wakeAt });
      const listed = (await harness.behavior.callRpc("listDecisions", {
        projectId: null,
      })) as Listed;
      assert.deepEqual(
        listed.snoozed.map((row) => row.threadId),
        ["task"],
      );
      assert.equal(listed.snoozed[0]!.snoozedUntil, wakeAt);
      assert.equal(listed.snoozed[0]!.title, "Fix the flaky test Coordinator");
    } finally {
      await harness.lifecycle.dispose();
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

  describe("a loose end the user checked off", () => {
    const git = "Open Seven and click Update for git";
    const long = `${git} (security fix for CVE-2026-1234)`;

    /** A thread whose user has just checked off `git`. */
    async function checkedOff() {
      const { harness, metadata, sent } = await loadSidebar(true);
      const post = async (input: Record<string, unknown>) =>
        JSON.stringify(
          await harness.behavior.callAgentTool(
            "post_decision_card",
            { summary: "Seven has updates.", ...input },
            { threadId: "coord", projectId: "project" },
          ),
        );
      const act = (itemId: string, action: string) =>
        harness.behavior.callRpc("actOnCard", { threadId: "coord", itemId, action });
      const states = () =>
        (
          metadata.get("coord")?.[DECISION_CARD_KEY] as ReturnType<typeof cardFromInput> | undefined
        )?.items.map((item) => item.state);
      const first = await post({ looseEnds: [git] });
      assert.doesNotMatch(first, /checked off/);
      assert.deepEqual(await act("l0", "done"), { ok: true });
      assert.equal(sent.length, 0);
      return { harness, post, act, states };
    }

    it("stays off when posted again, and the reply says so once", async () => {
      const { harness, post, states } = await checkedOff();
      try {
        const again = await post({ looseEnds: [git, "Open Seven and click Update for node"] });
        assert.deepEqual(states(), ["done", "open"]);
        assert.match(again, /on the user's homepage/);
        assert.match(again, /already checked off: “Open Seven and click Update for git”\./);
        assert.match(again, /Kept checked off.*“.*git” matches “.*git”/);
        assert.doesNotMatch(again, /node/);
        const unrelated = await post({ looseEnds: ["Sign the CLA"] });
        assert.deepEqual(states(), ["open"]);
        assert.doesNotMatch(unrelated, /checked off/);
      } finally {
        await harness.lifecycle.dispose();
      }
    });

    it("stays off when reworded, across a replaced and a cleared card", async () => {
      const { harness, post, states } = await checkedOff();
      try {
        await post({ looseEnds: ["Sign the CLA"] });
        const cleared = await post({});
        assert.match(cleared, /Cleared/);
        assert.equal(states(), undefined);
        for (const wording of [long, "In Seven, click Update for git"]) {
          const reply = await post({ looseEnds: [wording] });
          assert.deepEqual(states(), ["done"]);
          assert.ok(reply.includes(`“${wording}” matches “${git}”`), reply);
          assert.match(reply, /not on the user's homepage/);
        }
        const listed = (await harness.behavior.callRpc("listDecisions", {
          projectId: null,
        })) as Listed;
        assert.equal(listed.cards.length, 0);
        await harness.behavior.callRpc("clearCard", { threadId: "coord" });
        await post({ looseEnds: [long] });
        assert.deepEqual(states(), ["done"]);
      } finally {
        await harness.lifecycle.dispose();
      }
    });

    it("is named when the next post only clears the card", async () => {
      const { harness, post } = await checkedOff();
      try {
        assert.match(await post({}), /Cleared.*already checked off: “.*git”/);
      } finally {
        await harness.lifecycle.dispose();
      }
    });

    it("comes back when the agent relists it, and stays back", async () => {
      const { harness, post, states } = await checkedOff();
      try {
        const reply = await post({ relistLooseEnds: [`${git} (again: 2.53 is out)`] });
        assert.deepEqual(states(), ["open"]);
        assert.doesNotMatch(reply, /checked off/);
        await post({ looseEnds: [git] });
        assert.deepEqual(states(), ["open"]);
      } finally {
        await harness.lifecycle.dispose();
      }
    });

    it("comes back after the user reopens it, whatever its wording", async () => {
      const { harness, post, act, states } = await checkedOff();
      try {
        await post({ looseEnds: [long] });
        assert.deepEqual(await act("l0", "reopen"), { ok: true });
        await post({ looseEnds: [git] });
        assert.deepEqual(states(), ["open"]);
      } finally {
        await harness.lifecycle.dispose();
      }
    });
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
