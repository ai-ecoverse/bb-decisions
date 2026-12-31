import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  answerQueueInputSchema,
  queueEntrySchema,
  type QueueEntry,
} from "../lib/decisions-contract.ts";
import { cardFromInput, storedCardSchema } from "../lib/decisions.ts";
import {
  cardItems,
  changedFiles,
  compareEntries,
  interactionItem,
  planAnswer,
  planTitle,
  SHORT_MAX,
  shortText,
  threadItem,
  type EntryBase,
} from "../lib/queue.ts";
import {
  hasWorkLeft,
  standsStill,
  STUCK_AFTER_MS,
  unfinishedWords,
  type FamilyMember,
} from "../lib/stuck.ts";

/** An entry before the list adds the quote. */
const listed = queueEntrySchema.omit({ quote: true });
const base: EntryBase = {
  threadId: "thr_garden",
  projectId: "proj_garden",
  projectName: "Garden",
  title: "Plan the beds",
  coordinator: null,
};
const input = (value: Record<string, unknown>) =>
  answerQueueInputSchema.parse({ entryId: "x", ...value });
const approval = (subject: Record<string, unknown>, extra: Record<string, unknown> = {}) =>
  interactionItem(
    base,
    {
      id: "int_1",
      createdAt: 5,
      payload: {
        kind: "approval",
        subject,
        reason: null,
        availableDecisions: ["allow_once", "allow_for_session", "deny"],
        ...extra,
      },
    },
    null,
  );
const plugin = (pluginId: string, rendererId: string, title: string, data: unknown) => ({
  id: "int_1",
  createdAt: 5,
  origin: { kind: "plugin", pluginId, rendererId },
  payload: { kind: "plugin", title, data },
});

describe("queue order", () => {
  const entry = (kind: QueueEntry["kind"], waiting: number, since: number, id: string = kind) => ({
    ...threadItem(base, "stuck", since, "text", null).entry,
    kind,
    waiting,
    id,
  });

  it("puts what stands still first, then answers, then next steps, then loose ends", () => {
    const sorted = [
      entry("loose", 0, 1),
      entry("ready", 0, 1),
      entry("plan", 0, 4),
      entry("approval", 0, 3),
      entry("secret", 0, 2),
      entry("question", 0, 1),
      entry("failed", 0, 9),
      entry("stuck", 0, 8),
    ].sort(compareEntries);
    assert.deepEqual(
      sorted.map(({ kind }) => kind),
      ["stuck", "failed", "question", "secret", "approval", "plan", "ready", "loose"],
    );
  });

  it("then goes by how many wait, then by age, then stays put", () => {
    const sorted = [
      entry("question", 0, 1, "old"),
      entry("question", 2, 9, "blocks two"),
      entry("question", 0, 3, "b"),
      entry("question", 0, 3, "a"),
    ].sort(compareEntries);
    assert.deepEqual(
      sorted.map(({ id }) => id),
      ["blocks two", "old", "a", "b"],
    );
  });
});

describe("short text", () => {
  it("takes the first text that fits and never cuts one", () => {
    assert.equal(shortText(null, "", " Which bed? "), "Which bed?");
    assert.equal(shortText("x".repeat(SHORT_MAX)), "x".repeat(SHORT_MAX));
    assert.equal(shortText("x".repeat(SHORT_MAX + 1)), null);
    assert.equal(shortText("two\nlines"), null);
  });
});

