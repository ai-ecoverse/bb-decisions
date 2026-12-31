import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { describe, it } from "node:test";
import { createFakePluginHost, makeThreadResponse } from "@get-bb/plugin-sdk/testing";
import plugin from "../server.ts";
import { COVER_TAG } from "../lib/covers-contract.ts";
import { hueOfName, hueWithin } from "../lib/covers.ts";
import { DECISION_TAGS, decisionsContractEntries, type Queue } from "../lib/decisions-contract.ts";
import { cardFromInput, DECISION_CARD_KEY } from "../lib/decisions.ts";
import { isForDevice } from "../lib/devices.ts";
import { ALREADY_ANSWERED, ALREADY_OUT } from "../lib/held-answers.ts";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const HOLD = 0.15;
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const afterHold = () => pause(HOLD * 1000 + 100);

type Outcome = { ok: boolean; reason?: string; answerId?: string; sendsAt?: number };
type Pending = {
  id: string;
  status: string;
  createdAt: number;
  payload: unknown;
  origin?: unknown;
};

const question = (id: string, createdAt: number, shortLabel = "First bed"): Pending => ({
  id,
  status: "pending",
  createdAt,
  origin: { kind: "plugin", pluginId: "ask-user-question", rendererId: "ask-user-question" },
  payload: {
    kind: "plugin",
    title: "Question",
    data: {
      questions: [
        {
          id: "q0",
          prompt: "Which bed do we dig first?",
          shortLabel,
          multiSelect: false,
          allowFreeText: true,
          options: [
            { value: "roses", label: "Roses (Recommended)" },
            { value: "herbs", label: "Herbs" },
          ],
        },
      ],
    },
  },
});
const approval = (id: string, createdAt: number, subject: unknown): Pending => ({
  id,
  status: "pending",
  createdAt,
  payload: {
    kind: "approval",
    subject,
    reason: null,
    availableDecisions: ["allow_once", "allow_for_session", "deny"],
  },
});

