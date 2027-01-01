import assert from "node:assert/strict";
import { describe, it } from "bun:test";
import {
  afterAction,
  afterPost,
  choiceOf,
  isInRange,
  minutesUntilAnswer,
  numbersOf,
  withMissing,
  withPast,
  type HistoryItem,
  type ShownItem,
} from "../lib/decision-history.ts";
import {
  actionOfMessage,
  actionOfRequest,
  cardOfCall,
  pastItems,
  wasPosted,
} from "../lib/decision-past.ts";
import { applyCardAction, cardFromInput, type CardAction } from "../lib/decisions.ts";
import { withoutSecrets } from "../lib/redact.ts";

const MINUTE = 60_000;
const DAY = 86_400_000;
const PORT: ShownItem = {
  kind: "question",
  text: "Which port should the dev server use?",
  options: ["3000", "8080"],
  recommended: "3000",
};
const START: ShownItem = { kind: "next", text: "Start the dev server" };
const SIGN: ShownItem = { kind: "loose", text: "Sign the made-up form" };
const act = (
  rows: readonly HistoryItem[],
  item: ShownItem,
  action: CardAction,
  at: number,
): HistoryItem[] => afterAction(rows, item, action, { at, postedAt: 1 });

describe("the history of a thread's cards", () => {
  it("has an item once, however often its card is posted, until it's answered", () => {
    let rows = afterPost([], [PORT, START], 1);
    rows = afterPost(rows, [{ ...PORT, recommended: "8080" }, START, SIGN], 5 * MINUTE);
    assert.deepEqual(
      rows.map(({ text, shownAt, lastShownAt }) => [text, shownAt, lastShownAt]),
      [
        [PORT.text, 1, 5 * MINUTE],
        [START.text, 1, 5 * MINUTE],
        [SIGN.text, 5 * MINUTE, 5 * MINUTE],
      ],
    );
    assert.equal(rows[0]!.recommended, "8080", "what the user saw last");
    rows = act(rows, PORT, { kind: "answer", answer: "8080" }, 9 * MINUTE);
    assert.equal(minutesUntilAnswer(rows[0]!), 9);
    // Asked again on purpose: a decision of its own.
    rows = afterPost(rows, [PORT], 20 * MINUTE);
    assert.equal(rows.length, 4);
    assert.equal(rows[0]!.outcome, "answered");
    assert.equal(rows[3]!.outcome, null);
  });

  it("says that an item left the card without an answer", () => {
    const rows = afterPost(afterPost([], [PORT, START], 1), [START], 100);
    assert.deepEqual(
      rows.map(({ outcome, goneAt }) => [outcome, goneAt]),
      [
        [null, 100],
        [null, null],
      ],
    );
    assert.equal(minutesUntilAnswer(rows[0]!), null);
    const [back] = afterPost(rows, [PORT, START], 200);
    assert.deepEqual([back!.shownAt, back!.goneAt], [1, null], "back soon: the same item");
    assert.equal(afterPost(rows, [PORT, START], 2 * DAY).length, 3, "days later: a new one");
  });

  it("keeps each outcome, and takes one back that was checked off by mistake", () => {
    const posted = afterPost([], [PORT, START, SIGN], 1);
    const outcome = (item: ShownItem, action: CardAction) => {
      const row = act(posted, item, action, 2).find(({ text }) => text === item.text)!;
      return [row.outcome, row.answer];
    };
    assert.deepEqual(outcome(START, { kind: "run" }), ["run", null]);
    assert.deepEqual(outcome(START, { kind: "notNow" }), ["notNow", null]);
    assert.deepEqual(outcome(START, { kind: "answer", answer: "On which port?" }), [
      "answered",
      "On which port?",
    ]);
    assert.deepEqual(outcome(SIGN, { kind: "handBack", words: "You can" }), [
      "handedBack",
      "You can",
    ]);
    const done = act(posted, SIGN, { kind: "done" }, 2);
    assert.equal(done[2]!.outcome, "done");
    assert.equal(act(done, SIGN, { kind: "reopen" }, 3)[2]!.outcome, null);
    // Putting an item off is no answer.
    assert.deepEqual(act(posted, PORT, { kind: "later", until: 9 }, 2), posted);
  });

  it("takes an answer to a card from before the recording", () => {
    const [row] = afterAction([], PORT, { kind: "run" }, { at: 7 * MINUTE, postedAt: MINUTE });
    assert.equal(minutesUntilAnswer(row!), 6);
    assert.deepEqual(row!.options, PORT.options);
  });

  it("keeps no secrets and no endless texts", () => {
    const rows = act(
      afterPost([], [PORT], 1),
      PORT,
      { kind: "answer", answer: `Use ghp_madeup0123456789abcdef ${"x ".repeat(600)}` },
      2,
    );
    assert.match(rows[0]!.answer!, /^Use \[removed\] x x/);
    assert.ok(rows[0]!.answer!.length <= 500);
  });
});