describe("interactions in the queue", () => {
  it("offers what the agent accepts and grants what bb's own page grants", () => {
    const sessionGrant = { network: null, fileSystem: { read: [], write: ["/work"] } };
    const item = approval({ kind: "command", command: "make test", sessionGrant });
    assert.equal(item.entry.kind, "approval");
    assert.equal(item.entry.detail, "make test");
    assert.equal(item.entry.short, "make test");
    assert.deepEqual(
      item.entry.options.map(({ value }) => value),
      ["allow", "allowAlways", "deny"],
    );
    listed.parse(item.entry);
    const resolution = (action: string) => {
      const planned = planAnswer(item, input({ action }));
      return planned.ok && planned.delivery.do === "decide" ? planned.delivery.resolution : null;
    };
    assert.deepEqual(resolution("allow"), { decision: "allow_once", grantedPermissions: null });
    assert.deepEqual(resolution("allowAlways"), {
      decision: "allow_for_session",
      grantedPermissions: sessionGrant,
    });
    assert.deepEqual(resolution("deny"), { decision: "deny" });
  });

  it("asks in plain words, names the files and adds the agent's reason", () => {
    const interaction = (subject: unknown) => ({
      id: "int_1",
      createdAt: 5,
      payload: {
        kind: "approval",
        subject,
        reason: "Outside the folder",
        availableDecisions: ["allow_once", "deny"],
      },
    });
    const files = changedFiles({
      changes: [
        { path: "/a/beds.md", kind: "add" },
        { path: "/a/tools.md", kind: "update" },
      ],
    });
    const { entry } = interactionItem(
      base,
      interaction({ kind: "file_change", writeScope: null }),
      null,
      files,
    );
    assert.equal(entry.text, "Change these files?");
    assert.equal(entry.detail, "Create /a/beds.md\nChange /a/tools.md\n\nOutside the folder");
    assert.equal(changedFiles(undefined), null);
  });

  it("grants the requested permissions either way", () => {
    const item = approval({
      kind: "permission_grant",
      toolName: "shell",
      permissions: { network: { enabled: true }, fileSystem: { read: ["/a"], write: ["/b"] } },
    });
    assert.equal(item.entry.detail, "Network access\nRead /a\nWrite /b");
    const planned = planAnswer(item, input({ action: "allow" }));
    assert.deepEqual(planned.ok && planned.delivery, {
      do: "decide",
      interactionId: "int_1",
      resolution: {
        decision: "allow_once",
        grantedPermissions: {
          network: { enabled: true },
          fileSystem: { read: ["/a"], write: ["/b"] },
        },
      },
      say: null,
    });
  });

  it("refuses a decision the agent doesn't accept", () => {
    const item = approval(
      { kind: "command", command: "make test" },
      { availableDecisions: ["allow_once", "deny"] },
    );
    assert.equal(planAnswer(item, input({ action: "allowAlways" })).ok, false);
  });

  it("carries a plan whole, starts it with run and sends it back with text", () => {
    const plan = "Intro line\n\n## Water the **beds**\n\n1. Fill the can";
    const item = approval({ kind: "plan", plan });
    assert.equal(item.entry.kind, "plan");
    assert.equal(item.entry.text, "Water the beds");
    assert.equal(item.entry.detail, plan);
    const run = planAnswer(item, input({ action: "run" }));
    assert.equal(
      run.ok && run.delivery.do === "decide" && run.delivery.resolution.decision,
      "allow_once",
    );
    for (const action of ["deny", "answer"]) {
      const back = planAnswer(item, input({ action, text: "Start with the roses" }));
      assert.deepEqual(back.ok && back.delivery, {
        do: "decide",
        interactionId: "int_1",
        resolution: { decision: "deny" },
        say: "Start with the roses",
      });
    }
    assert.equal(planTitle("Only a line\nmore"), "Only a line");
  });

  it("names a secret without a way to send its value", () => {
    const item = interactionItem(
      base,
      plugin("secrets", "secret-request", "Secret needed", {
        purpose: "To read the weather",
        fields: [{ name: "WEATHER_KEY", description: "From the account page" }],
      }),
      null,
    );
    assert.equal(item.entry.kind, "secret");
    assert.equal(item.entry.text, "To read the weather");
    assert.equal(item.entry.short, "WEATHER_KEY");
    assert.equal(item.entry.detail, "WEATHER_KEY: From the account page");
    assert.equal(planAnswer(item, input({ action: "answer", text: "1234" })).ok, false);
    const declined = planAnswer(item, input({ action: "decline" }));
    assert.deepEqual(declined.ok && declined.delivery, { do: "cancel", interactionId: "int_1" });
  });

  it("reads Codex's questions and answers them by position", () => {
    const item = interactionItem(
      base,
      plugin("provider-codex", "async-question", "Question", {
        questions: [{ title: "Which bed first?", options: ["Roses (Recommended)", "Herbs"] }],
      }),
      null,
    );
    assert.equal(item.entry.kind, "question");
    assert.equal(item.entry.recommended, "option-1");
    assert.equal(item.entry.options[0]!.label, "Roses");
    const planned = planAnswer(item, input({ action: "answer", values: ["option-2"] }));
    assert.deepEqual(planned.ok && [planned.label, planned.delivery], [
      "Herbs",
      {
        do: "answers",
        interactionId: "int_1",
        via: "respond",
        answers: { "question-1": { selected: ["option-2"] } },
      },
    ]);
  });

  it("lists several questions together and wants an answer to each", () => {
    const questions = ["a", "b"].map((id) => ({
      id,
      prompt: `${id}?`,
      multiSelect: false,
      allowFreeText: true,
      options: [{ value: "yes", label: "Yes" }],
    }));
    const item = interactionItem(
      base,
      { id: "int_1", createdAt: 5, payload: { kind: "user_question", questions } },
      { via: "resolve", questions },
    );
    assert.equal(item.entry.questions?.length, 2);
    assert.equal(planAnswer(item, input({ action: "answer", values: ["yes"] })).ok, false);
    const one = { a: { selected: ["yes"] } };
    assert.equal(planAnswer(item, input({ action: "answer", answers: one })).ok, false);
    const both = { ...one, b: { selected: [], freeText: "later" } };
    const planned = planAnswer(item, input({ action: "answer", answers: both }));
    assert.equal(planned.ok && planned.label, "2 answers");
  });

  it("shows a request only the thread can answer, without options", () => {
    const item = interactionItem(
      base,
      plugin("provider-codex", "mcp-elicitation", "Fill in a form", { message: "Pick a date" }),
      null,
    );
    assert.equal(item.entry.kind, "approval");
    assert.deepEqual(item.entry.options, []);
    assert.equal(item.entry.detail, "Pick a date");
    assert.equal(planAnswer(item, input({ action: "allow" })).ok, false);
  });
});

