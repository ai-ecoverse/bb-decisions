import assert from "node:assert/strict";
import { afterEach, describe, it, mock } from "node:test";
import { createFakePluginHost, makeThreadResponse } from "@get-bb/plugin-sdk/testing";
import plugin from "../server.ts";
import { DECISION_CARD_KEY, type StoredCard } from "../lib/decisions.ts";
import type { Queue } from "../lib/decisions-contract.ts";
import { BEGIN_MARK, END_MARK, LEARNED_HEADING, MAX_INSTRUCTIONS } from "../lib/learned-rules.ts";

process.env.TZ = "UTC";
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
/** A Monday, eight o'clock. */
const DUE = Date.parse("2026-10-05T08:00:00Z");
const QUESTION = "Use these learned rules for all agents?";
const RULES = `${LEARNED_HEADING}\n\n- Recommend the smaller change.`;
const MINE = "  Be brief.\r\nÄ 🎈\n\n\n";

afterEach(() => mock.timers.reset());

interface PastEvent {
  seq: number;
  createdAt: number;
  type: string;
  data: unknown;
}

interface Options {
  settings?: Record<string, string | number | boolean>;
  instructions?: string;
  now?: number;
  /** What bb has from before the recording. */
  events?: Record<string, PastEvent[]>;
  /** More threads, by id. */
  more?: Record<string, Parameters<typeof makeThreadResponse>[0]>;
  metadata?: Record<string, Record<string, unknown>>;
}