describe("what the answers say", () => {
  const answered = (answer: string, extra: Partial<HistoryItem> = {}): HistoryItem => ({
    ...act(afterPost([], [PORT], 1), PORT, { kind: "answer", answer }, 2)[0]!,
    ...extra,
  });

  it("tells the recommendation, another option and own words apart", () => {
    assert.equal(choiceOf(answered("3000")), "recommended");
    assert.equal(choiceOf(answered("3000: but only today")), "recommended");
    assert.equal(choiceOf(answered("8080")), "other");
    assert.equal(choiceOf(answered("3000 is taken")), "ownWords");
    assert.equal(choiceOf(afterPost([], [PORT], 1)[0]!), null);
    assert.equal(choiceOf(act([], START, { kind: "run" }, 2)[0]!), null);
  });

  it("adds up, without open questions, steps and its own questions in the share", () => {
    const items = [
      answered("3000"),
      answered("3000"),
      answered("8080"),
      answered("Neither"),
      answered("3000", { recommended: null }),
      ...afterPost([], [PORT, START], 1),
      ...act([], START, { kind: "run" }, 2),
      answered("3000", { isOwn: true }),
    ];
    assert.deepEqual(numbersOf(items), {
      questions: 6,
      withoutAnswer: 1,
      answered: 5,
      withRecommendation: 4,
      tookRecommendation: 2,
      tookOtherOption: 1,
      ownWords: 1,
      share: 0.5,
    });
    assert.equal(numbersOf([]).share, null);
  });

  it("puts an answer in the week it was given, and what waits in every week it waited", () => {
    const late = answered("3000", { shownAt: 10, answeredAt: 200 });
    assert.equal(isInRange(late, 0, 100), false);
    assert.equal(isInRange(late, 100, 300), true);
    const open = { ...afterPost([], [PORT], 10)[0]! };
    assert.equal(isInRange(open, 100, 300), true);
    assert.equal(isInRange({ ...open, goneAt: 50 }, 100, 300), false);
    assert.equal(isInRange(open, 0, 5), false);
  });
});

describe("secrets in what the user said", () => {
  it("are taken out, and other words stay", () => {
    const secrets = {
      "key sk-madeup0123456789abcdef now": "key [removed] now",
      "password: hunter": "password: [removed]",
      "The token is abc123xyz": "The token is [removed]",
      "Authorization: Bearer abcdefghijkl0123": "Authorization: Bearer [removed]",
      "https://me:made-up@example.com/a": "https://[removed]@example.com/a",
      Zz9Zz9Zz9Zz9Zz9Zz9Zz9Zz9Zz9Zz9Zz9Zz9: "[removed]",
    };
    for (const [text, clean] of Object.entries(secrets)) assert.equal(withoutSecrets(text), clean);
    for (const text of [
      "The token is still valid, so keep it",
      "Merge https://github.com/example-org/alpha/pull/12",
      "0123456789abcdef0123456789abcdef01234567",
      "a-very-long-name-of-a-branch-with-many-words-in-it-2",
    ]) {
      assert.equal(withoutSecrets(text), text);
    }
  });
});