describe("cards in the queue", () => {
  it("reads a card stored before images, recommendations and ids of finished items", () => {
    const card = storedCardSchema.parse({
      version: 1,
      summary: "Two beds are dug",
      items: [
        {
          id: "q0",
          kind: "question",
          text: "Which bed first?",
          options: ["A", "B"],
          state: "open",
        },
        { id: "n0", kind: "next", text: "Order seeds", state: "open" },
        { id: "l0", kind: "loose", text: "Return the spade", state: "open" },
        { id: "l1", kind: "loose", text: "Pay the bill", state: "done" },
      ],
      postedAt: 7,
    });
    const entries = cardItems(base, card).map(({ entry }) => listed.parse(entry));
    assert.deepEqual(
      entries.map(({ kind, text, since, recommended }) => [kind, text, since, recommended]),
      [
        ["question", "Which bed first?", 7, null],
        ["ready", "Order seeds", 7, null],
        ["loose", "Return the spade", 7, null],
      ],
    );
    assert.deepEqual(
      entries[0]!.options.map(({ value, image }) => [value, image]),
      [
        ["A", null],
        ["B", null],
      ],
    );
    assert.deepEqual(entries[0]!.contextImages, []);
  });

  it("passes on the pictures of what a question is about, apart from its options", () => {
    const screens = ["/x/list.jpg", "https://e.com/card.png"];
    const card = cardFromInput(
      {
        summary: "s",
        questions: [
          { question: "Right now?", options: ["Approve", "Not yet"], contextImages: screens },
        ],
        nextSteps: ["Ship it"],
      },
      1,
    );
    const entries = cardItems(base, card).map(({ entry }) => listed.parse(entry));
    assert.deepEqual(
      entries.map((entry) => entry.contextImages.map(({ image }) => image)),
      [screens, []],
    );
    // A card with images only is told as before there were films and models.
    assert.deepEqual(entries[0]!.contextImages, [
      { image: screens[0], size: null },
      { image: screens[1], size: null },
    ]);
    assert.deepEqual(
      entries[0]!.options.map(({ value, image }) => [value, image]),
      [
        ["Approve", null],
        ["Not yet", null],
      ],
    );
  });

  it("keeps an entry's id when the agent posts the same item again elsewhere on the card", () => {
    const ids = (looseEnds: string[]) =>
      new Map(
        cardItems(base, cardFromInput({ summary: "s", looseEnds }, 1)).map(({ entry }) => [
          entry.text,
          entry.id,
        ]),
      );
    const before = ids(["Return the spade"]);
    const after = ids(["Pay the bill", "Return the spade"]);
    assert.equal(after.get("Return the spade"), before.get("Return the spade"));
    assert.equal(ids(["Same", "Same"]).size, 1);
    const twice = cardItems(base, cardFromInput({ summary: "s", looseEnds: ["Same", "Same"] }, 1));
    assert.equal(new Set(twice.map(({ entry }) => entry.id)).size, twice.length);
  });

  it("takes words along with a loose end, and only there", () => {
    const [step, loose] = cardItems(
      base,
      cardFromInput({ summary: "s", nextSteps: ["Merge it"], looseEnds: ["Dig"] }, 1),
    );
    const said = (item: typeof step, action: string) => {
      const planned = planAnswer(item!, input({ action, text: "Deeper." }));
      return planned.ok && planned.delivery.do === "card" ? planned.delivery.answer : null;
    };
    assert.equal(said(loose, "done"), "Deeper.");
    assert.equal(said(loose, "handBack"), "Deeper.");
    assert.equal(said(step, "run"), undefined);
  });

  it("tells 'not now' from handing a loose end back", () => {
    const card = cardFromInput(
      { summary: "s", nextSteps: ["Order seeds"], looseEnds: ["Return the spade"] },
      1,
    );
    const [next, loose] = cardItems(base, card);
    const action = (item: typeof next, value: string) => {
      const planned = planAnswer(item!, input({ action: value }));
      return planned.ok && planned.delivery.do === "card" ? planned.delivery.action : null;
    };
    assert.equal(action(next, "handBack"), "notNow");
    assert.equal(action(loose, "handBack"), "handBack");
    assert.equal(action(next, "done"), null);
    assert.equal(action(loose, "run"), null);
  });
});