async function load({ automations }: { automations?: () => unknown } = {}) {
  const now = Date.now();
  const threads = new Map<string, ReturnType<typeof makeThreadResponse>>();
  const interactions = new Map<string, Pending[]>();
  const metadata = new Map<string, Record<string, unknown>>();
  const outputs = new Map<string, string>();
  const calls: Array<{ do: string; [key: string]: unknown }> = [];
  const gate = { open: Promise.resolve() };
  const add = (id: string, extra: Record<string, unknown> = {}) => {
    const thread = makeThreadResponse({
      id,
      projectId: "proj_garden",
      title: `Title of ${id}`,
      parentThreadId: null,
      status: "idle",
      createdAt: now - 5 * HOUR,
      latestAttentionAt: now - 2 * HOUR,
      statusChangedAt: now - 2 * HOUR,
      updatedAt: now - 2 * HOUR,
      ...extra,
    } as never);
    threads.set(id, thread);
    return thread;
  };
  const ask = (threadId: string, ...pending: Pending[]) => {
    interactions.set(threadId, pending);
    Object.assign(threads.get(threadId)!, { hasPendingInteraction: pending.length > 0 });
  };
  const settle = async (name: string, args: { threadId: string; interactionId: string }) => {
    calls.push({ do: name, ...args });
    await gate.open;
    const open = interactions.get(args.threadId) ?? [];
    if (!open.some(({ id }) => id === args.interactionId)) throw new Error("409: not pending");
    ask(args.threadId, ...open.filter(({ id }) => id !== args.interactionId));
    return {} as never;
  };
  const { bb, harness } = createFakePluginHost({
    pluginId: "decisions",
    settings: { agentDecisionCards: true, agentSelfSnooze: true },
    agentSkillIds: ["configure-gtd-naming"],
    sdk: {
      subscribe: () => () => {},
      plugins: {
        list: async () =>
          ({
            plugins: automations ? [{ id: "automations", enabled: true, status: "running" }] : [],
          }) as never,
        callRpc: async () => {
          if (!automations) throw new Error("no such plugin");
          return automations() as never;
        },
      },
      projects: {
        list: async () =>
          [
            { id: "proj_garden", name: "Garden", kind: "standard", gitRemoteUrl: null },
            { id: "proj_kitchen", name: "Kitchen", kind: "standard", gitRemoteUrl: null },
          ] as never,
      },
      threads: {
        interactions: {
          list: async ({ threadId }) => (interactions.get(threadId) ?? []) as never,
          respond: async (args) => settle("respond", args as never),
          resolve: async (args) => settle("resolve", args as never),
          cancel: async (args) => settle("cancel", args as never),
        },
        events: {
          list: async ({ types }) =>
            (types?.includes("item/started")
              ? [
                  { data: { item: { id: "item_1", changes: [] } } },
                  {
                    data: { item: { id: "item_1", changes: [{ path: "/beds.md", kind: "add" }] } },
                  },
                ]
              : [{ data: { message: "The model is overloaded" } }]) as never,
        },
        get: async ({ threadId }) => threads.get(threadId)!,
        list: async (args) =>
          (args.archived ? [] : [...threads.values()])
            .filter(
              (thread) =>
                (!args.threadIds || args.threadIds.includes(thread.id)) &&
                (!args.parentThreadId || args.parentThreadId === thread.parentThreadId) &&
                (!args.projectId || args.projectId === thread.projectId),
            )
            .slice(args.offset ?? 0),
        count: async () => ({ total: 0 }),
        promptHistory: async () => [],
        output: async ({ threadId }) => ({ output: outputs.get(threadId) ?? "All done." }),
        send: async ({ threadId, input }) => {
          const [words, ...pictures] = input;
          calls.push({
            do: "send",
            threadId,
            text: (words as { text: string }).text,
            ...(pictures.length === 0 ? {} : { pictures }),
          });
          return {} as never;
        },
        retry: async ({ threadId }) => {
          calls.push({ do: "retry", threadId });
          return {} as never;
        },
        markRead: async ({ threadId }) => threads.get(threadId)! as never,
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
  const app = {
    now,
    calls,
    gate,
    outputs,
    metadata,
    interactions,
    add,
    ask,
    harness,
    card: (threadId: string, input: Parameters<typeof cardFromInput>[0], at: number) =>
      metadata.set(threadId, { [DECISION_CARD_KEY]: cardFromInput(input, at) }),
    queue: async () => (await app.harness.behavior.callRpc("listQueue", {})) as Queue,
    answer: async (entryId: string, action: string, extra: Record<string, unknown> = {}) =>
      (await app.harness.behavior.callRpc("answerQueue", {
        entryId,
        action,
        holdSeconds: HOLD,
        ...extra,
      })) as Outcome,
    undo: async (answerId: string) =>
      (await app.harness.behavior.callRpc("undoAnswer", { answerId })) as Outcome,
    restart: async () => {
      const next = await app.harness.lifecycle.reload(plugin);
      app.harness = next.harness as typeof harness;
    },
    resume: () => {
      app.harness.behavior.runService("held-answers");
    },
    kinds: async () => (await app.queue()).entries.map(({ kind, threadId }) => [kind, threadId]),
  };
  return app;
}
type App = Awaited<ReturnType<typeof load>>;

const withApp =
  (run: (app: App) => Promise<void>, options?: Parameters<typeof load>[0]) => async () => {
    const app = await load(options);
    try {
      await run(app);
    } finally {
      await app.harness.lifecycle.dispose();
    }
  };

const asked = async (app: App) => {
  app.add("asks");
  app.ask("asks", question("int_1", app.now - HOUR));
  const [entry] = (await app.queue()).entries;
  return entry!;
};

describe("the queue", () => {
  it(
    "gives a coordinator its own colour when it's asked before anything else",
    withApp(async (app) => {
      const garden = hueOfName("Garden");
      app.add("chief");
      app.add("worker", { parentThreadId: "chief" });
      app.metadata.set("chief", { coordinatorOverride: "on" });
      app.card("worker", { summary: "s", questions: [{ question: "Which hose?" }] }, app.now);
      const { covers } = await app.queue();
      const hues = Object.fromEntries(covers.map(({ threadId, hue }) => [threadId, hue]));
      assert.notEqual(hueWithin(garden, "chief"), garden, "a worker's colour would be the same");
      assert.deepEqual(hues, { chief: garden, worker: hueWithin(garden, "worker") });
    }),
  );

  it("is told of new covers", () => {
    assert.deepEqual(decisionsContractEntries.listQueue.tags(), [DECISION_TAGS.queue, COVER_TAG]);
  });

  it(
    "says how each thread it names looks, and its coordinator",
    withApp(async (app) => {
      app.add("coord");
      app.add("worker", { parentThreadId: "coord" });
      app.add("quiet");
      await app.harness.behavior.callRpc("setCoordinator", { threadId: "coord", value: "on" });
      await app.harness.behavior.callRpc("setCover", { threadId: "worker", hue: 200 });
      app.card("worker", { summary: "s", questions: [{ question: "Which hose?" }] }, app.now);
      const { covers } = await app.queue();
      assert.deepEqual(covers.map(({ threadId, picture }) => [threadId, picture]).sort(), [
        ["coord", null],
        ["worker", null],
      ]);
      assert.deepEqual(
        covers.map(({ createdAt }) => createdAt),
        [app.now - 5 * HOUR, app.now - 5 * HOUR],
      );
      assert.equal(covers.find(({ threadId }) => threadId === "worker")?.hue, 200);
    }),
  );

  it(
    "keeps a worker's question when its coordinator snoozes itself, not when the user snoozes both",
    withApp(async (app) => {
      app.add("coord");
      app.add("worker", { parentThreadId: "coord" });
      app.card("worker", { summary: "s", questions: [{ question: "Which hose?" }] }, app.now);
      const asked = [["question", "worker"]];
      await app.harness.behavior.callAgentTool(
        "snooze_this_thread",
        { minutes: 45 },
        { threadId: "coord", projectId: "proj_garden" },
      );
      assert.deepEqual(await app.kinds(), asked);
      await app.harness.behavior.callRpc("snooze", {
        threadId: "coord",
        snoozedUntil: app.now + HOUR,
      });
      assert.deepEqual(await app.kinds(), []);
    }),
  );

  it(
    "lists every kind in one order with its thread, project and coordinator",
    withApp(async (app) => {
      app.add("coord");
      await app.harness.behavior.callRpc("setCoordinator", { threadId: "coord", value: "on" });
      app.add("stands", { projectId: "proj_kitchen" });
      app.outputs.set("stands", "The oven heats. I'll add the bread once it is hot.");
      app.add("broke", { status: "error", parentThreadId: "coord" });
      app.add("asks", { parentThreadId: "coord" });
      app.ask(
        "asks",
        question("int_q", app.now - 50 * MINUTE),
        approval("int_a", app.now - 40 * MINUTE, { kind: "command", command: "make test" }),
        approval("int_p", app.now - 30 * MINUTE, { kind: "plan", plan: "# New beds\n\nDig." }),
        {
          id: "int_s",
          status: "pending",
          createdAt: app.now - 20 * MINUTE,
          origin: { kind: "plugin", pluginId: "secrets", rendererId: "secret-request" },
          payload: { kind: "plugin", title: "Secret", data: { purpose: "Weather", fields: [] } },
        },
      );
      app.add("cards", { projectId: "proj_kitchen" });
      app.card(
        "cards",
        { summary: "s", nextSteps: ["Order seeds"], looseEnds: ["Return the spade"] },
        app.now - HOUR,
      );
      app.add("hidden", { visibility: "hidden", status: "error" });
      const queue = await app.queue();
      assert.deepEqual(
        queue.entries.map(({ kind, threadId }) => [kind, threadId]),
        [
          ["failed", "broke"],
          ["stuck", "stands"],
          ["question", "asks"],
          ["approval", "asks"],
          ["plan", "asks"],
          ["secret", "asks"],
          ["ready", "cards"],
          ["loose", "cards"],
        ],
      );
      const [failed, stuck, first] = queue.entries;
      assert.equal(failed!.detail, "The model is overloaded");
      assert.equal(stuck!.text, "I'll add the bread once it is hot.");
      assert.equal(first!.projectName, "Garden");
      assert.equal(first!.short, "First bed");
      assert.equal(first!.recommended, "roses");
      assert.deepEqual(first!.coordinator, { threadId: "coord", title: "Title of coord" });
      assert.equal(stuck!.coordinator, null);
      assert.deepEqual(queue.coordinators, { total: 1, working: 0 });
      assert.equal(queue.pulls, null);
      assert.equal(queue.mergedLastHour, null);
    }),
  );

  it(
    "counts the workers left idle with work below the thread that asks",
    withApp(async (app) => {
      app.add("lead");
      app.ask("lead", question("int_1", app.now));
      app.add("other");
      app.ask("other", question("int_2", app.now - HOUR));
      app.add("held-up", { parentThreadId: "lead" });
      app.outputs.set("held-up", "The draft is ready. Which colour do you want?");
      app.add("deeper", { parentThreadId: "held-up" });
      app.outputs.set("deeper", "I'll go on once the draft is agreed.");
      app.add("finished", { parentThreadId: "lead" });
      app.add("busy", { parentThreadId: "lead", status: "active" });
      app.outputs.set("busy", "I'll go on once the draft is agreed.");
      const { entries } = await app.queue();
      assert.deepEqual(
        entries.map(({ threadId, waiting }) => [threadId, waiting]),
        [
          ["lead", 2],
          ["other", 0],
        ],
      );
    }),
  );
});

describe("answers", () => {
  it(
    "holds an answer, shows it to every device and then sends it once",
    withApp(async (app) => {
      const entry = await asked(app);
      const before = app.harness.inspection.experimental_rpcInvalidations.length;
      const held = await app.answer(entry.id, "answer", { values: ["herbs"] });
      assert.equal(held.ok, true);
      const during = await app.queue();
      assert.deepEqual(during.entries, []);
      assert.deepEqual(during.held, [
        {
          answerId: held.answerId,
          entryId: entry.id,
          threadId: "asks",
          label: "Herbs",
          sendsAt: held.sendsAt,
        },
      ]);
      assert.deepEqual(app.calls, []);
      await afterHold();
      assert.equal(app.calls.length, 1);
      assert.deepEqual(app.calls[0], {
        do: "respond",
        threadId: "asks",
        interactionId: "int_1",
        value: { answers: { q0: { selected: ["herbs"] } } },
      });
      assert.deepEqual((await app.queue()).held, []);
      const told = JSON.stringify(
        app.harness.inspection.experimental_rpcInvalidations.slice(before),
      );
      assert.ok(told.includes(`"${DECISION_TAGS.queue}"`));
    }),
  );

  it(
    "takes a held answer back, and the entry returns",
    withApp(async (app) => {
      const entry = await asked(app);
      const held = await app.answer(entry.id, "answer", { text: "The herbs" });
      assert.deepEqual(await app.undo(held.answerId!), { ok: true });
      await afterHold();
      assert.deepEqual(app.calls, []);
      assert.deepEqual(
        (await app.queue()).entries.map(({ id }) => id),
        [entry.id],
      );
      assert.equal((await app.answer(entry.id, "answer", { values: ["roses"] })).ok, true);
    }),
  );

  it(
    "says that it is too late to undo once the answer is going out",
    withApp(async (app) => {
      const entry = await asked(app);
      let open = () => {};
      app.gate.open = new Promise((resolve) => (open = resolve));
      const held = await app.answer(entry.id, "answer", { values: ["herbs"] });
      await afterHold();
      assert.equal(app.calls.length, 1);
      assert.deepEqual(await app.undo(held.answerId!), { ok: false, reason: ALREADY_OUT });
      open();
      await pause(20);
      assert.equal(app.calls.length, 1);
      assert.deepEqual(await app.undo(held.answerId!), { ok: false, reason: ALREADY_OUT });
    }),
  );

  it(
    "sends or takes back, never both, when undo arrives as the hold ends",
    withApp(async (app) => {
      app.add("asks");
      for (let round = 0; round < 8; round++) {
        app.ask("asks", question(`int_${round}`, app.now));
        app.calls.length = 0;
        const [entry] = (await app.queue()).entries;
        const held = await app.answer(entry!.id, "answer", {
          values: ["herbs"],
          holdSeconds: 0.03,
        });
        await pause(26 + round);
        const undone = await app.undo(held.answerId!);
        await pause(60);
        assert.equal(app.calls.length, undone.ok ? 0 : 1);
      }
    }),
  );

  it(
    "lets the first of two devices win",
    withApp(async (app) => {
      const entry = await asked(app);
      const [first, second] = await Promise.all([
        app.answer(entry.id, "answer", { values: ["herbs"] }),
        app.answer(entry.id, "answer", { values: ["roses"] }),
      ]);
      assert.deepEqual([first, second].map(({ ok }) => ok).sort(), [false, true]);
      const lost = first.ok ? second : first;
      assert.equal(lost.reason, ALREADY_ANSWERED);
      await afterHold();
      assert.equal(app.calls.length, 1);
    }),
  );

  it(
    "drops an answer when the question was answered elsewhere during the hold",
    withApp(async (app) => {
      const entry = await asked(app);
      assert.equal((await app.answer(entry.id, "answer", { values: ["herbs"] })).ok, true);
      app.ask("asks");
      await afterHold();
      assert.deepEqual(app.calls, []);
      const queue = await app.queue();
      assert.deepEqual([queue.held, queue.entries], [[], []]);
      const late = await app.answer(entry.id, "answer", { values: ["herbs"] });
      assert.equal(late.ok, false);
      assert.ok(late.reason);
    }),
  );

  it(
    "sends at once with no hold and reports what went wrong",
    withApp(async (app) => {
      const entry = await asked(app);
      const wrong = await app.answer(entry.id, "answer", { values: ["tulips"], holdSeconds: 0 });
      assert.equal(wrong.ok, false);
      const sent = await app.answer(entry.id, "answer", { values: ["roses"], holdSeconds: 0 });
      assert.equal(sent.ok, true);
      assert.equal(app.calls.length, 1);
    }),
  );

  it(
    "sends an answer held across a restart exactly once",
    withApp(async (app) => {
      const entry = await asked(app);
      const held = await app.answer(entry.id, "answer", { values: ["herbs"] });
      await app.restart();
      assert.deepEqual(
        (await app.queue()).held.map(({ answerId }) => answerId),
        [held.answerId],
      );
      await afterHold();
      assert.deepEqual(app.calls, []);
      app.resume();
      await pause(60);
      assert.equal(app.calls.length, 1);
      assert.deepEqual((await app.queue()).held, []);
    }),
  );

  it(
    "never sends an answer twice that was going out when the plugin stopped",
    withApp(async (app) => {
      const entry = await asked(app);
      let open = () => {};
      app.gate.open = new Promise((resolve) => (open = resolve));
      await app.answer(entry.id, "answer", { values: ["herbs"] });
      await afterHold();
      assert.equal(app.calls.length, 1);
      await app.restart();
      app.resume();
      await pause(60);
      assert.equal(app.calls.length, 1);
      const queue = await app.queue();
      assert.deepEqual(queue.held, []);
      assert.equal(queue.entries.length, 1);
      open();
      await pause(20);
      assert.equal(app.calls.length, 1);
      assert.deepEqual((await app.queue()).entries, []);
    }),
  );

  it(
    "can still be taken back after a restart",
    withApp(async (app) => {
      const entry = await asked(app);
      const held = await app.answer(entry.id, "answer", { values: ["herbs"] });
      await app.restart();
      app.resume();
      assert.equal((await app.undo(held.answerId!)).ok, true);
      await afterHold();
      assert.deepEqual(app.calls, []);
    }),
  );

  it(
    "allows a command, starts a plan and sends a plan back with a wish",
    withApp(async (app) => {
      app.add("asks");
      const once = async (subject: unknown, action: string, extra = {}) => {
        app.calls.length = 0;
        app.ask("asks", approval("int_1", app.now, subject));
        const [entry] = (await app.queue()).entries;
        const outcome = await app.answer(entry!.id, action, { holdSeconds: 0, ...extra });
        assert.equal(outcome.ok, true, outcome.reason);
        return app.calls.map(({ do: call, resolution, text }) => [call, resolution ?? text]);
      };
      app.ask("asks", approval("int_1", app.now, { kind: "file_change", itemId: "item_1" }));
      assert.equal((await app.queue()).entries[0]!.detail, "Create /beds.md");
      const plan = { kind: "plan", plan: "# New beds" };
      const allowed = { decision: "allow_once", grantedPermissions: null };
      assert.deepEqual(await once({ kind: "command", command: "make test" }, "allow"), [
        ["resolve", allowed],
      ]);
      assert.deepEqual(await once(plan, "run"), [["resolve", allowed]]);
      assert.deepEqual(await once(plan, "deny", { text: "Roses first" }), [
        ["resolve", { decision: "deny" }],
        ["send", "Roses first"],
      ]);
    }),
  );

  it(
    "keeps both answers when two items of one card go out together",
    withApp(async (app) => {
      app.add("cards");
      app.card(
        "cards",
        { summary: "s", questions: [{ question: "Which bed?" }], nextSteps: ["Order seeds"] },
        app.now,
      );
      const [which, order] = (await app.queue()).entries;
      await Promise.all([
        app.answer(which!.id, "answer", { text: "Herbs" }),
        app.answer(order!.id, "handBack"),
      ]);
      await afterHold();
      assert.deepEqual((await app.queue()).entries, []);
      const texts = app.calls.map(({ text }) => String(text));
      assert.equal(texts.length, 2);
      assert.ok(texts.some((text) => text.includes("Herbs")));
      assert.ok(texts.includes("Not now, leave this until I ask for it: Order seeds"));
      const card = app.metadata.get("cards")![DECISION_CARD_KEY] as {
        items: Array<{ state: string }>;
      };
      assert.deepEqual(
        card.items.map(({ state }) => state),
        ["answered", "handedBack"],
      );
    }),
  );

  it(
    "puts one item of a card off and leaves the others and the thread alone",
    withApp(async (app) => {
      app.add("cards");
      const post = { summary: "s", nextSteps: ["Order seeds"], looseEnds: ["Try the new hose"] };
      app.card("cards", post, app.now);
      const [order, hose] = (await app.queue()).entries;
      assert.equal((await app.answer(hose!.id, "later")).reason, "Say until when.");
      const until = Date.now() + HOUR;

      const held = await app.answer(hose!.id, "later", { until });
      assert.deepEqual(await app.kinds(), [["ready", "cards"]]);
      assert.equal((await app.undo(held.answerId!)).ok, true);
      assert.equal((await app.queue()).entries.length, 2);

      assert.equal((await app.answer(hose!.id, "later", { until, holdSeconds: 0 })).ok, true);
      const { entries, later } = await app.queue();
      assert.deepEqual(
        entries.map(({ id }) => id),
        [order!.id],
      );
      assert.deepEqual(
        later.map(({ id, until: back }) => [id, back]),
        [[hose!.id, until]],
      );
      assert.deepEqual(app.calls, []);
      const { cards } = (await app.harness.behavior.callRpc("listDecisions", {
        projectId: null,
      })) as { cards: Array<{ items: unknown[] }> };
      assert.equal(cards[0]!.items.length, 2);

      const itemId = hose!.source.type === "card" ? hose!.source.itemId : "";
      const back = { threadId: "cards", itemId, action: "now" };
      const pictures = [{ path: "drawn.png" }];
      const drawn = { ...back, action: "done", pictures };
      assert.deepEqual(await app.harness.behavior.callRpc("actOnCard", drawn), {
        ok: false,
        reason: "Pictures only go with an answer to a card.",
      });
      assert.deepEqual(await app.harness.behavior.callRpc("actOnCard", back), { ok: true });
      assert.equal((await app.queue()).entries.length, 2);
    }),
  );

  it(
    "takes words about a next step, which then is settled",
    withApp(async (app) => {
      app.add("cards");
      app.card("cards", { summary: "s", nextSteps: ["Order seeds", "Dig a bed"] }, app.now);
      const [order, dig] = (await app.queue()).entries;
      const now = { holdSeconds: 0 };
      assert.equal((await app.answer(order!.id, "ask", now)).ok, false);
      assert.equal((await app.answer(order!.id, "ask", { ...now, text: "Only beans" })).ok, true);
      assert.deepEqual(
        app.calls.map(({ do: what, text }) => [what, text]),
        [["send", "Answer to “Order seeds”: Only beans"]],
      );
      assert.deepEqual(
        (await app.queue()).entries.map(({ id }) => id),
        [dig!.id],
      );
    }),
  );

  it(
    "sends words about a loose end with the item as a quote, and takes back both",
    withApp(async (app) => {
      app.add("cards");
      app.card(
        "cards",
        {
          summary: "s",
          looseEnds: ["Look at [the beds](https://a.b/c)", "Try the hose", "Dig"],
          notifyWhenDone: ["Look at the beds"],
        },
        app.now,
      );
      const { entries } = await app.queue();
      const [beds, hose, dig] = ["Look at the beds", "Try the hose", "Dig"].map((words) =>
        entries.find((entry) => entry.text === words),
      );
      assert.equal(beds!.quote, "> Look at [the beds](https://a.b/c)");
      const text = "They look good, but the last one is dry.";
      const sent = () => app.calls.map((call) => String(call.text)).sort();
      const held = await app.answer(beds!.id, "done", { text });
      assert.equal((await app.undo(held.answerId!)).ok, true);
      await afterHold();
      assert.deepEqual(sent(), []);

      await app.answer(beds!.id, "done", { text });
      await app.answer(hose!.id, "handBack", { text: "It leaks." });
      await app.answer(dig!.id, "done");
      assert.deepEqual(sent(), []);
      await afterHold();
      assert.deepEqual(sent(), [
        `> Look at [the beds](https://a.b/c)\n\nDone: ${text}`,
        "> Try the hose\n\nPlease take care of this: It leaks.",
      ]);
      assert.deepEqual((await app.queue()).entries, []);
    }),
  );

  it(
    "takes along what was drawn on a design, after a restart too",
    withApp(async (app) => {
      app.add("cards");
      const question = { question: "Which icon?", options: ["Eye", "Line"] };
      app.card("cards", { summary: "s", questions: [question], looseEnds: ["Dig"] }, app.now);
      const [icon, dig] = (await app.queue()).entries;
      const pictures = [{ path: "drawn.png", sourceProjectId: "proj_garden" }];
      const refused = await app.answer(dig!.id, "done", { pictures });
      assert.equal(refused.reason, "Pictures only go with an answer to a card.");
      const answer = { values: ["Eye"], text: "Rounder", pictures };
      assert.equal((await app.answer(icon!.id, "answer", answer)).ok, true);
      await app.restart();
      app.resume();
      await new Promise((resolve) => setTimeout(resolve, HOLD * 1000 + 60));
      assert.deepEqual(app.calls, [
        {
          do: "send",
          threadId: "cards",
          text: "Answer to “Which icon?”: Eye: Rounder",
          pictures: [{ type: "localImage", ...pictures[0] }],
        },
      ]);
    }),
  );

  it(
    "brings an item back when its time is over",
    withApp(async (app) => {
      app.add("cards");
      app.card("cards", { summary: "s", looseEnds: ["Try the new hose"] }, app.now);
      const [hose] = (await app.queue()).entries;
      const until = Date.now() + 400;
      assert.equal((await app.answer(hose!.id, "later", { until, holdSeconds: 0 })).ok, true);
      assert.deepEqual((await app.queue()).entries, []);
      const list = () => app.harness.behavior.callRpc("listDecisions", { projectId: null });
      assert.deepEqual(((await list()) as { cards: unknown[] }).cards, []);
      await new Promise((resolve) => setTimeout(resolve, until - Date.now() + 20));
      const queue = await app.queue();
      assert.deepEqual([queue.entries.length, queue.later.length], [1, 0]);
      assert.equal((await app.answer(hose!.id, "later", { until, holdSeconds: 0 })).ok, false);
    }),
  );

  it(
    "retries, leaves or asks a failed thread",
    withApp(async (app) => {
      app.add("broke", { status: "error" });
      const [entry] = (await app.queue()).entries;
      const now = { holdSeconds: 0 };
      assert.equal((await app.answer(entry!.id, "ask", { ...now, text: "What broke?" })).ok, true);
      assert.equal((await app.answer(entry!.id, "retry", now)).ok, true);
      assert.deepEqual(
        app.calls.map((call) => call.do),
        ["send", "retry"],
      );
      assert.equal((await app.answer(entry!.id, "done", now)).ok, true);
      assert.deepEqual((await app.queue()).entries, []);
    }),
  );
});

describe("the stuck rule in the queue", () => {
  const PROMISE = "I'll go on once the build is through.";
  const automation = (targetThreadId: string, nextRunAt: number) => ({
    automations: [
      {
        automation: {
          enabled: true,
          nextRunAt,
          lastRunAt: null,
          createdByThreadId: null,
          execution: { targetThreadId },
        },
      },
      { problem: "unreadable" },
    ],
  });

  it(
    "leaves out threads that work, ask, sleep, are young or are finished",
    withApp(async (app) => {
      for (const id of ["stands", "asks", "cards", "queued", "sleeps", "young", "works"]) {
        app.add(id);
        app.outputs.set(id, PROMISE);
      }
      app.add("finished");
      app.ask("asks", question("int_1", app.now));
      app.card("cards", { summary: "s", looseEnds: ["Return the spade"] }, app.now);
      app.add("queued", { queuedWork: "waiting" });
      app.add("young", { latestAttentionAt: app.now - 29 * MINUTE });
      app.add("works", {
        activity: {
          activeWorkflowCount: 0,
          activeBackgroundAgentCount: 0,
          activeBackgroundCommandCount: 1,
          activePlanModeCount: 0,
          activeGoalCount: 0,
        },
      });
      await app.harness.behavior.callRpc("snooze", {
        threadId: "sleeps",
        snoozedUntil: app.now + HOUR,
      });
      const { entries } = await app.queue();
      assert.deepEqual(
        entries.filter(({ kind }) => kind === "stuck").map(({ threadId }) => threadId),
        ["stands"],
      );
    }),
  );

  it(
    "stays quiet for a thread an automation will wake",
    withApp(
      async (app) => {
        app.add("woken");
        app.add("stands");
        app.outputs.set("woken", PROMISE);
        app.outputs.set("stands", PROMISE);
        assert.deepEqual(await app.kinds(), [["stuck", "stands"]]);
      },
      {
        automations: () => ({
          automations: [automation("woken", Date.now() + HOUR).automations[0]],
        }),
      },
    ),
  );

  it(
    "says nothing at all when automations can't be read",
    withApp(
      async (app) => {
        app.add("stands");
        app.outputs.set("stands", PROMISE);
        assert.deepEqual(await app.kinds(), []);
      },
      {
        automations: () => {
          throw new Error("busy");
        },
      },
    ),
  );

  it(
    "goes on, or leaves it until something happens there again",
    withApp(async (app) => {
      app.add("stands");
      app.outputs.set("stands", PROMISE);
      const [entry] = (await app.queue()).entries;
      assert.equal((await app.answer(entry!.id, "continue", { holdSeconds: 0 })).ok, true);
      assert.equal(app.calls[0]!.do, "send");
      assert.equal((await app.answer(entry!.id, "done", { holdSeconds: 0 })).ok, true);
      assert.deepEqual(await app.kinds(), []);
    }),
  );

  it(
    "tells the devices when a thread becomes stuck, and only then",
    withApp(async (app) => {
      app.add("stands");
      app.outputs.set("stands", PROMISE);
      const told = () => app.harness.inspection.experimental_rpcInvalidations.length;
      const before = told();
      await app.harness.behavior.runSchedule("queue-stuck");
      assert.equal(told(), before + 1);
      await app.harness.behavior.runSchedule("queue-stuck");
      assert.equal(told(), before + 1);
    }),
  );
});

describe("devices in the queue", () => {
  const mac = "On your Mac, dig the bed";
  const turn = "Turn the hose on";

  it(
    "go with each loose end in the one list, so that each device can count its own",
    withApp(async (app) => {
      app.add("a");
      app.add("b");
      const input = {
        summary: "s",
        questions: [{ question: mac }],
        looseEnds: [mac, turn, "Rest"],
      };
      app.card(
        "a",
        { ...input, looseEndDevices: [{ item: turn, devices: ["watch", "iphone"] }] },
        1,
      );
      app.ask("b", question("int_1", app.now));
      const { entries } = await app.queue();
      assert.deepEqual(
        entries.map(({ kind, text, devices }) => [kind, text].concat(devices).join(" · ")).sort(),
        [
          `loose · ${mac} · mac`,
          "loose · Rest",
          `loose · ${turn} · iphone · watch`,
          `question · ${mac}`,
          "question · Which bed do we dig first?",
        ],
      );
      const counts = (["mac", "iphone", "ipad"] as const).map(
        (device) => entries.filter((entry) => isForDevice(entry, device)).length,
      );
      assert.deepEqual(counts, [4, 4, 3]);
      const { stdout } = await app.harness.behavior.runCli(["queue"]);
      assert.match(stdout, / · only on iPhone or Watch\n {2}Turn the hose on\n/);
    }),
  );

  it(
    "come to a card that is open already, and change neither its entries nor what is put off",
    withApp(async (app) => {
      app.add("a");
      const post = (input: Record<string, unknown>) =>
        app.harness.behavior.callAgentTool(
          "post_decision_card",
          { summary: "s", looseEnds: [mac, turn], ...input },
          { threadId: "a", projectId: "proj_garden" },
        );
      const items = [mac, turn].map((text, index) => ({
        id: `l${index}`,
        kind: "loose",
        text,
        state: "open",
      }));
      app.metadata.set("a", {
        [DECISION_CARD_KEY]: { version: 1, postedAt: 1, summary: "s", items },
      });
      const seen = async () => {
        const { entries, later } = await app.queue();
        return new Map(
          [...entries, ...later].map(({ text, id, devices }) => [text, { id, devices }]),
        );
      };
      const before = await seen();
      assert.deepEqual(before.get(mac)!.devices, ["mac"]);
      const until = app.now + HOUR;
      for (const { id } of before.values()) {
        assert.equal((await app.answer(id, "later", { until, holdSeconds: 0 })).ok, true);
      }
      await post({ looseEndDevices: [{ item: turn, devices: ["iphone"] }] });
      const after = await seen();
      assert.deepEqual(after.get(turn), { id: before.get(turn)!.id, devices: ["iphone"] });
      assert.deepEqual(after.get(mac), before.get(mac));
      const { entries, later } = await app.queue();
      assert.deepEqual([entries.length, later.length], [0, 2]);
      assert.deepEqual(
        later.map((entry) => entry.until),
        [until, until],
      );
    }),
  );
});

describe("links in the queue", () => {
  const url = "https://appstoreconnect.apple.com/access/users";
  const marked = `Delete the expired invitation in [Users and Access](${url})`;
  const words = "Delete the expired invitation in Users and Access";
  const links = [{ at: 33, length: 16, url }];
  const post = (app: App, input: Record<string, unknown>) =>
    app.harness.behavior.callAgentTool(
      "post_decision_card",
      { summary: "s", ...input },
      { threadId: "a", projectId: "proj_garden" },
    );

  it(
    "stand beside the plain words, under entries and later, and nothing else changes",
    withApp(async (app) => {
      app.add("a");
      app.add("b");
      app.ask("b", question("int_1", app.now));
      await post(app, {
        summary: `Apple refused it, see [the mail](${url}).`,
        questions: [{ question: `Ship [1.4](${url})?`, options: ["Ship", "Wait"] }],
        nextSteps: ["Merge it"],
        looseEnds: [marked],
        looseEndDevices: [{ item: words, devices: ["mac"] }],
        notifyWhenDone: [marked],
      });
      const detail = "Apple refused it, see the mail.";
      const detailLinks = [{ at: 22, length: 8, url }];
      const listed = (await app.queue()).entries.map((entry) => [
        entry.text,
        entry.links,
        entry.short,
        entry.detail,
        entry.detailLinks,
      ]);
      assert.deepEqual(listed, [
        ["Which bed do we dig first?", [], "First bed", null, []],
        ["Ship 1.4?", [{ at: 5, length: 3, url }], "Ship 1.4?", detail, detailLinks],
        ["Merge it", [], "Merge it", detail, detailLinks],
        [words, links, null, detail, detailLinks],
      ]);
      const { stdout } = await app.harness.behavior.runCli(["queue"]);
      assert.ok(stdout.includes(`  ${words}\n  → Users and Access: ${url}\n`), stdout);

      const loose = (await app.queue()).entries.at(-1)!;
      const until = app.now + HOUR;
      await app.answer(loose.id, "later", { until, holdSeconds: 0 });
      assert.deepEqual((await app.queue()).later, [{ ...loose, until }]);
      const json = (await app.harness.behavior.runCli(["queue", "--json"])).stdout;
      assert.deepEqual(JSON.parse(json).later[0].links, links);
      assert.equal(JSON.parse(json).later[0].quote, `> ${marked}`);
      assert.doesNotMatch(json.replaceAll(/"quote": .*/g, ""), /\]\(/);

      // Another link, or none, is the same item, still put off.
      for (const item of [
        words,
        `Delete the expired invitation in [Users and Access](https://a.b/)`,
      ]) {
        await post(app, { looseEnds: [item] });
        assert.deepEqual(
          (await app.queue()).later.map((entry) => [entry.id, entry.until]),
          [[loose.id, until]],
        );
      }
      await post(app, { looseEnds: [marked], notifyWhenDone: [words] });
      await app.answer(loose.id, "now", { holdSeconds: 0 });
      await app.answer(loose.id, "done", { holdSeconds: 0 });
      assert.deepEqual(app.calls, [{ do: "send", threadId: "a", text: `Done: ${words}` }]);
    }),
  );

  it(
    "are found on a card from before, whose items keep their ids",
    withApp(async (app) => {
      app.add("a");
      const ids = async () => (await app.queue()).entries.map((entry) => entry.id);
      const items = [marked, "Sign in at https://a.b/c."].map((text, index) => ({
        id: `l${index}`,
        kind: "loose",
        text,
        state: "open",
      }));
      const stored = { version: 1, postedAt: 1, summary: "See https://a.b/.", items };
      app.metadata.set("a", { [DECISION_CARD_KEY]: stored });
      const before = items
        .map(({ text }) => createHash("sha256").update(`loose\n${text}`).digest("hex"))
        .map((hash) => `card:a:${hash.slice(0, 16)}`);
      assert.deepEqual((await ids()).sort(), [...before].sort());
      // Reading it stores nothing.
      assert.deepEqual(app.metadata.get("a"), { [DECISION_CARD_KEY]: stored });
      const [first, second] = before.map(
        (id) => async () => (await app.queue()).entries.find((entry) => entry.id === id)!,
      );
      assert.deepEqual([(await first!()).text, (await first!()).links], [words, links]);
      const { text, links: found, detailLinks } = await second!();
      assert.deepEqual(
        [text, found],
        [items[1]!.text, [{ at: 11, length: 13, url: "https://a.b/c" }]],
      );
      assert.deepEqual(detailLinks, [{ at: 4, length: 12, url: "https://a.b/" }]);
      // Neither does what the user does with one item change the others, nor a new card.
      await app.answer(before[1]!, "done", { holdSeconds: 0 });
      assert.deepEqual(await ids(), [before[0]]);
      for (const item of [marked, words]) {
        await post(app, { looseEnds: [item] });
        assert.deepEqual(await ids(), [before[0]]);
      }
    }),
  );
});

describe("bb decisions queue", () => {
  it(
    "lists, answers and takes back from the command line",
    withApp(async (app) => {
      const cli = (...argv: string[]) => app.harness.behavior.runCli(argv);
      assert.equal((await cli("queue")).stdout, "Nothing waits for you.\n");
      const entry = await asked(app);
      const listed = await cli("queue");
      assert.match(listed.stdout, /^question · Title of asks · Garden · 1h\n/);
      assert.match(listed.stdout, /- roses: Roses \(suggested\)/);
      assert.ok(listed.stdout.includes(entry.id));
      assert.equal(JSON.parse((await cli("queue", "--json")).stdout).entries[0].id, entry.id);
      const answered = await cli("answer", entry.id, "--value", "herbs");
      assert.equal(answered.exitCode, 0, answered.stderr);
      const answerId = answered.stdout.trim().split(" ").at(-1)!;
      assert.match((await cli("queue")).stdout, /held · “Herbs” goes out in [1-5]s/);
      assert.equal((await cli("undo", answerId)).stdout, "Taken back.\n");
      const again = await cli("undo", answerId);
      assert.equal(again.exitCode, 1);
      assert.ok(again.stderr.includes(ALREADY_OUT));
      assert.equal((await cli("answer", entry.id, "--answers", "{")).exitCode, 2);
      assert.deepEqual(app.calls, []);
    }),
  );
});