async function load({
  settings = {},
  instructions = "",
  now,
  events: past = {},
  more = {},
  metadata = {},
}: Options) {
  mock.timers.enable({ apis: ["Date"], now: now ?? DUE - 3 * DAY });
  const thread = (id: string, projectId: string, extra = {}) =>
    makeThreadResponse({ id, projectId, title: `Thread ${id}`, parentThreadId: null, ...extra });
  const threads = new Map(
    [
      thread("ask", "alpha"),
      thread("other", "beta"),
      thread("old", "beta", { archivedAt: 5 }),
      ...Object.entries(more).map(([id, extra]) => thread(id, "beta", extra)),
    ].map((item) => [item.id, item]),
  );
  const stored = new Map(Object.entries(metadata));
  const events = { ...past };
  const bbHas = {
    instructions,
    files: new Map<string, string>(),
    automations: new Map<string, Record<string, unknown>>(),
    sent: [] as Array<{ threadId: string; text: string }>,
    spawned: [] as Array<Record<string, unknown>>,
    writes: 0,
    failing: new Set<string>(),
    /** The threads and types whose events were asked for, once for each time. */
    asked: [] as string[],
  };
  const failIf = (what: string) => {
    if (bbHas.failing.has(what)) throw new Error(`${what} failed`);
  };
  const automations: Record<string, (input: never) => unknown> = {
    automations_create: (input: Record<string, unknown>) => {
      const id = `auto_${bbHas.automations.size + 1}`;
      bbHas.automations.set(id, input);
      return { id };
    },
    automations_list: ({ projectId }: { projectId: string }) =>
      [...bbHas.automations]
        .filter(([, input]) => input.projectId === projectId)
        .map(([id]) => ({ id })),
    automations_delete: ({ automationId }: { automationId: string }) => {
      bbHas.automations.delete(automationId);
      return { ok: true };
    },
    automations_overview: () => ({ automations: [] }),
  };
  const host = createFakePluginHost({
    pluginId: "decisions",
    settings: { agentDecisionCards: true, ...settings },
    agentSkillIds: ["configure-gtd-naming"],
    sdk: {
      subscribe: () => () => {},
      files: {
        read: async ({ path }) => {
          const content = bbHas.files.get(path);
          if (content === undefined) throw new Error("ENOENT");
          return { content, contentEncoding: "utf8" } as never;
        },
      },
      plugins: {
        callRpc: async ({ method, input }: { method: string; input?: unknown }) => {
          failIf("automations");
          return automations[method]!(input as never) as never;
        },
        list: async () => ({ plugins: [] }) as never,
        getSettings: async ({ pluginId }) => {
          assert.equal(pluginId, "custom-instructions");
          return { ok: true, schema: {}, values: { instructions: bbHas.instructions } } as never;
        },
        updateSettings: async ({ pluginId, values }) => {
          assert.equal(pluginId, "custom-instructions");
          failIf("instructions");
          const next = values.instructions as string;
          assert.ok(next.length <= MAX_INSTRUCTIONS, "bb takes no more");
          bbHas.instructions = next;
          bbHas.writes++;
          return {} as never;
        },
      },
      projects: {
        list: async () =>
          [
            { id: "personal", name: "Personal", kind: "personal", gitRemoteUrl: null },
            { id: "alpha", name: "Alpha", kind: "standard", gitRemoteUrl: null },
            { id: "beta", name: "Beta", kind: "standard", gitRemoteUrl: null },
          ] as never,
      },
      threads: {
        interactions: { list: async () => [] },
        events: {
          list: async ({ threadId, types, order, beforeSeq, afterSeq, limit }) => {
            bbHas.asked.push(`${threadId}: ${types!.join()}`);
            failIf(`events of ${threadId}`);
            return (events[threadId] ?? [])
              .filter(({ type }) => types!.includes(type as never))
              .filter(({ seq }) => seq < Number(beforeSeq ?? Infinity))
              .filter(({ seq }) => seq > Number(afterSeq ?? -1))
              .sort((a, b) => (order === "desc" ? b.seq - a.seq : a.seq - b.seq))
              .slice(0, Number(limit)) as never;
          },
        },
        get: async ({ threadId }) => {
          const found = threads.get(threadId);
          if (found === undefined) throw new Error("gone");
          return found;
        },
        list: async (args) =>
          [...threads.values()]
            .filter((item) => (item.archivedAt !== null) === (args.archived ?? false))
            .filter((item) => !args.threadIds || args.threadIds.includes(item.id))
            .slice(Number(args.offset ?? 0)),
        count: async () => ({ total: 0 }),
        promptHistory: async () => [],
        output: async () => ({ output: "Done." }),
        markRead: async () => ({}) as never,
        send: async ({ threadId, input }: { threadId: string; input: unknown }) => {
          failIf("send");
          bbHas.sent.push({ threadId, text: (input as Array<{ text: string }>)[0]!.text });
          return {} as never;
        },
        spawn: async (args) => {
          failIf("spawn");
          bbHas.spawned.push(args as never);
          const made = thread(`review_${bbHas.spawned.length}`, "personal");
          threads.set(made.id, made);
          return made as never;
        },
        experimental_listPluginMetadata: async ({ threadIds }) => {
          failIf("metadata");
          return {
            threads: threadIds.flatMap((threadId) => {
              const found = stored.get(threadId);
              return found === undefined ? [] : [{ threadId, metadata: found as never }];
            }),
          };
        },
        updatePluginMetadata: async ({ threadId, set, remove }) => {
          const next = { ...stored.get(threadId), ...set };
          for (const key of remove ?? []) delete next[key];
          // bb keeps no row without a key.
          if (Object.keys(next).length === 0) stored.delete(threadId);
          else stored.set(threadId, next);
          return { metadata: next } as never;
        },
      },
    },
  });
  const { bb } = host;
  let { harness } = host;
  await plugin(bb);
  const run = (args: string, ctx: { threadId?: string; cwd?: string } = {}) =>
    harness.behavior.runCli(args.split(" "), ctx);
  const app = {
    get harness() {
      return harness;
    },
    threads,
    stored,
    events,
    bbHas,
    run,
    kv: bb.storage.kv,
    /** The plugin starts again, as after an update, with what it stored. */
    async restart() {
      ({ harness } = await harness.lifecycle.reload(plugin));
    },
    /** The items on the card, without the suggestion in the id of the question about rules. */
    ids: () => app.card()!.items.map(({ id }) => id.replace(/:.*/, "")),
    card: (threadId = "ask") => stored.get(threadId)?.[DECISION_CARD_KEY] as StoredCard | undefined,
    post: (input: Record<string, unknown>, threadId = "ask") =>
      harness.behavior.callAgentTool("post_decision_card", { summary: "s", ...input }, {
        threadId,
      } as never),
    /** `learned` stands for the question about learned rules. */
    act: (itemId: string, action: string, answer?: string, threadId = "ask") =>
      harness.behavior.callRpc("actOnCard", {
        threadId,
        itemId:
          itemId === "learned"
            ? (app.card(threadId)?.items.find(({ learned }) => learned)?.id ?? itemId)
            : itemId,
        action,
        ...(answer === undefined ? {} : { answer }),
      }) as Promise<{ ok: boolean }>,
    history: async (args = "") =>
      JSON.parse((await run(`history --json${args}`)).stdout) as {
        isComplete: boolean;
        numbers: Record<"range" | "before", Record<string, number | null>>;
        items: Array<Record<string, unknown>>;
      },
    async suggest(text: string, threadId = "ask", why = "Made-up reasons.") {
      bbHas.files.set("/work/rules.md", text);
      return harness.behavior.runCli(["learned", "suggest", "--file", "rules.md", "--why", why], {
        threadId,
        cwd: "/work",
      });
    },
    /** Asks this many questions and has them all answered with the recommendation. */
    async answerQuestions(count: number) {
      for (let index = 0; index < count; index++) {
        const question = `Made-up matter ${"abcdefghijklmnopqrst"[index]} ${mock.timers ? Date.now() : 0}?`;
        await app.post({
          questions: [{ question, options: ["Yes", "No"], recommended: "Yes" }],
          notRepeats: [question],
        });
        await app.act("q0", "answer", "Yes");
      }
    },
    check: async (args = "") => (await run(`review-check${args}`)).stdout.trim(),
    settle: async () => {
      // The setting is followed in the background.
      for (let turn = 0; turn < 50; turn++) await new Promise((resolve) => setImmediate(resolve));
    },
  };
  return app;
}
type App = Awaited<ReturnType<typeof load>>;
const withApp = (name: string, options: Options, use: (app: App) => Promise<void>) =>
  it(name, async () => {
    const app = await load(options);
    try {
      await use(app);
    } finally {
      await app.harness.lifecycle.dispose();
    }
  });
const refused = (result: { exitCode: number; stderr: string }, reason: RegExp) => {
  assert.notEqual(result.exitCode, 0);
  assert.match(result.stderr, reason);
};

