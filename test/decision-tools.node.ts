import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { PNG } from "pngjs";
import {
  createFakePluginHost,
  makePluginAgentConfigurationContext,
  makeThreadResponse,
} from "@get-bb/plugin-sdk/testing";
import plugin from "../server.ts";
import type { CoordinatorRow, Decisions, Queue } from "../lib/decisions-contract.ts";
import { cardFromInput, DECISION_CARD_KEY } from "../lib/decisions.ts";

const DAY = 86_400_000;
/** The image files on the threads' machine. */
const IMAGE_FILES: Record<string, Buffer> = {
  "/work/a.png": Buffer.from("PNGDATA"),
  "/work/screen.png": PNG.sync.write(new PNG({ width: 64, height: 36 })),
};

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
          const file = IMAGE_FILES[path];
          if (file === undefined) throw new Error("ENOENT");
          return {
            content: file.toString("base64"),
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
            // Not a question, so no device changes the count.
            looseEnds: ["On your Mac, sign in"],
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

  it("name each coordinator, and say who is at work as the queue counts it", async () => {
    const worker = (id: string, changes: Parameters<typeof makeThreadResponse>[0]) =>
      makeThreadResponse({ id, projectId: "owned", status: "idle", ...changes });
    const between = worker("between", { parentThreadId: "coord" });
    const below = worker("below", { parentThreadId: "between", status: "active" });
    const fork = worker("fork", {
      parentThreadId: "coord",
      originKind: "fork",
      status: "active",
    });
    const { harness } = await loadSidebar(true, [], [between, below, fork]);
    const read = async () => {
      const { coordinators } = (await harness.behavior.callRpc("listCoordinators", {})) as {
        coordinators: CoordinatorRow[];
      };
      const queue = (await harness.behavior.callRpc("listQueue", {})) as {
        coordinators: { working: number };
      };
      assert.equal(queue.coordinators.working, coordinators.filter((row) => row.isWorking).length);
      return coordinators.map(({ title, isWorking }) => ({ title, isWorking }));
    };
    try {
      await harness.behavior.callRpc("setCoordinator", { threadId: "coord", value: "on" });
      assert.deepEqual(await read(), [{ title: "slicc-bios", isWorking: true }]);
      below.status = "idle";
      assert.deepEqual(await read(), [{ title: "slicc-bios", isWorking: false }]);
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

  describe("an item the user finished", () => {
    const git = "Open Seven and click Update for git";
    const long = `${git} (security fix for CVE-2026-1234, which lets a hostile repository run code)`;
    const node = "Open Seven and click Update for node";
    const beta = { question: "Ship the beta to testers?", options: ["Ship", "Wait"] };

    /** A coordinator thread with one posted card, and what the test does with it. */
    async function withCard(input: Record<string, unknown>) {
      const { harness, metadata, sent } = await loadSidebar(true);
      const post = async (next: Record<string, unknown>) => {
        const result = await harness.behavior.callAgentTool(
          "post_decision_card",
          { summary: "Seven has updates.", ...next },
          { threadId: "coord", projectId: "project" },
        );
        return typeof result === "object" && "content" in result
          ? {
              isError: result.isError === true,
              text: result.content.map((part) => (part.type === "text" ? part.text : "")).join(""),
            }
          : { isError: false, text: String(result) };
      };
      const act = async (itemId: string, action: string, answer?: string) =>
        assert.deepEqual(
          await harness.behavior.callRpc("actOnCard", {
            threadId: "coord",
            itemId,
            action,
            ...(answer === undefined ? {} : { answer }),
          }),
          { ok: true },
        );
      const stored = () => structuredClone(metadata.get("coord")?.[DECISION_CARD_KEY]);
      const states = () =>
        (stored() as ReturnType<typeof cardFromInput> | undefined)?.items.map((item) => [
          item.id,
          item.state,
        ]);
      const first = await post(input);
      assert.equal(first.isError, false);
      return { harness, metadata, sent, post, act, stored, states };
    }

    const day = new Date().toISOString().slice(0, 8);

    it("rejects the card that lists it again, reworded or not, and keeps the old card", async () => {
      const { harness, sent, post, act, stored } = await withCard({
        looseEnds: [git, "Sign the CLA"],
      });
      try {
        await act("l0", "done");
        assert.equal(sent.length, 0);
        const before = stored();
        for (const wording of [git, long, "In Seven, click Update for git"]) {
          const reply = await post({ looseEnds: [wording, "Sign the CLA"] });
          assert.equal(reply.isError, true);
          assert.ok(reply.text.includes(`You listed: “${wording}”`), reply.text);
          assert.ok(reply.text.includes(`The user checked off on ${day}`), reply.text);
          assert.ok(reply.text.includes(`UTC: “${git}”`), reply.text);
          // Only the repeat is named.
          assert.doesNotMatch(reply.text, /CLA/);
          assert.match(reply.text, /notRepeats/);
          assert.match(reply.text, /post the same items again unchanged/);
          assert.deepEqual(stored(), before);
        }
        const fixed = await post({ looseEnds: ["Sign the CLA"] });
        assert.equal(fixed.isError, false);
        assert.match(fixed.text, /^Posted\./);
        // The rejection told the agent already.
        assert.doesNotMatch(fixed.text, /checked off/);
      } finally {
        await harness.lifecycle.dispose();
      }
    });

    it("covers answered questions, steps the user ran and items handed back", async () => {
      const { harness, post, act, stored } = await withCard({
        questions: [beta],
        nextSteps: ["Merge the release branch into main", "Delete the old build folders"],
        looseEnds: ["Sign in to the npm registry"],
      });
      try {
        await act("q0", "answer", "Ship");
        await act("n0", "run");
        await act("n1", "handBack");
        await act("l0", "handBack");
        const before = stored();
        const reply = await post({
          questions: [{ question: "Should we ship the beta to the testers?" }],
          nextSteps: ["Merge the release branch to main now", "Delete the old build folders"],
          looseEnds: ["Sign in to the npm registry once more"],
        });
        assert.equal(reply.isError, true);
        assert.deepEqual(stored(), before);
        assert.match(
          reply.text,
          /The user answered on .* UTC: “Ship the beta to testers\?” Their answer: “Ship”/,
        );
        assert.match(reply.text, /The user told you to go ahead on .*“Merge the release branch/);
        assert.match(reply.text, /The user handed back to you on .*“Delete the old build folders”/);
        assert.match(reply.text, /The user handed back to you on .*“Sign in to the npm registry”/);
        assert.equal(reply.text.match(/You listed:/g)?.length, 4);
      } finally {
        await harness.lifecycle.dispose();
      }
    });

    it("lets the user dismiss a next step, and tells the agent not to start it", async () => {
      const { harness, sent, act, states } = await withCard({
        nextSteps: ["Merge the release branch into main", "Delete the old build folders"],
        looseEnds: [git],
      });
      try {
        await act("n1", "notNow");
        assert.deepEqual(states(), [
          ["n0", "open"],
          ["n1", "handedBack"],
          ["l0", "open"],
        ]);
        assert.equal(sent.length, 1);
        assert.match(
          JSON.stringify(sent[0]),
          /Not now, leave this until I ask for it: Delete the old build folders/,
        );
        assert.deepEqual(
          await harness.behavior.callRpc("actOnCard", {
            threadId: "coord",
            itemId: "l0",
            action: "notNow",
          }),
          { ok: false, reason: "That item cannot do this." },
        );
      } finally {
        await harness.lifecycle.dispose();
      }
    });

    it("is remembered after the card is replaced, cleared or dismissed", async () => {
      const { harness, post, act, states } = await withCard({ looseEnds: [git] });
      try {
        await act("l0", "done");
        const news = await post({ looseEnds: ["Sign the CLA"] });
        assert.match(news.text, /already checked off: “Open Seven and click Update for git”\./);
        assert.doesNotMatch((await post({ looseEnds: ["Sign the CLA"] })).text, /checked off/);
        assert.match((await post({})).text, /^Cleared/);
        assert.equal((await post({ looseEnds: [long] })).isError, true);
        assert.equal(states(), undefined);
        await harness.behavior.callRpc("clearCard", { threadId: "coord" });
        assert.equal((await post({ looseEnds: [git] })).isError, true);
      } finally {
        await harness.lifecycle.dispose();
      }
    });

    it("reaches the agent with what the user said about it", async () => {
      const { harness, sent, post } = await withCard({ looseEnds: [git] });
      try {
        await harness.behavior.callRpc("actOnCard", {
          threadId: "coord",
          itemId: "l0",
          action: "done",
          answer: "It took a while.",
        });
        assert.equal(sent.length, 1);
        assert.match(JSON.stringify(sent[0]), /"> Open Seven[^"]*\\n\\nDone: It took a while\."/);
        // That was the news already.
        assert.doesNotMatch((await post({ looseEnds: ["Buy a domain"] })).text, /checked off/);
      } finally {
        await harness.lifecycle.dispose();
      }
    });

    it("reaches the agent at once when it asked to be notified", async () => {
      const { harness, sent, post, act } = await withCard({
        looseEnds: [git, "Sign the CLA"],
        notifyWhenDone: [git],
      });
      try {
        await act("l1", "done");
        assert.equal(sent.length, 0);
        await act("l0", "done");
        assert.equal(sent.length, 1);
        assert.ok(JSON.stringify(sent[0]).includes(`Done: ${git}`));
        // Only the silent one is still news.
        const reply = await post({ looseEnds: ["Buy a domain"] });
        assert.match(reply.text, /already checked off: “Sign the CLA”\./);
        const wrong = await post({ looseEnds: ["Buy a domain"], notifyWhenDone: ["Buy domains"] });
        assert.equal(wrong.isError, true);
        assert.match(wrong.text, /match none: “Buy domains”/);
        // A relisted loose end can be waited for too.
        const again = await post({ relistLooseEnds: [git], notifyWhenDone: [git] });
        assert.equal(again.isError, false, again.text);
        await act("l0", "done");
        assert.equal(sent.length, 2);
      } finally {
        await harness.lifecycle.dispose();
      }
    });

    it("is still finished when it comes back for other devices", async () => {
      const { harness, post, act } = await withCard({ looseEnds: [git] });
      try {
        await act("l0", "done");
        const reply = await post({
          looseEnds: [git],
          looseEndDevices: [{ item: git, devices: ["mac"] }],
        });
        assert.equal(reply.isError, true);
        assert.ok(reply.text.includes(`The user checked off on ${day}`), reply.text);
      } finally {
        await harness.lifecycle.dispose();
      }
    });

    it("does not reject an item that is still open on the current card", async () => {
      const { harness, post, act, states } = await withCard({
        questions: [beta],
        looseEnds: [git, node],
      });
      try {
        await act("l0", "done");
        const reply = await post({
          questions: [beta],
          looseEnds: ["In Seven, click Update for node"],
        });
        assert.equal(reply.isError, false, reply.text);
        assert.deepEqual(states(), [
          ["q0", "open"],
          ["l0", "open"],
        ]);
      } finally {
        await harness.lifecycle.dispose();
      }
    });

    it("is listed as open once the agent confirms it, and stays listed", async () => {
      const { harness, post, act, states } = await withCard({
        questions: [beta],
        looseEnds: [git],
      });
      try {
        await act("q0", "answer", "Wait");
        await act("l0", "done");
        const again = `${git} (new: 2.54.1 is out)`;
        const input = { questions: [beta], looseEnds: [again] };
        // Confirming one of two is not enough.
        const half = await post({ ...input, notRepeats: [again] });
        assert.equal(half.isError, true);
        assert.doesNotMatch(half.text, /2\.54\.1/);
        const reply = await post({ ...input, notRepeats: [again, beta.question] });
        assert.equal(reply.isError, false, reply.text);
        assert.doesNotMatch(reply.text, /checked off/);
        const open = [
          ["q0", "open"],
          ["l0", "open"],
        ];
        assert.deepEqual(states(), open);
        // Open now, so the next card lists it without confirming again.
        assert.equal((await post(input)).isError, false);
        assert.deepEqual(states(), open);
      } finally {
        await harness.lifecycle.dispose();
      }
    });

    it("still comes back through relistLooseEnds", async () => {
      const { harness, post, act, states } = await withCard({ looseEnds: [git] });
      try {
        await act("l0", "done");
        const reply = await post({ relistLooseEnds: [`${git} (again: 2.53 is out)`] });
        assert.equal(reply.isError, false);
        assert.doesNotMatch(reply.text, /checked off/);
        assert.deepEqual(states(), [["l0", "open"]]);
      } finally {
        await harness.lifecycle.dispose();
      }
    });

    it("goes through when a session without the new inputs posts the same card again", async () => {
      const { harness, metadata, post, act, states } = await withCard({
        questions: [beta],
        looseEnds: [git],
      });
      try {
        await act("q0", "answer", "Wait");
        await act("l0", "done");
        const card = {
          questions: [{ question: "Ship the beta to testers now?" }],
          looseEnds: [long, "Sign the CLA"],
        };
        assert.equal((await post(card)).isError, true);
        // A changed card is checked again, and so is the first one after it.
        const changed = { ...card, looseEnds: [git, "Sign the CLA"] };
        assert.equal((await post(changed)).isError, true);
        assert.equal((await post(card)).isError, true);
        const reply = await post({ ...card, summary: "The fix is out, so please look again." });
        assert.equal(reply.isError, false, reply.text);
        assert.deepEqual(states(), [
          ["q0", "open"],
          ["l0", "open"],
          ["l1", "open"],
        ]);
        assert.equal(metadata.get("coord")?.rejectedDecisionCard, undefined);
        const listed = (await harness.behavior.callRpc("listDecisions", {
          projectId: null,
        })) as Listed;
        assert.equal(listed.cards.length, 1);
        // The pass is spent: after a clear, the same card is checked again.
        await post({});
        assert.equal((await post(card)).isError, true);
      } finally {
        await harness.lifecycle.dispose();
      }
    });

    it("names an item the user finished between the rejection and the same card", async () => {
      const { harness, post, act } = await withCard({ questions: [beta], looseEnds: [git] });
      try {
        await act("l0", "done");
        const card = { questions: [beta], looseEnds: [git] };
        assert.equal((await post(card)).isError, true);
        await act("q0", "answer", "Ship");
        const reply = await post(card);
        assert.equal(reply.isError, true);
        assert.match(reply.text, /Their answer: “Ship”/);
        assert.equal((await post(card)).isError, false);
      } finally {
        await harness.lifecycle.dispose();
      }
    });

    it("is forgotten when the user reopens it", async () => {
      const { harness, post, act, states } = await withCard({ looseEnds: [git] });
      try {
        await act("l0", "done");
        await act("l0", "reopen");
        await post({});
        assert.equal((await post({ looseEnds: [long] })).isError, false);
        assert.deepEqual(states(), [["l0", "open"]]);
      } finally {
        await harness.lifecycle.dispose();
      }
    });

    it("carries over what an earlier version remembered", async () => {
      const { harness, metadata, post } = await withCard({ looseEnds: ["Sign the CLA"] });
      try {
        const { finishedItems: _new, ...rest } = metadata.get("coord")!;
        metadata.set("coord", {
          ...rest,
          checkedOffLooseEnds: [{ text: git, at: Date.now() - DAY, told: true }],
        });
        assert.equal((await post({ looseEnds: [long] })).isError, true);
        assert.equal((await post({ looseEnds: ["Sign the CLA"] })).isError, false);
        assert.equal(metadata.get("coord")?.checkedOffLooseEnds, undefined);
        assert.equal((await post({ looseEnds: [long] })).isError, true);
      } finally {
        await harness.lifecycle.dispose();
      }
    });
  });

  it("a loose end says where it can be done, and the agent hears what was filled in", async () => {
    const { harness, metadata } = await loadSidebar(true);
    const post = async (input: Record<string, unknown>) => {
      const result = await harness.behavior.callAgentTool(
        "post_decision_card",
        { summary: "The build is out.", ...input },
        { threadId: "coord", projectId: "project" },
      );
      return typeof result === "string" ? result : JSON.stringify(result);
    };
    const listed = async () => {
      const { cards } = (await harness.behavior.callRpc("listDecisions", {
        projectId: null,
      })) as Decisions;
      return cards.flatMap(({ items }) => items.map(({ text, devices }) => [text, devices]));
    };
    const [update, mac, sign] = ["Update it in TestFlight", "On your Mac, update it", "Sign it"];
    try {
      const looseEnds = [update, mac, sign];
      const reply = await post({
        looseEnds,
        looseEndDevices: [{ item: update, devices: ["ipad", "iphone"] }],
      });
      assert.match(reply, /^Posted\./);
      // Only what the agent didn't say itself.
      assert.ok(reply.includes(`on the others: “${mac}” (mac).`), reply);
      assert.match(reply, /looseEndDevices/);
      const all = [
        [update, ["iphone", "ipad"]],
        [mac, ["mac"]],
        [sign, undefined],
      ];
      assert.deepEqual(await listed(), all);

      const wrong = await post({
        looseEnds,
        looseEndDevices: [{ item: "Update it", devices: ["ipad"] }],
      });
      assert.match(wrong, /Not posted: `looseEndDevices` must quote .* match none: “Update it”/);
      await assert.rejects(
        post({ looseEnds, looseEndDevices: [{ item: update, devices: ["tv"] }] }),
        /iphone/,
      );
      assert.deepEqual(await listed(), all, "a refused card leaves the one before");

      const anywhere = await post({ looseEnds, looseEndDevices: [{ item: mac, devices: [] }] });
      assert.doesNotMatch(anywhere, /begin with a device/);
      assert.deepEqual(await listed(), [
        [update, undefined],
        [mac, []],
        [sign, undefined],
      ]);

      // A card from before there were devices.
      metadata.set("coord", {
        [DECISION_CARD_KEY]: {
          version: 1,
          postedAt: Date.now(),
          summary: "s",
          items: [{ id: "l0", kind: "loose", text: mac, state: "open" }],
        },
      });
      assert.deepEqual(await listed(), [[mac, ["mac"]]]);
    } finally {
      await harness.lifecycle.dispose();
    }
  });

  it("a card has its links apart from its words, and one with a wrong link isn't posted", async () => {
    const { harness, metadata } = await loadSidebar(true);
    const url = "https://github.com/ai-ecoverse/bb-decisions/pull/12";
    const post = (input: Record<string, unknown>) =>
      harness.behavior.callAgentTool(
        "post_decision_card",
        { summary: `See [the report](${url}).`, ...input },
        { threadId: "coord", projectId: "project" },
      );
    const act = (itemId: string, action: string) =>
      harness.behavior.callRpc("actOnCard", { threadId: "coord", itemId, action });
    try {
      const looseEnds = [`Review [PR 12](${url})`];
      await post({ looseEnds });
      const listed = (await harness.behavior.callRpc("listDecisions", {
        projectId: null,
      })) as Decisions;
      const [card] = listed.cards;
      assert.deepEqual(
        [card!.summary, card!.summaryLinks],
        ["See the report.", [{ at: 4, length: 10, url }]],
      );
      assert.deepEqual(card!.items, [
        {
          id: "l0",
          kind: "loose",
          text: "Review PR 12",
          links: [{ at: 7, length: 5, url }],
          state: "open",
        },
      ]);
      const before = structuredClone(metadata.get("coord"));
      const refused = [
        [{ looseEnds: ["Open [it](bbvision://settings)"] }, /looseEnds\.0: .*bbvision: address/],
        [{ nextSteps: ["Open [it](bb://threads/x)"] }, /nextSteps\.0: .*bb: address/],
        [{ questions: [{ question: "?", options: ["a", `[b](${url})`] }] }, /text of the question/],
      ] as const;
      for (const [input, why] of refused) await assert.rejects(post(input), why);
      assert.deepEqual(metadata.get("coord"), before);

      // Once it is checked off, no other link makes it a new one, and the agent reads the words.
      await act("l0", "done");
      const reply = (await post({ looseEnds: ["Review [PR 12](https://a.b/)"] })) as {
        isError?: boolean;
        content: Array<{ text: string }>;
      };
      assert.equal(reply.isError, true);
      assert.ok(reply.content[0]!.text.includes("You listed: “Review PR 12”"));
      assert.match(reply.content[0]!.text, /checked off on .*: “Review PR 12”/);
      assert.match(String(await post({ looseEnds, notRepeats: looseEnds })), /^Posted\./);

      // What an earlier version stored goes out without its Markdown, too.
      metadata.set("coord", {
        [DECISION_CARD_KEY]: {
          version: 1,
          postedAt: 1,
          summary: "s",
          items: [{ id: "l0", kind: "loose", text: looseEnds[0], state: "open" }],
        },
      });
      const old = await harness.behavior.callRpc("listDecisions", { projectId: null });
      assert.deepEqual((old as Decisions).cards[0]!.items, card!.items);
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

  it("serves the pictures of what a question is about apart from its options' images", async () => {
    const { harness } = await loadSidebar(true);
    const post = (contextImages: string[]) =>
      harness.behavior.callAgentTool(
        "post_decision_card",
        {
          summary: "The screens are redesigned.",
          questions: [
            { question: "Are they right now?", options: ["Approve", "Not yet"], contextImages },
          ],
        },
        { threadId: "coord", projectId: "project" },
      );
    const status = async (query: string) =>
      (
        await harness.behavior.fetchHttp(
          "GET",
          `/decision-image?threadId=coord&itemId=q0&v=1&${query}`,
        )
      ).status;
    try {
      const refused = await post(["/work/a.png", "/work/missing.png"]);
      assert.equal(typeof refused === "object" && refused.isError, true);
      assert.match(JSON.stringify(refused), /missing\.png/);

      assert.match(
        JSON.stringify(await post(["https://example.com/list.png", "/work/screen.png"])),
        /Posted/,
      );
      const queue = (await harness.behavior.callRpc("listQueue", {})) as Queue;
      assert.deepEqual(queue.entries.find((entry) => entry.threadId === "coord")?.contextImages, [
        { image: "https://example.com/list.png", size: null },
        { image: "/work/screen.png", size: { width: 64, height: 36 } },
      ]);
      const served = await harness.behavior.fetchHttp(
        "GET",
        "/decision-image?threadId=coord&itemId=q0&contextIndex=1",
      );
      assert.equal(served.status, 200);
      assert.equal(served.headers.get("content-type"), "image/png");
      const bytes = Buffer.from(await served.arrayBuffer());
      assert.deepEqual(bytes, IMAGE_FILES["/work/screen.png"]);
      // A URL is shown as given, never fetched through the route.
      assert.equal(await status("contextIndex=0"), 404);
      assert.equal(await status("contextIndex=2"), 404);
      // The options have no images, so none is taken for another.
      assert.equal(await status("index=1"), 404);
    } finally {
      await harness.lifecycle.dispose();
    }
  });
});