describe("stuck", () => {
  const now = 10 * STUCK_AFTER_MS;
  const member = (extra: Partial<FamilyMember> = {}): FamilyMember => ({
    id: "thr_garden",
    running: false,
    asks: false,
    timed: false,
    quietSince: now - STUCK_AFTER_MS,
    ...extra,
  });

  it("needs a whole family that is quiet for thirty minutes", () => {
    assert.equal(standsStill([member(), member()], now), true);
    assert.equal(standsStill([member({ quietSince: now - STUCK_AFTER_MS + 1 })], now), false);
    for (const busy of ["running", "asks", "timed"] as const) {
      assert.equal(standsStill([member(), member({ [busy]: true })], now), false);
    }
    assert.equal(standsStill([], now), false);
  });

  it("goes by what the agent said it would still do", () => {
    const open = [
      "The beds are dug. I'll plant the roses once the delivery is in.",
      "I'm still waiting for the build to finish.",
      "I've snoozed this thread until tomorrow.",
      "Now I'm going to check the soil:",
    ];
    for (const text of open) assert.notEqual(unfinishedWords(text), null, text);
    const closed = [
      null,
      "",
      "All beds are dug and planted. Nothing is left.",
      "I'll plant the roses once you say so.",
      "I'll merge it when the checks pass. Should I also delete the branch?",
      "From now on I'll water the beds after every dry day.",
    ];
    for (const text of closed) assert.equal(unfinishedWords(text), null, String(text));
  });

  it("counts a worker that waits for its reader as having work left", () => {
    assert.equal(hasWorkLeft("The draft is ready. Which colour do you want?"), true);
    assert.equal(hasWorkLeft("Everything is merged."), false);
    assert.equal(hasWorkLeft(null), false);
  });
});