describe("the history of decisions", () => {
  withApp("has every item with its place, its answer and the numbers", {}, async (app) => {
    const { post, act, history, run } = app;
    await post({
      questions: [
        { question: "Which port?", options: ["3000", "8080"], recommended: "3000" },
        { question: "Which name?", options: ["Fig", "Plum"], recommended: "Fig" },
      ],
      nextSteps: ["Start the dev server"],
      looseEnds: ["Sign the made-up form"],
    });
    mock.timers.tick(90 * 60_000);
    await act("q0", "answer", "8080");
    await act("n0", "notNow");
    await act("l0", "done", "Twice");
    const { items, numbers, isComplete } = await history();
    assert.equal(isComplete, true);
    const asked = new Date(DUE - 3 * DAY).toISOString();
    assert.deepEqual(
      items.find(({ text }) => text === "Which port?"),
      {
        thread: { id: "ask", title: "Thread ask" },
        project: { id: "alpha", name: "Alpha" },
        kind: "question",
        text: "Which port?",
        options: ["3000", "8080"],
        recommended: "3000",
        shownAt: asked,
        outcome: "answered",
        choice: "other",
        answer: "8080",
        answeredAt: new Date(DUE - 3 * DAY + 90 * 60_000).toISOString(),
        minutesUntilAnswer: 90,
        isOpen: false,
        isAboutLearnedRules: false,
      },
    );
    const outcomes = new Map(items.map(({ text, outcome, isOpen }) => [text, [outcome, isOpen]]));
    assert.deepEqual(outcomes.get("Which name?"), ["none", true]);
    assert.deepEqual(outcomes.get("Start the dev server"), ["notNow", false]);
    assert.deepEqual(outcomes.get("Sign the made-up form"), ["done", false]);
    assert.equal(numbers.range.share, 0);
    assert.equal(numbers.range.withoutAnswer, 1);

    const text = (await run("history")).stdout;
    assert.match(
      text,
      /question · Alpha · Thread ask \(ask\)\n  Which port\?\n  Options: 3000 \(recommended\) \| 8080\n  → answered \(not the recommendation\) after 2 h: 8080/,
    );
    assert.match(text, /Which name\?\n.*\n  → no answer yet, neither a yes nor a no/);
    assert.match(
      text,
      /Overall: took the recommendation 0 of 1 times \(0%\), another option 1, own words 0\. 0 answered without a recommendation, 1 without an answer\./,
    );
    assert.equal((await history(" --kind next")).items.length, 1);
  });

  withApp(
    "has the numbers of a time and of before",
    {},
    async ({ answerQuestions, history, post, act, run }) => {
      await answerQuestions(3);
      mock.timers.tick(2 * DAY);
      await post({
        questions: [{ question: "Which one?", options: ["A", "B"], recommended: "A" }],
      });
      await act("q0", "answer", "Neither, please");
      const day = new Date(Date.now()).toISOString().slice(0, 10);
      const { items, numbers } = await history(` --since ${day}`);
      assert.equal(items.length, 1);
      assert.deepEqual([numbers.range.share, numbers.range.ownWords], [0, 1]);
      assert.deepEqual([numbers.before.share, numbers.before.answered], [1, 3]);
      assert.match(
        (await run(`history --since ${day}`)).stdout,
        /\nBefore: took the recommendation 3 of 3 times \(100%\)/,
      );
      assert.equal((await history(` --until ${day}`)).items.length, 4, "a day counts as a whole");
      refused(await run("history --since someday"), /takes a day or a time/);
      refused(await run(`history --since ${day} --until 2020-01-01`), /before --since/);
    },
  );

  withApp("stays when the thread is deleted, and closes what it asked", {}, async (app) => {
    const { post, act, history, threads, harness } = app;
    await post({ questions: [{ question: "Which port?" }, { question: "Which name?" }] });
    await act("q0", "answer", "3000");
    const [thread] = [threads.get("ask")!];
    threads.delete("ask");
    await harness.emitThreadEvent("thread.deleted", { thread } as never);
    const { items } = await history();
    assert.deepEqual(
      items.map(({ text, outcome, isOpen, thread: { title } }: any) => [
        text,
        outcome,
        isOpen,
        title,
      ]),
      [
        ["Which port?", "answered", false, "Thread ask"],
        ["Which name?", "none", false, "Thread ask"],
      ],
    );
  });

  withApp("closes what a thread asked that was settled unseen", {}, async (app) => {
    await app.post({ questions: [{ question: "Which port?" }] });
    app.threads.set("ask", { ...app.threads.get("ask")!, archivedAt: 1 });
    assert.equal((await app.history()).items[0]!.isOpen, false);
  });

  withApp("has no answer that never reached the agent", {}, async (app) => {
    await app.post({ questions: [{ question: "Which port?" }] });
    app.bbHas.failing.add("send");
    assert.equal((await app.act("q0", "answer", "3000")).ok, false);
    assert.equal((await app.history()).items[0]!.outcome, "none");
  });

  withApp("notes that a card was cleared or replaced", {}, async (app) => {
    await app.post({ questions: [{ question: "Which port?" }] });
    await app.harness.behavior.callRpc("clearCard", { threadId: "ask" });
    assert.match(
      (await app.run("history")).stdout,
      /no answer, neither a yes nor a no; it's off the card/,
    );
  });

  withApp("keeps no keys in options, and still knows which one it was", {}, async (app) => {
    const key = "Use sk-madeup0123456789abcdef";
    await app.post({
      questions: [{ question: "Which key?", options: [key, "None"], recommended: key }],
    });
    await app.act("q0", "answer", key);
    const [item] = (await app.history()).items;
    assert.deepEqual(item!.options, ["Use [removed]", "None"]);
    assert.deepEqual([item!.recommended, item!.choice], ["Use [removed]", "recommended"]);
  });

  withApp("forgets what is older than 400 days, without a new card", {}, async (app) => {
    await app.answerQuestions(1);
    mock.timers.tick(399 * DAY);
    assert.equal((await app.history()).items.length, 1);
    mock.timers.tick(2 * DAY);
    assert.equal((await app.history()).items.length, 0);
  });

  withApp("is deleted on demand, and doesn't come back from the threads", {}, async (app) => {
    await app.answerQuestions(2);
    assert.match((await app.run("history purge")).stdout, /would delete 2 items for good/);
    assert.equal((await app.history()).items.length, 2);
    assert.match(
      (await app.run("history purge --until 2020-01-01 --yes")).stdout,
      /Deleted 0 items/,
    );
    assert.match((await app.run("history purge --yes")).stdout, /Deleted 2 items/);
    assert.equal((await app.history()).items.length, 0);
  });

  const old = DUE - 20 * DAY;
  const card = (id: string, seq: number, at: number, question: string, result: string) =>
    ["item/started", "item/completed"].map((type, index) => ({
      seq: seq + index,
      createdAt: at + index,
      type,
      data: {
        item: {
          type: "toolCall",
          id,
          tool: "post_decision_card",
          arguments: {
            summary: "s",
            questions: [{ question, options: ["Yes", "No"], recommended: "Yes" }],
          },
          status: result.startsWith("Not") ? "failed" : "completed",
          ...(index === 0 ? {} : { result }),
        },
      },
    }));
  const FROM_BEFORE: Options = {
    metadata: {
      old: {
        finishedItems: [
          {
            kind: "question",
            text: "Keep it?",
            state: "answered",
            at: old + HOUR,
            answer: "No",
            told: true,
          },
        ],
      },
    },
    events: {
      old: [
        ...card("a", 1, old, "Keep it?", "Posted. The card is on …"),
        {
          seq: 3,
          createdAt: old + HOUR,
          type: "client/turn/requested",
          data: {
            initiator: "user",
            input: [{ type: "text", text: "Answer to “Keep it?”: No" }],
          },
        },
        ...card("b", 4, old + 2 * HOUR, "Is this one a repeat?", "Not posted; …"),
        ...card("c", 6, old + 3 * HOUR, "And this?", "Posted. The card is on …"),
      ],
    },
  };

  withApp(
    "reads back what was asked before it was kept, also in settled threads",
    FROM_BEFORE,
    async ({ history }) => {
      const { items } = await history();
      assert.deepEqual(
        items.map(({ text, outcome, choice, minutesUntilAnswer, isOpen }) => [
          text,
          outcome,
          choice,
          minutesUntilAnswer,
          isOpen,
        ]),
        [
          ["Keep it?", "answered", "other", 60, false],
          ["And this?", "none", null, null, false],
        ],
      );
    },
  );

  withApp(
    "deletes a part without losing what is read back, or all of it",
    FROM_BEFORE,
    async (app) => {
      const today = new Date(DUE - 3 * DAY).toISOString().slice(0, 10);
      assert.match(
        (await app.run(`history purge --since ${today} --yes`)).stdout,
        /Deleted 0 items/,
      );
      assert.equal((await app.history()).items.length, 2);
    },
  );

  withApp("reads nothing back once all of it is deleted", FROM_BEFORE, async (app) => {
    await app.run("history purge --yes");
    assert.equal((await app.history()).items.length, 0);
  });
});