describe("reading the past back", () => {
  const call = (input: unknown, extra: Record<string, unknown> = {}) => ({
    item: { type: "toolCall", id: "c1", tool: "post_decision_card", arguments: input, ...extra },
  });
  const input = {
    summary: "s",
    questions: [
      {
        question: "Merge [PR 12](https://example.com/12)?",
        options: ["Yes", "No"],
        recommended: "Yes",
      },
    ],
    nextSteps: ["Start the dev server"],
    looseEnds: ["Sign the made-up form"],
    somethingOlder: true,
  };
  const items = cardOfCall(call(input))!.items;

  it("finds the card in a call of the tool, however a provider writes it", () => {
    assert.deepEqual(items[0], {
      kind: "question",
      text: "Merge PR 12?",
      options: ["Yes", "No"],
      recommended: "Yes",
    });
    assert.deepEqual(
      items.map(({ kind }) => kind),
      ["question", "next", "loose"],
    );
    assert.deepEqual(cardOfCall(call(JSON.stringify(input)))!.items, items);
    const wrapped = call({ arguments: input }, { tool: "mcp__bb__post_decision_card" });
    assert.deepEqual(cardOfCall(wrapped)!.items, items);
    assert.equal(cardOfCall(call(input, { tool: "Bash" })), null);
    assert.equal(cardOfCall(call("{")), null);
    assert.equal(cardOfCall({ item: { type: "commandExecution", id: "c" } }), null);
  });

  it("knows a call that was refused", () => {
    const end = (status: string, result: unknown) =>
      wasPosted(call(input, { status, result }), "c1");
    assert.equal(end("completed", "Posted. The card is on …"), true);
    assert.equal(end("completed", { content: [{ text: "Cleared this thread's card" }] }), true);
    assert.equal(end("failed", "Not posted; the previous card is unchanged."), false);
    assert.equal(end("completed", "Not posted: these files could not be read"), false);
    assert.equal(wasPosted(call(input), "c2"), null);
  });

  it("reads every message that an answer becomes", () => {
    const card = cardFromInput(
      {
        summary: "s",
        questions: [{ question: "Merge [PR 12](https://example.com/12)?" }],
        nextSteps: ["Start the dev server"],
        looseEnds: ["Sign the [form](https://example.com/form)"],
        notifyWhenDone: ["Sign the form"],
      },
      1,
    );
    const actions: Array<[string, CardAction]> = [
      ["q0", { kind: "answer", answer: "Yes: now\nplease" }],
      ["n0", { kind: "run" }],
      ["n0", { kind: "notNow" }],
      ["l0", { kind: "done" }],
      ["l0", { kind: "done", words: "Two\nlines" }],
      ["l0", { kind: "handBack" }],
      ["l0", { kind: "handBack", words: "You can" }],
    ];
    for (const [id, action] of actions) {
      const { message, card: next } = applyCardAction(card, id, action)!;
      const text = next.items.find((item) => item.id === id)!.text;
      assert.deepEqual(actionOfMessage(message!), { text, action });
    }
    const done = applyCardAction(card, "l0", { kind: "done" })!.card;
    assert.deepEqual(actionOfMessage(applyCardAction(done, "l0", { kind: "reopen" })!.message!), {
      text: "Sign the form",
      action: { kind: "reopen" },
    });
    assert.equal(actionOfMessage("Please go on."), null);
    assert.equal(actionOfMessage("> Sign the form\n\nWhich one?"), null);
  });

  it("only takes what the user said", () => {
    const request = (initiator: string) => ({
      initiator,
      input: [{ type: "text", text: "Go ahead: Start the dev server" }],
    });
    assert.equal(actionOfRequest(request("user"), 5)?.action.kind, "run");
    assert.equal(actionOfRequest(request("agent"), 5), null);
  });

  it("puts cards, messages and finished items together", () => {
    const rows = pastItems(
      {
        cards: [
          { at: 10, items },
          { at: 1_000, items: [items[2]!] },
        ],
        actions: [
          { at: 500, text: "Merge PR 12?", action: { kind: "answer", answer: "No" } },
          { at: 5_000_000, text: "Merge PR 12?", action: { kind: "answer", answer: "Yes" } },
        ],
        finished: [
          { kind: "loose", text: "Sign the made-up form", state: "done", at: 2_000, told: false },
          {
            kind: "question",
            text: "Merge PR 12?",
            state: "answered",
            at: 510,
            answer: "No",
            told: true,
          },
          { kind: "next", text: "From a card that is gone", state: "sent", at: 3_000, told: true },
        ],
        card: null,
      },
      1_000_000,
    );
    assert.deepEqual(
      rows.map(({ text, outcome, answer, shownAt, answeredAt, goneAt }) => ({
        text,
        outcome,
        answer,
        times: [shownAt, answeredAt, goneAt],
      })),
      [
        { text: "Merge PR 12?", outcome: "answered", answer: "No", times: [10, 500, null] },
        { text: "Start the dev server", outcome: null, answer: null, times: [10, null, 1_000] },
        { text: "Sign the made-up form", outcome: "done", answer: null, times: [10, 2_000, null] },
        {
          text: "From a card that is gone",
          outcome: "run",
          answer: null,
          times: [3_000, 3_000, null],
        },
      ],
    );
    assert.equal(minutesUntilAnswer(rows[3]!), null, "nobody knows when it was asked");
  });

  it("falls back on the card that the thread still has", () => {
    const card = cardFromInput({ summary: "s", nextSteps: ["Start the dev server"] }, 10);
    const rows = pastItems({ cards: [], actions: [], finished: [], card }, 100);
    assert.deepEqual(
      rows.map(({ text, shownAt, outcome }) => [text, shownAt, outcome]),
      [["Start the dev server", 10, null]],
    );
  });

  it("joins an item that was open when the recording began, and is read twice as once", () => {
    const past = afterPost([], [PORT, START], 10);
    const live = afterAction(
      [],
      PORT,
      { kind: "answer", answer: "8080" },
      { at: 90, postedAt: 50 },
    );
    const joined = withPast(live, past);
    assert.deepEqual(
      joined.map(({ text, shownAt, outcome }) => [text, shownAt, outcome]),
      [
        [PORT.text, 10, "answered"],
        [START.text, 10, null],
      ],
    );
    assert.equal(withPast(joined, past).length, 2);
    const answered = act(past, PORT, { kind: "answer", answer: "3000" }, 20);
    assert.equal(withPast(withPast([], answered), answered).length, 2);
  });

  it("adds only what is missing when it's read once more", () => {
    const asked = afterPost([], [PORT, START, SIGN], 10);
    const stored = act(
      act(asked, PORT, { kind: "answer", answer: "8080" }, 20),
      SIGN,
      { kind: "done" },
      5 * MINUTE,
    );
    assert.deepEqual(withMissing(stored, stored), stored);
    // The thread has forgotten since that the form was signed, and what the answer was.
    const forgotten = afterPost(asked, [], 10 * MINUTE);
    const again = withMissing(stored, forgotten);
    assert.deepEqual(again, stored);
    assert.ok(
      again.every((row, place) => row === stored[place]),
      "the very same, so nothing is stored anew",
    );
    // Asked again days later: an item of its own, and that one was missing.
    const later = act(
      afterPost(stored, [PORT], 3 * DAY),
      PORT,
      { kind: "answer", answer: "3000" },
      3 * DAY + 5,
    );
    assert.deepEqual(
      withMissing(stored, later).map(({ text, answer }) => [text, answer]),
      [...stored.map(({ text, answer }) => [text, answer]), [PORT.text, "3000"]],
    );
    assert.deepEqual(withMissing([], later), later);
  });

  it("finds the missing one of two that were answered within a minute", () => {
    const first = act(
      afterPost([], [PORT], 1_000),
      PORT,
      { kind: "answer", answer: "3000" },
      9_000,
    );
    const both = act(
      afterPost(first, [PORT], 30_000),
      PORT,
      { kind: "answer", answer: "8080" },
      40_000,
    );
    const answers = (rows: readonly HistoryItem[]) => rows.map(({ answer }) => answer);
    assert.deepEqual(answers(withMissing([both[0]!], both)), ["3000", "8080"]);
    // A thread remembers the latest answer only, and has it a moment later than the message.
    const latest = { ...both[1]!, shownAt: 40_010, answeredAt: 40_010 };
    assert.deepEqual(answers(withMissing([latest], both)), ["8080", "3000"]);
    assert.deepEqual(withMissing(both, both), both);
  });
});