describe("reading back the threads that have nothing stored about their cards", () => {
  const at = DUE - 20 * DAY;
  const call = (seq: number, time: number, questions: string[], result = "Posted. …") => {
    const item = {
      type: "toolCall",
      id: `call-${seq}`,
      tool: "post_decision_card",
      arguments: {
        summary: "s",
        questions: questions.map((question) => ({
          question,
          options: ["Yes", "No"],
          recommended: "Yes",
        })),
      },
    };
    return [
      { seq, createdAt: time, type: "item/started", data: { item } },
      {
        seq: seq + 1,
        createdAt: time + 1,
        type: "item/completed",
        data: { item: { ...item, status: "completed", result } },
      },
    ];
  };
  const say = (seq: number, time: number, text: string): PastEvent => ({
    seq,
    createdAt: time,
    type: "client/turn/requested",
    data: { initiator: "user", input: [{ type: "text", text }] },
  });
  /** Asked, answered and cleared, so that bb has nothing stored about it. */
  const cleared = (question: string, time = at) => [
    ...call(1, time, [question]),
    say(3, time + HOUR, `Answer to “${question}”: No`),
    ...call(4, time + 2 * HOUR, [], "Cleared this thread's decision card: …"),
  ];
  const settled = { createdAt: at, updatedAt: at + DAY, archivedAt: at + DAY };
  const open = { createdAt: at, updatedAt: at + DAY };
  const rows = ({ items }: { items: Array<Record<string, any>> }) =>
    items.map(({ text, outcome, answer, isOpen, minutesUntilAnswer }) => [
      text,
      outcome,
      answer,
      isOpen,
      minutesUntilAnswer,
    ]);

  withApp(
    "finds the cards in what the threads did",
    {
      more: { cleared: settled, unanswered: open, refused: open },
      events: {
        cleared: cleared("Keep the sample?"),
        unanswered: [
          say(1, at, "Please look at the sample."),
          ...call(2, at + 1, ["Is the sample good?"]),
        ],
        refused: call(1, at, ["Is this a repeat?"], "Not posted; …"),
      },
    },
    async (app) => {
      const history = await app.history();
      assert.equal(history.isComplete, true);
      assert.deepEqual(rows(history), [
        // Nothing waits for the user any more: its card is gone.
        ["Is the sample good?", "none", null, false, null],
        ["Keep the sample?", "answered", "No", false, 60],
      ]);
    },
  );

  withApp(
    "asks little about the others",
    {
      more: {
        busy: open,
        silent: { createdAt: at - 500 * DAY, updatedAt: at - 420 * DAY },
        recent: { createdAt: DUE, updatedAt: DUE },
      },
      events: {
        busy: Array.from({ length: 1_000 }, (_, seq) => ({
          seq,
          createdAt: at + seq,
          type: "item/started",
          data: { item: { type: "toolCall", id: `c${seq}`, tool: "Bash", arguments: {} } },
        })),
        silent: cleared("From long ago?", at - 450 * DAY),
        recent: cleared("Recorded already?"),
      },
    },
    async (app) => {
      assert.equal((await app.history()).items.length, 0);
      const { asked } = app.bbHas;
      assert.deepEqual(
        asked.filter((what) => what.includes("item/")),
        ["busy: item/started"],
        "one page of the calls of one thread",
      );
      assert.ok(!asked.some((what) => what.startsWith("silent")));
    },
  );

  withApp(
    "takes no message for an answer that isn't one, nor one that a fork copied",
    {
      more: { chat: open, fork: { createdAt: at + 5 * DAY, updatedAt: at + 6 * DAY } },
      events: {
        chat: [say(1, at, "Done: the sample is in the folder")],
        fork: [
          say(1, at, "Answer to “Keep the sample?”: No"),
          ...call(2, at + 5 * DAY, ["Keep the copy?"]),
          say(4, at + 5 * DAY + HOUR, "Answer to “Keep the copy?”: Yes"),
        ],
      },
    },
    async (app) => {
      assert.deepEqual(rows(await app.history()), [
        ["Keep the copy?", "answered", "Yes", false, 60],
      ]);
    },
  );

  const STATE = "decision-history:v1";
  /** What the version before this one stored. */
  const asBefore = async ({ kv }: App) => {
    const { recordedFrom, readBackAt } = (await kv.get(STATE)) as Record<string, number>;
    await kv.set(STATE, { recordedFrom, readBackAt });
  };
  const KNOWN: Options = {
    more: { known: settled, lost: settled },
    metadata: {
      known: {
        finishedItems: [
          {
            kind: "question",
            text: "Keep it?",
            state: "answered",
            at: at + 9,
            answer: "No",
            told: true,
          },
          { kind: "loose", text: "Sign it", state: "done", at: at + 2 * HOUR, told: false },
        ],
      },
    },
    events: { known: cleared("Keep it?") },
  };
  const sortedRows = ({ items }: { items: unknown[] }) =>
    items.map((item) => JSON.stringify(item)).sort();

  withApp(
    "adds once what an earlier version missed, and changes nothing else",
    KNOWN,
    async (app) => {
      await app.answerQuestions(2);
      const before = await app.history();
      assert.equal(before.items.length, 4);
      await asBefore(app);
      app.events.lost = cleared("Was it lost?");
      // Meanwhile the thread has a new name and forgot what was finished.
      app.stored.set("known", { finishedItems: [] });
      app.threads.set("known", { ...app.threads.get("known")!, title: "Another name" });
      await app.restart();
      const after = await app.history();
      assert.equal(after.isComplete, true);
      const added = after.items.filter(({ thread }) => (thread as { id: string }).id === "lost");
      assert.deepEqual(rows({ items: added }), [["Was it lost?", "answered", "No", false, 60]]);
      assert.deepEqual(
        sortedRows({ items: after.items.filter((item) => !added.includes(item)) }),
        sortedRows(before),
      );
      app.bbHas.asked.length = 0;
      await app.restart();
      assert.deepEqual(await app.history(), after);
      assert.deepEqual(app.bbHas.asked, [], "only once");
    },
  );

  withApp("is done once more by hand, also after a restart in the middle", KNOWN, async (app) => {
    const before = await app.history();
    assert.match((await app.run("history reread")).stdout, /^Done: .* and added 0 items\.\n$/);
    assert.deepEqual(await app.history(), before);
    app.events.lost = cleared("Was it lost?");
    app.bbHas.failing.add("metadata");
    assert.match((await app.run("history reread")).stdout, /^Still reading/);
    await app.restart();
    assert.equal((await app.history()).isComplete, false);
    app.bbHas.failing.clear();
    const after = await app.history();
    assert.deepEqual([after.isComplete, after.items.length], [true, before.items.length + 1]);
  });

  withApp("says which threads it couldn't read, and reads the others", KNOWN, async (app) => {
    app.events.lost = cleared("Was it lost?");
    app.bbHas.failing.add("events of known");
    assert.match(
      (await app.run("history reread")).stdout,
      /5 of 5 threads and added 3 items\. 1 could not be read/,
    );
    app.bbHas.failing.clear();
    assert.match((await app.run("history reread")).stdout, /added 0 items\.\n$/);
  });

  withApp("leaves out what the user deleted", KNOWN, async (app) => {
    app.events.lost = cleared("Was it lost?", at + 3 * DAY);
    assert.equal((await app.history()).items.length, 3);
    const day = new Date(at + DAY).toISOString().slice(0, 10);
    assert.match((await app.run(`history purge --until ${day} --yes`)).stdout, /Deleted 2 items/);
    assert.match((await app.run("history reread")).stdout, /added 0 items/);
    await app.run("history purge --yes");
    await app.restart();
    assert.match((await app.run("history reread")).stdout, /added 0 items/);
    assert.equal((await app.history()).items.length, 0);
  });

  withApp("knows when a settled thread stopped asking", KNOWN, async (app) => {
    await app.history();
    app.events.lost = call(1, at, ["Never answered?"]);
    const day = new Date(at + 3 * DAY).toISOString().slice(0, 10);
    assert.match((await app.run(`history purge --since ${day} --yes`)).stdout, /Deleted 0 items/);
    assert.match((await app.run("history reread")).stdout, /added 1 item\./, "not of that time");
  });

  for (const [when, read] of [
    ["something", true],
    ["all of it before it had anything", false],
  ] as const) {
    withApp(`leaves it to the user if an earlier version deleted ${when}`, KNOWN, async (app) => {
      if (read) await app.history();
      await app.run("history purge --yes");
      await asBefore(app);
      await app.restart();
      assert.deepEqual((await app.history()).items, []);
      assert.match((await app.run("history reread")).stdout, /added 2 items/);
    });
  }
});

describe("the learned rules", () => {
  withApp(
    "are written after a yes, exactly as shown, and brought back",
    { instructions: MINE },
    async (app) => {
      const { suggest, card, act, run, bbHas } = app;
      const said = await suggest(`\n${RULES}\n\n`);
      assert.equal(said.exitCode, 0, said.stderr);
      assert.match(said.stdout, /1 added, 0 changed, 0 dropped/);
      assert.doesNotMatch(said.stdout, /{{/);
      const [question] = card()!.items;
      assert.equal(question!.text, QUESTION);
      assert.deepEqual(question!.options, ["Use it", "Leave it as it is"]);
      assert.equal(question!.learned!.why, "Made-up reasons.");
      assert.equal(bbHas.instructions, MINE, "nothing is written by asking");
      refused(await run("learned apply", { threadId: "ask" }), /has not answered/);

      await act("learned", "answer", "Use it");
      assert.match(
        bbHas.sent.at(-1)!.text,
        /^Answer to “Use these learned rules for all agents\?”: Use it$/,
      );
      const applied = await run("learned apply", { threadId: "ask" });
      assert.equal(applied.exitCode, 0, applied.stderr);
      // The user's text has a Windows line break, so the rules have them too.
      const shown = question!.learned!.text;
      assert.equal(shown, RULES.replaceAll("\n", "\r\n"));
      assert.ok(bbHas.instructions.startsWith(MINE));
      assert.ok(bbHas.instructions.endsWith(`${BEGIN_MARK}\r\n${shown}\r\n${END_MARK}`));

      refused(await run("learned apply", { threadId: "ask" }), /used already/);
      assert.equal(bbHas.writes, 1);
      const written = bbHas.instructions;
      assert.match((await run("learned restore")).stdout, /no learned rules, as before/);
      assert.equal(bbHas.instructions, MINE, "to the last character");
      assert.match((await run("learned restore")).stdout, /former rules are back/);
      assert.equal(bbHas.instructions, written, "a second time takes the first one back");
    },
  );

  const FORMER = `Mine.\n\n${BEGIN_MARK}\n## My heading\n- An old rule about the made-up port.\n\n${END_MARK}\nBelow.\n`;
  withApp(
    "take the place of a part that is there already",
    { instructions: FORMER },
    async (app) => {
      const { run, suggest, act, bbHas } = app;
      assert.equal(
        (await run("learned show --text")).stdout,
        "## My heading\n- An old rule about the made-up port.\n",
      );
      await suggest("## My heading\n- A new rule.");
      await act("learned", "answer", "Use it");
      await run("learned apply", { threadId: "ask" });
      assert.equal(
        bbHas.instructions,
        `Mine.\n\n${BEGIN_MARK}\n## My heading\n- A new rule.\n${END_MARK}\nBelow.\n`,
      );
      // What the user wrote in the meantime stays.
      bbHas.instructions = bbHas.instructions.replace("Mine.", "Mine, and more.");
      await run("learned restore");
      assert.equal(bbHas.instructions, FORMER.replace("Mine.", "Mine, and more."));
    },
  );

  for (const [answer, reason] of [
    ["Leave it as it is", /wants to leave the rules/],
    ["use it", /only the answer “Use it” counts/],
    ["Use it.", /only the answer/],
    ["Use it: but without the first rule", /but without the first rule\n.*correction/],
    ["Yes", /only the answer/],
  ] as const) {
    withApp(`are not written after “${answer}”`, { instructions: MINE }, async (app) => {
      await app.suggest(RULES);
      await app.act("learned", "answer", answer);
      refused(await app.run("learned apply", { threadId: "ask" }), reason);
      refused(await app.run("learned apply"), reason);
      assert.equal(app.bbHas.writes, 0);
    });
  }

  withApp("take a yes from an app only as the option, and only once it's sent", {}, async (app) => {
    await app.suggest(RULES);
    const { entries } = (await app.harness.behavior.callRpc("listQueue", {})) as Queue;
    const [entry] = entries;
    assert.match(
      entry!.detail!,
      /Added:\n- Recommend the smaller change\.\n\nThe full new text:\n## Learned/,
    );
    const answer = (input: Record<string, unknown>) =>
      app.harness.behavior.callRpc("answerQueue", {
        entryId: entry!.id,
        action: "answer",
        ...input,
      }) as Promise<{
        ok: boolean;
        answerId: string;
      }>;
    const held = await answer({ values: ["Use it"], holdSeconds: 10 });
    refused(await app.run("learned apply"), /has not answered/);
    await app.harness.behavior.callRpc("undoAnswer", { answerId: held.answerId });
    // What is said by voice comes as text.
    assert.equal((await answer({ text: "Use it please", holdSeconds: 0 })).ok, true);
    refused(await app.run("learned apply"), /only the answer “Use it” counts/);
    await app.suggest(`${RULES}\n- Another.`);
    // Words in the chat are no answer to the card.
    app.bbHas.sent.push({ threadId: "ask", text: `Answer to “${QUESTION}”: Use it` });
    refused(await app.run("learned apply"), /has not answered/);
    const again = ((await app.harness.behavior.callRpc("listQueue", {})) as Queue).entries[0]!;
    assert.equal(
      (
        (await app.harness.behavior.callRpc("answerQueue", {
          entryId: again.id,
          action: "answer",
          values: ["Use it"],
          holdSeconds: 0,
        })) as { ok: boolean }
      ).ok,
      true,
    );
    assert.equal((await app.run("learned apply")).exitCode, 0);
  });

  withApp(
    "are not written if the instructions changed after the suggestion",
    { instructions: FORMER },
    async (app) => {
      const { suggest, act, run, bbHas } = app;
      const yes = async () => {
        await suggest("## My heading\n- A new rule.");
        await act("learned", "answer", "Use it");
      };
      const changes: Array<[string, RegExp]> = [
        [FORMER.replace("Mine.", "Mine!"), /what the user wrote around them changed/],
        [FORMER.replace("Below.\n", "Below."), /what the user wrote around them changed/],
        [FORMER.replace("An old", "An older"), /the learned rules changed/],
        [FORMER.replace(END_MARK, ""), /end mark is missing/],
        [`${FORMER}${BEGIN_MARK}\n${END_MARK}\n`, /there are 2 and 2/],
      ];
      for (const [changed, reason] of changes) {
        bbHas.instructions = FORMER;
        await yes();
        bbHas.instructions = changed;
        refused(await run("learned apply", { threadId: "ask" }), reason);
        assert.equal(bbHas.instructions, changed);
      }
      assert.equal(bbHas.writes, 0);
    },
  );

  withApp(
    "stay as they are when bb refuses to write them",
    { instructions: FORMER },
    async (app) => {
      const { suggest, act, run, bbHas } = app;
      await suggest("## My heading\n- A new rule.");
      await act("learned", "answer", "Use it");
      bbHas.failing.add("instructions");
      assert.notEqual((await run("learned apply")).exitCode, 0);
      refused(await run("learned restore"), /no former rules are kept/);
      bbHas.failing.clear();
      assert.equal((await run("learned apply")).exitCode, 0, "the yes still counts");
    },
  );

  withApp("are asked about in one place only", {}, async (app) => {
    const { suggest, act, ids, run, post } = app;
    await post({ nextSteps: ["Start the dev server"] });
    const said = await suggest(RULES);
    assert.equal(said.stderr, "");
    assert.deepEqual(ids(), ["learned", "n0"], "what else is open there stays");
    await suggest(`${RULES}\n- Another.`, "other");
    assert.deepEqual(ids(), ["n0"]);
    assert.equal((await act("learned", "answer", "Use it")).ok, false);
    refused(await run("learned apply", { threadId: "ask" }), /last suggestion is that of other/);
    await act("learned", "answer", "Use it", "other");
    await suggest(RULES, "other");
    refused(await run("learned apply", { threadId: "other" }), /has not answered/);
    assert.equal(app.bbHas.writes, 0, "a yes is for one text");
  });

  withApp("take no yes from a card that shows an earlier text", {}, async (app) => {
    const { suggest, card, run, harness } = app;
    const listed = async () =>
      ((await harness.behavior.callRpc("listQueue", {})) as Queue).entries[0]!.id;
    await suggest(RULES);
    const shown = card()!.items[0]!.id;
    const entryId = await listed();
    // Held on a phone, while the thread suggests something else in the same words.
    const held = (await harness.behavior.callRpc("answerQueue", {
      entryId,
      action: "answer",
      values: ["Use it"],
      holdSeconds: 0.05,
    })) as { ok: boolean };
    assert.equal(held.ok, true);
    await suggest(`${RULES}\n- Never shown there.`);
    assert.notEqual(await listed(), entryId);
    await new Promise((resolve) => setTimeout(resolve, 200));
    const late = await harness.behavior.callRpc("actOnCard", {
      threadId: "ask",
      itemId: shown,
      action: "answer",
      answer: "Use it",
    });
    assert.equal((late as { ok: boolean }).ok, false);
    refused(await run("learned apply", { threadId: "ask" }), /has not answered/);
  });

  withApp("stay on the card when the agent posts another one", {}, async (app) => {
    await app.suggest(RULES);
    await app.post({ nextSteps: ["Start the dev server"] });
    assert.deepEqual(app.ids(), ["learned", "n0"]);
    const cleared = await app.post({});
    assert.match(JSON.stringify(cleared), /Posted/);
    assert.deepEqual(app.ids(), ["learned"]);
  });

  withApp(
    "say why a text can't be suggested, and ask nothing",
    { instructions: FORMER, settings: { learnedRulesLimit: 200 } },
    async (app) => {
      const { suggest, run, card, bbHas } = app;
      refused(
        await suggest(`## My heading\n- ${"x".repeat(300)}`),
        /the limit is 200\. Shorten it by/,
      );
      refused(
        await suggest("## My heading\n- An old rule about the made-up port."),
        /there already/,
      );
      refused(
        await suggest("## My heading\n- One.", "ask", "x".repeat(601)),
        /601 characters, and 600 fit/,
      );
      refused(
        await run("learned suggest --file /nowhere.md", { threadId: "ask" }),
        /could not be read/,
      );
      refused(await run("learned suggest --file /work/rules.md"), /from the thread that is to ask/);
      bbHas.instructions = `${BEGIN_MARK}\n- One.`;
      refused(
        await suggest("## My heading\n- One."),
        /end mark is missing.*The user has to put this right/,
      );
      assert.match(
        (await run("learned show")).stdout,
        /Nothing can be written there now\. The end mark is missing/,
      );
      assert.equal(card(), undefined);
    },
  );

  withApp(
    "are shown with their room and the last answer",
    { instructions: "x".repeat(3_500) },
    async (app) => {
      assert.match(
        (await app.run("learned show")).stdout,
        /no learned rules yet\. They may have 5\d\d characters, all that the rest/,
      );
      await app.suggest(RULES);
      await app.act("learned", "answer", "Shorter, please");
      const shown = JSON.parse((await app.run("learned show --json")).stdout) as Record<
        string,
        any
      >;
      assert.equal(shown.suggestion.answer, "Shorter, please");
      assert.equal(shown.text, null);
      assert.match(
        (await app.run("learned show")).stdout,
        /The user said: “Shorter, please”\. It was not written; --json has its text/,
      );
    },
  );

  withApp("don't count as a decision about the work", {}, async (app) => {
    await app.suggest(RULES);
    await app.act("learned", "answer", "Use it");
    const { items, numbers } = await app.history();
    assert.deepEqual([items[0]!.isAboutLearnedRules, items[0]!.answer], [true, "Use it"]);
    assert.equal(numbers.range.questions, 0);
  });
});

describe("the weekly review", () => {
  withApp("does nothing as long as it's off", {}, async (app) => {
    await app.answerQuestions(12);
    mock.timers.setTime(DUE);
    assert.equal(
      await app.check(" --dry-run"),
      "Would do nothing: the weekly review is turned off.",
    );
    assert.equal(await app.check(), "Skipped: the weekly review is turned off.");
    assert.equal(app.bbHas.automations.size, 0);
    assert.equal(app.bbHas.spawned.length, 0);
  });

  withApp(
    "has its automation only while it's on",
    {},
    async ({ harness, bbHas, settle, check }) => {
      await harness.behavior.setSettings({ weeklyReview: true });
      await settle();
      assert.equal(bbHas.automations.size, 1);
      const [automation] = bbHas.automations.values();
      assert.equal(automation!.projectId, "personal");
      assert.deepEqual(automation!.trigger, {
        triggerType: "schedule",
        cron: "0 * * * *",
        timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      });
      assert.equal(
        (automation!.execution as { script: string }).script,
        "exec bb decisions review-check\n",
      );
      await harness.behavior.setSettings({ weeklyReviewDay: "Tuesday" });
      await settle();
      assert.equal(bbHas.automations.size, 1);
      await harness.behavior.setSettings({ weeklyReview: false });
      await settle();
      assert.equal(bbHas.automations.size, 0);
      assert.equal(await check(), "Skipped: the weekly review is turned off.");
    },
  );

  const on = async (app: App) => {
    await app.harness.behavior.setSettings({ weeklyReview: true });
    await app.settle();
  };

  withApp("starts a thread on Monday at eight, once, with its brief", {}, async (app) => {
    const { check, bbHas, answerQuestions } = app;
    await on(app);
    await answerQuestions(11);
    assert.equal(await check(), "Skipped: not due before next Monday 08:00.");
    mock.timers.setTime(DUE + 60_000);
    assert.equal(await check(" --dry-run"), "Would start a review: 11 newly answered questions.");
    const both = await Promise.all([check(), check()]);
    assert.deepEqual(both, [
      "Started review_1: 11 newly answered questions.",
      "Skipped: not due before next Monday 08:00.",
    ]);
    assert.equal(bbHas.spawned.length, 1);
    const { projectId, title, prompt } = bbHas.spawned[0]! as Record<string, string>;
    assert.deepEqual([projectId, title], ["personal", "Weekly review of decisions"]);
    assert.doesNotMatch(prompt!, /{{/);
    assert.match(prompt!, /--since 2026-09-25T08:00:00\.000Z --until 2026-10-05T08:01:00\.000Z/);
    assert.match(prompt!, /with 11 new answers/);
    assert.match(prompt!, /limit is 1500 characters/);
    // The next week counts from this one on.
    mock.timers.tick(60_000);
    await answerQuestions(9);
    mock.timers.setTime(DUE + 7 * DAY);
    assert.match(
      await check(),
      /^Skipped this week: 9 newly answered questions, and it takes 10\.$/,
    );
    await answerQuestions(1);
    assert.match(await check(), /^Skipped: not due/);
    mock.timers.setTime(DUE + 14 * DAY);
    assert.equal(await check(), "Started review_2: 10 newly answered questions.");
  });

  withApp(
    "counts answered questions only, not steps, loose ends or what is open",
    {},
    async (app) => {
      await on(app);
      await app.answerQuestions(9);
      await app.post({
        questions: [{ question: "Still open?" }],
        nextSteps: ["Start the dev server"],
        looseEnds: ["Sign the made-up form"],
      });
      await app.act("n0", "run");
      await app.act("l0", "done");
      mock.timers.setTime(DUE);
      assert.match(await app.check(), /9 newly answered questions, and it takes 10/);
    },
  );

  withApp("tries again when the thread couldn't be started", {}, async (app) => {
    await on(app);
    await app.answerQuestions(10);
    mock.timers.setTime(DUE);
    app.bbHas.failing.add("spawn");
    refused(await app.run("review-check"), /spawn failed/);
    app.bbHas.failing.clear();
    assert.match(await app.check(), /^Started review_1/);
  });

  withApp("leaves a week out while its last question is open", {}, async (app) => {
    await on(app);
    await app.answerQuestions(10);
    mock.timers.setTime(DUE);
    await app.check();
    await app.suggest(RULES, "review_1");
    mock.timers.tick(60_000);
    await app.answerQuestions(10);
    mock.timers.setTime(DUE + 7 * DAY);
    assert.equal(
      await app.check(),
      "Skipped this week: the last suggestion still waits for an answer.",
    );
    app.threads.set("review_1", { ...app.threads.get("review_1")!, archivedAt: 1 });
    mock.timers.setTime(DUE + 14 * DAY);
    assert.match(await app.check(), /^Started review_2/, "nobody can answer in a settled thread");
  });

  withApp("doesn't review the same week again after it was off and on", {}, async (app) => {
    await on(app);
    await app.answerQuestions(10);
    mock.timers.setTime(DUE);
    await app.check();
    await app.answerQuestions(10);
    await app.harness.behavior.setSettings({ weeklyReview: false });
    await app.settle();
    mock.timers.setTime(DUE + HOUR);
    await on(app);
    assert.match(await app.check(), /^Skipped: not due/);
    assert.equal(app.bbHas.spawned.length, 1);
  });

  withApp(
    "takes the user's own prompt, day and time",
    {
      settings: {
        weeklyReviewPrompt: "Look at {{ answers }} answers, {{whatever}} else.",
        weeklyReviewDay: "Friday",
        weeklyReviewTime: "17:00",
      },
    },
    async (app) => {
      await on(app);
      await app.answerQuestions(10);
      mock.timers.setTime(Date.parse("2026-10-02T16:59:00Z"));
      assert.equal(await app.check(), "Skipped: not due before next Friday 17:00.");
      mock.timers.setTime(Date.parse("2026-10-02T17:00:00Z"));
      await app.check();
      assert.equal(app.bbHas.spawned[0]!.prompt, "Look at 10 answers, {{whatever}} else.");
    },
  );
});
