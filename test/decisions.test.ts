import { describe, expect, test } from "bun:test";
import {
  applyCardAction,
  backlogEstimate,
  decisionCardInputSchema,
  imageTypeOf,
  coordinatorDifficulty,
  coordinatorLoad,
  QUIET_COORDINATOR_MAX,
  cardFromInput,
  endsMidTask,
  excerpt,
  firstSentence,
  githubRepoFromRemote,
  median,
  mttrSeries,
  isWaiting,
  nextReturn,
  openItemCount,
  quoted,
  saysNothingForUser,
  workerConcurrency,
} from "../lib/decisions";
import {
  keepPutOff,
  confirmedItems,
  findRepeats,
  FINISHED_MAX_AGE_MS,
  FINISHED_MAX_ITEMS,
  forgetFinished,
  isUnchangedRepost,
  markTold,
  newlyCheckedOff,
  readFinished,
  REJECTED_MAX_AGE_MS,
  rejectedCard,
  rememberFinished,
  REPEAT_THRESHOLD,
  similarity,
  withRelisted,
  type FinishedItem,
} from "../lib/finished-items";
import { parseQuestions } from "../decisions-server";
import { cleanStatusLine, statusPrompt } from "../lib/status-labeler";
import {
  holdsCoordinator,
  isMachinePrompt,
  namesRole,
  promptSignals,
  scoreCoordinator,
} from "../lib/coordinator-classifier";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

describe("decision cards", () => {
  const card = cardFromInput(
    {
      summary: "The flake is a product bug.",
      questions: [
        { question: "Keep the reflow?", options: ["Keep", "Change"], recommended: "Keep" },
      ],
      nextSteps: ["Land the retry fix"],
      looseEnds: ["Audit the other checks"],
    },
    1,
  );

  test("items get stable ids and start open", () => {
    expect(card.items.map((item) => item.id)).toEqual(["q0", "n0", "l0"]);
    expect(openItemCount(card)).toBe(3);
    expect(card.items[0]!.recommended).toBe("Keep");
  });

  test("a recommendation outside the options is dropped", () => {
    const odd = cardFromInput(
      { summary: "s", questions: [{ question: "q", options: ["a", "b"], recommended: "c" }] },
      1,
    );
    expect(odd.items[0]!.recommended).toBeUndefined();
  });

  test("answering sends the agent the answer", () => {
    const result = applyCardAction(card, "q0", { kind: "answer", answer: "Keep" })!;
    expect(result.message).toBe("Answer to “Keep the reflow?”: Keep");
    expect(result.card.items[0]!.state).toBe("answered");
    expect(openItemCount(result.card)).toBe(2);
  });

  test("a next step runs; a loose end checks off silently or is handed back", () => {
    expect(applyCardAction(card, "n0", { kind: "run" })!.message).toBe(
      "Go ahead: Land the retry fix",
    );
    const words = applyCardAction(card, "n0", { kind: "answer", answer: "Only on main" })!;
    expect(words.message).toBe("Answer to “Land the retry fix”: Only on main");
    expect(words.card.items[1]!.state).toBe("answered");
    expect(applyCardAction(card, "l0", { kind: "answer", answer: "Sure" })).toBeNull();
    const done = applyCardAction(card, "l0", { kind: "done" })!;
    expect(done.message).toBeNull();
    expect(applyCardAction(done.card, "l0", { kind: "reopen" })!.card.items[2]!.state).toBe("open");
    expect(applyCardAction(card, "l0", { kind: "handBack" })!.message).toContain(
      "Audit the other checks",
    );
  });

  test("a loose end the agent waits for sends a message when checked or unchecked", () => {
    const watched = cardFromInput(
      { summary: "s", looseEnds: ["Sign in", "Read this"], notifyWhenDone: ["Sign in"] },
      1,
    );
    const done = applyCardAction(watched, "l0", { kind: "done" })!;
    expect(done.message).toBe("Done: Sign in");
    expect(applyCardAction(done.card, "l0", { kind: "reopen" })!.message).toBe(
      "Not done after all: Sign in",
    );
    expect(applyCardAction(watched, "l1", { kind: "done" })!.message).toBeNull();
  });

  test("words with a check-off or a hand-back go out below the item as a quote", () => {
    const words = "It's perfect.\n\nShip it.";
    const input = { summary: "s", looseEnds: ["Audit it", "Sign in"], notifyWhenDone: ["Sign in"] };
    const said = (itemId: string, kind: "done" | "handBack") =>
      applyCardAction(cardFromInput(input, 1), itemId, { kind, words })!;
    const done = said("l0", "done");
    expect(done.message).toBe(`> Audit it\n\nDone: ${words}`);
    expect(done.card.items[0]!.state).toBe("done");
    // The agent was told that it's done, so it hears when it isn't.
    expect(applyCardAction(done.card, "l0", { kind: "reopen" })!.message).toBe(
      "Not done after all: Audit it",
    );
    const back = said("l0", "handBack");
    expect(back.message).toBe(`> Audit it\n\nPlease take care of this: ${words}`);
    expect(back.card.items[0]!.state).toBe("handedBack");
    expect(said("l1", "done").message).toBe(`> Sign in\n\nDone: ${words}`);
  });

  test("a quote has its sign before each line, also an empty one", () => {
    expect(quoted({ text: " On your iPhone:\n\ntap the orb\n" })).toBe(
      "> On your iPhone:\n>\n> tap the orb",
    );
  });

  test("an item is put off without a word, until something is done about it", () => {
    const later = applyCardAction(card, "l0", { kind: "later", until: 50 })!;
    expect(later.message).toBeNull();
    const end = later.card.items[2]!;
    expect([isWaiting(end, 49), isWaiting(end, 50)]).toEqual([false, true]);
    expect(nextReturn([card, later.card], 49)).toBe(50);
    expect(nextReturn([later.card], 50)).toBeNull();
    expect(applyCardAction(later.card, "l0", { kind: "now" })!.card).toEqual(card);
    const done = applyCardAction(later.card, "l0", { kind: "done" })!.card;
    expect(done.items[2]!.laterUntil).toBeUndefined();
    expect(applyCardAction(done, "l0", { kind: "later", until: 50 })).toBeNull();
  });

  test("actions that do not fit the item are refused", () => {
    expect(applyCardAction(card, "q0", { kind: "run" })).toBeNull();
    expect(applyCardAction(card, "n0", { kind: "done" })).toBeNull();
    expect(applyCardAction(card, "zz", { kind: "run" })).toBeNull();
  });
});

describe("finished items", () => {
  const git = "Open Seven and click Update for git";
  const long = `${git} (security fix for CVE-2026-1234, still pending on this Mac)`;
  const node = "Open Seven and click Update for node";

  test("an item listed again in the same words stays put off", () => {
    const old = cardFromInput({ summary: "s", looseEnds: [git, node] }, 1);
    const off = applyCardAction(old, "l0", { kind: "later", until: 50 })!.card;
    const next = cardFromInput({ summary: "t", nextSteps: [git], looseEnds: [node, git] }, 2);
    const times = (now: number) => keepPutOff(next, off, now).items.map((item) => item.laterUntil);
    expect(times(49)).toEqual([undefined, undefined, 50]);
    expect(times(50)).toEqual([undefined, undefined, undefined]);
  });

  const card = (input: Partial<Parameters<typeof cardFromInput>[0]>, at = 1) =>
    cardFromInput({ summary: "s", ...input }, at);
  /** The memory after the user finished the first item of a card. */
  const finish = (
    input: Partial<Parameters<typeof cardFromInput>[0]>,
    action: Parameters<typeof applyCardAction>[2],
    at = 1,
  ): FinishedItem[] => {
    const posted = card(input);
    const id = posted.items[0]!.id;
    const next = applyCardAction(posted, id, action)!.card;
    return rememberFinished([], next.items[0]!, at);
  };

  test.each([
    [git, "open seven and click “Update” for git."],
    [git, long],
    [long, git],
    [git, "In Seven, click Update for git"],
    [git, "For git, click Update in the Seven app"],
    [git, "Update for git"],
    [git, "Update for git (security fix for CVE-2026-1234)"],
    [git, "Install the git security update in Seven"],
    [git, `${git} — it closes CVE-2026-1234, which lets a hostile repository run commands on it`],
    [`${git} (closes CVE-2026-1234)`, `${git}. The fix has been out since Monday, and 2.54 has it`],
    ["Merge PR #12", "Merge PR 12 (all checks are green)"],
    ["Try the dark theme on a real phone", "Check on your phone that the dark theme works"],
    // Different work that reads alike: the agent decides.
    [git, node],
    ["Turn the flag off", "Turn the flag on"],
  ])("%p may repeat %p", (finished, posted) => {
    expect(similarity(finished, posted)).toBeGreaterThanOrEqual(REPEAT_THRESHOLD);
    expect(similarity(posted, finished)).toBe(similarity(finished, posted));
  });

  test.each([
    [git, "Approve the deploy"],
    [git, "Update the Notes app to 4.2 on your computers"],
    ["Merge PR #12", "Merge PR #13"],
    ["Merge #12 (faster startup)", "Merge #15 (faster startup, part two)"],
    ["Sign the CLA", "Test login in Safari"],
    ["…", "!"],
  ])("%p is not %p", (finished, posted) => {
    expect(similarity(finished, posted)).toBeLessThan(REPEAT_THRESHOLD);
  });

  test("only the same words score 1", () => {
    expect(similarity(git, `“${git}”!`)).toBe(1);
    expect(similarity("Nightly job: keep it?", "Nightly job: move it to noon?")).toBeLessThan(1);
  });

  test("the memory records every way to finish an item, and the answer in short", () => {
    const answer = "x".repeat(500);
    expect(finish({ looseEnds: [git] }, { kind: "done" })).toEqual([
      { kind: "loose", text: git, state: "done", at: 1, told: false },
    ]);
    expect(finish({ nextSteps: [git] }, { kind: "run" })[0]).toMatchObject({
      kind: "next",
      state: "sent",
      told: true,
    });
    expect(finish({ looseEnds: [git] }, { kind: "handBack" })[0]).toMatchObject({
      kind: "loose",
      state: "handedBack",
    });
    const [answered] = finish({ questions: [{ question: "Ship?" }] }, { kind: "answer", answer });
    expect(answered).toMatchObject({ kind: "question", state: "answered" });
    expect(answered!.answer!.length).toBeLessThanOrEqual(120);
  });

  test("the memory is newest first, one entry per wording, and bounded", () => {
    const done = (text: string) => ({
      ...card({ looseEnds: [text] }).items[0]!,
      state: "done" as const,
    });
    let items: FinishedItem[] = [];
    for (let index = 0; index < FINISHED_MAX_ITEMS + 5; index++) {
      items = rememberFinished(items, done(`Check item ${index}`), 1000 + index);
    }
    expect(items).toHaveLength(FINISHED_MAX_ITEMS);
    expect(items[0]!.text).toBe(`Check item ${FINISHED_MAX_ITEMS + 4}`);
    expect(items.at(-1)!.text).toBe("Check item 5");
    expect(rememberFinished(items, done("check item 9"), 9999)).toHaveLength(FINISHED_MAX_ITEMS);
    const later = 1010 + FINISHED_MAX_AGE_MS;
    expect(readFinished({ finishedItems: items }, null, later)).toHaveLength(
      FINISHED_MAX_ITEMS + 5 - 11,
    );
    expect(rememberFinished([], done("y".repeat(5000)), 1)[0]!.text.length).toBe(300);
    // An open item is not finished.
    expect(rememberFinished([], card({ looseEnds: [git] }).items[0]!, 1)).toEqual([]);
  });

  test("a thread without the memory starts from the older one and from its card", () => {
    const old = card({ looseEnds: [git, "Sign the CLA"], nextSteps: ["Run the release"] }, 5);
    const done = applyCardAction(old, "l0", { kind: "done" })!.card;
    const ran = applyCardAction(done, "n0", { kind: "run" })!.card;
    const states = (metadata: Record<string, unknown>) =>
      readFinished(metadata, ran, 10).map(({ text, state, at }) => [text, state, at]);
    expect(states({})).toEqual([
      ["Run the release", "sent", 5],
      [git, "done", 5],
    ]);
    expect(states({ checkedOffLooseEnds: [{ text: git, at: 3, told: true }] })).toEqual([
      ["Run the release", "sent", 5],
      [git, "done", 3],
    ]);
    expect(states({ finishedItems: [] })).toEqual([]);
  });

  test("forgetting drops the reopened wording and nothing else", () => {
    const items = [git, node].flatMap((end) => finish({ looseEnds: [end] }, { kind: "done" }));
    expect(forgetFinished(items, `${git}.`).map((item) => item.text)).toEqual([node]);
  });

  test("the closest finished item is named, and unrelated items are left alone", () => {
    const finished = [node, git].flatMap((end) => finish({ looseEnds: [end] }, { kind: "done" }));
    const repeats = findRepeats(card({ looseEnds: ["Sign the CLA", long] }), null, finished, []);
    expect(repeats.map(({ posted, finished: match }) => [posted.text, match.text])).toEqual([
      [long, git],
    ]);
  });

  test("across lists only the same words are a repeat", () => {
    const finished = finish({ looseEnds: [git] }, { kind: "handBack" });
    const count = (input: Parameters<typeof card>[0]) =>
      findRepeats(card(input), null, finished, []).length;
    expect(count({ nextSteps: [git] })).toBe(1);
    expect(count({ nextSteps: [long] })).toBe(0);
    expect(count({ looseEnds: [long] })).toBe(1);
  });

  test("an item that is still open is not a repeat, reworded or not", () => {
    const finished = finish({ looseEnds: [git] }, { kind: "done" });
    const count = (posted: string, open: string) =>
      findRepeats(card({ looseEnds: [posted] }), card({ looseEnds: [open] }), finished, []).length;
    expect(count(node, node)).toBe(0);
    expect(count("In Seven, click Update for node", node)).toBe(0);
    // Closer to the finished item than to the open one.
    expect(count("In Seven, click Update for git", node)).toBe(1);
    expect(count(git, node)).toBe(1);
  });

  test("an item the user finished on the current card is a repeat", () => {
    const current = card({ questions: [{ question: "Ship the beta?" }], looseEnds: [git] });
    const next = applyCardAction(current, "q0", { kind: "answer", answer: "Yes" })!.card;
    const finished = rememberFinished([], next.items[0]!, 2);
    const same = card({ questions: [{ question: "Ship the beta?" }], looseEnds: [git] });
    expect(findRepeats(same, next, finished, []).map(({ posted }) => posted.id)).toEqual(["q0"]);
  });

  test("relisted items are open, listed once, and confirmed like notRepeats", () => {
    const input = {
      summary: "s",
      looseEnds: [git],
      relistLooseEnds: [`${git}.`, "Sign the CLA"],
      notRepeats: [node],
    };
    expect(withRelisted(input).looseEnds).toEqual([git, "Sign the CLA"]);
    expect(confirmedItems(input)).toEqual([node, `${git}.`, "Sign the CLA"]);
    const finished = finish({ looseEnds: [git] }, { kind: "done" });
    const posted = cardFromInput(withRelisted(input), 2);
    expect(findRepeats(posted, null, finished, confirmedItems(input))).toEqual([]);
    expect(findRepeats(posted, null, finished, [])).toHaveLength(1);
  });

  test("an unchanged repost passes for an hour; a changed card is checked again", () => {
    const finished = finish({ looseEnds: [git] }, { kind: "done" });
    const input = { questions: [{ question: "Ship the beta?" }], looseEnds: [long] };
    const posted = card(input);
    const repeats = findRepeats(posted, null, finished, []);
    const rejected = JSON.parse(JSON.stringify(rejectedCard(posted, repeats, 10)));
    const passes = (next: typeof input, at = 11, found = repeats) =>
      isUnchangedRepost(rejected, card(next), found, at);
    expect(passes(input)).toBe(true);
    expect(passes(input, 10 + REJECTED_MAX_AGE_MS)).toBe(false);
    expect(passes({ ...input, looseEnds: [git] })).toBe(false);
    expect(passes({ ...input, looseEnds: [long, "Sign the CLA"] })).toBe(false);
    expect(passes({ ...input, questions: [{ question: "Ship the release?" }] })).toBe(false);
    expect(isUnchangedRepost(undefined, posted, repeats, 11)).toBe(false);
    // The user answered the question after the rejection, which did not name it.
    const answered = applyCardAction(posted, "q0", { kind: "answer", answer: "Yes" })!.card;
    const more = rememberFinished(finished, answered.items[0]!, 11);
    expect(passes(input, 12, findRepeats(posted, null, more, []))).toBe(false);
  });

  test("a check-off is news until the agent is told or lists it again on purpose", () => {
    const finished = finish({ looseEnds: [git] }, { kind: "done" });
    expect(newlyCheckedOff(finished, [])).toEqual([git]);
    expect(newlyCheckedOff(finished, [long])).toEqual([]);
    expect(newlyCheckedOff(markTold(finished, finished), [])).toEqual([]);
    expect(newlyCheckedOff(finish({ nextSteps: [git] }, { kind: "run" }), [])).toEqual([]);
  });
});

describe("unread turn classification", () => {
  test("recognizes the coordinators' own words", () => {
    for (const text of [
      "Nothing needs Lars. Renovate's #217 merged and main is green.",
      "o asked slicc-bios to re-run its hosted HID check. Nothing needs you.",
      "Nothing needs you, so I've snoozed this thread until tomorrow.",
    ]) {
      expect(saysNothingForUser(text)).toBe(true);
    }
    expect(saysNothingForUser("PR #264 is green. Please queue it.")).toBe(false);
  });

  test("a trailing colon or ellipsis is a turn that stopped mid-task", () => {
    expect(
      endsMidTask("Redoing both edit passes from the committed file with ordering checks:"),
    ).toBe(true);
    expect(endsMidTask("Now rewrite `cmd_search` without ClawHub:\n")).toBe(true);
    expect(endsMidTask("All done.")).toBe(false);
    expect(endsMidTask(null)).toBe(true);
  });

  test("excerpts keep the last paragraph as plain text", () => {
    expect(excerpt("First.\n\nSee [PR #1](https://x) and **this**.")).toBe("See PR #1 and this.");
    expect(firstSentence("Queue #2744 when green. Then close #2730.")).toBe(
      "Queue #2744 when green",
    );
  });
});

describe("coordinator metrics", () => {
  const now = Date.UTC(2026, 11, 18, 15);

  test("median, not mean", () => {
    expect(median([1, 2, 100])).toBe(2);
    expect(median([1, 3])).toBe(2);
    expect(median([])).toBeNull();
  });

  test("the series is one median per day, oldest first, with gaps", () => {
    const series = mttrSeries(
      [
        { openedAt: now - 2 * HOUR, resolvedAt: now - HOUR }, // today: 1h
        { openedAt: now - 5 * HOUR, resolvedAt: now - 2 * HOUR }, // today: 3h
        { openedAt: now - 101 * HOUR, resolvedAt: now - 100 * HOUR }, // day -4: 1h
        { openedAt: now - 30 * DAY, resolvedAt: now - 20 * DAY }, // outside
      ],
      now,
    );
    expect(series).toHaveLength(14);
    expect(series[13]).toBe(2);
    expect(series[9]).toBe(1);
    expect(series[12]).toBeNull();
  });

  test("backlog drain and threads needed for a week", () => {
    // homescoop: 182 open, 41 closed in 14 days, 0.43 threads busy on average.
    const estimate = backlogEstimate(182, 41, 0.43);
    expect(estimate.drainDays).toBe(62);
    expect(estimate.threadsForWeek).toBe(4);
    expect(backlogEstimate(0, 0, 0).threadsForWeek).toBe(0);
    expect(backlogEstimate(5, 0, 1).drainDays).toBeNull();
  });

  test("concurrency is busy time over the window", () => {
    const concurrency = workerConcurrency(
      [
        { startedAt: now - 7 * DAY, endedAt: null },
        { startedAt: now - 30 * DAY, endedAt: now - 20 * DAY },
      ],
      now,
    );
    expect(concurrency).toBeCloseTo(0.5);
  });

  test("GitHub remotes", () => {
    expect(githubRepoFromRemote("https://github.com/ai-ecoverse/slicc-bios.git")).toBe(
      "ai-ecoverse/slicc-bios",
    );
    expect(githubRepoFromRemote("git@github.com:adobe/helix-opspile.git")).toBe(
      "adobe/helix-opspile",
    );
    expect(githubRepoFromRemote("https://gitlab.com/a/b")).toBeNull();
  });
});

describe("pending questions", () => {
  const question = {
    id: "q0",
    prompt: "Go ahead?",
    shortLabel: "Go",
    multiSelect: false,
    allowFreeText: true,
    options: [{ value: "q0o0", label: "Yes (Recommended)" }],
  };

  test("the Ask User Question form answers through respond", () => {
    const parsed = parseQuestions({
      payload: { kind: "plugin", title: "Go", data: { questions: [question] } },
    } as never);
    expect(parsed?.via).toBe("respond");
    expect(parsed?.questions[0]!.options[0]!.value).toBe("q0o0");
  });

  test("a provider's native question answers through resolve", () => {
    const parsed = parseQuestions({
      payload: { kind: "user_question", questions: [question] },
    } as never);
    expect(parsed?.via).toBe("resolve");
  });

  test("approvals are not questions", () => {
    expect(parseQuestions({ payload: { kind: "approval", subject: {} } } as never)).toBeNull();
  });
});

describe("coordinator shelving and status lines", () => {
  test("load adds open issues, PRs and threads", () => {
    expect(
      coordinatorLoad({ openThreads: 1, metrics: { issuesOpen: 2, prOpen: 1, prDraft: 1 } }),
    ).toBe(5);
    expect(coordinatorLoad({ openThreads: 3, metrics: null })).toBe(3);
    expect(QUIET_COORDINATOR_MAX).toBe(5);
  });

  test("model output is cleaned to one line", () => {
    expect(cleanStatusLine('\n"Queue 2744 when green."\nextra')).toBe("Queue 2744 when green");
    expect(cleanStatusLine("Status: Drafts 979 and 936 held")).toBe("Drafts 979 and 936 held");
    expect(cleanStatusLine("   ")).toBeNull();
    expect(cleanStatusLine("#2686 in merge-group CI")).toBe("2686 in merge-group CI");
    expect(statusPrompt("x".repeat(5000)).length).toBeLessThan(3000);
  });
});

describe("coordinator classifier", () => {
  const base = {
    ageDays: 30,
    workers: 0,
    prompts: 0,
    machinePrompts: 0,
    activeDays: 0,
    namesRole: false,
  };

  test("machine prompts are wakes, automations and relays", () => {
    for (const text of [
      "Your snooze has ended. At 20:00 check CI.",
      "[bb automation due:auto_qkyx] weekly sweep",
      "Coordinator check (automated reminder from the PM). Repos: x",
      "GitHub issue_comment on https://github.com/a/b/pull/1",
    ]) {
      expect(isMachinePrompt(text)).toBe(true);
    }
    expect(isMachinePrompt("go on")).toBe(false);
  });

  test("a quiet coordinator still counts; long human-driven work does not", () => {
    // go-optel: 51 days, no workers, 3 of 3 turns from reminders over 3 days.
    expect(
      scoreCoordinator({ ...base, ageDays: 51, prompts: 3, machinePrompts: 3, activeDays: 3 })
        .isCoordinator,
    ).toBe(true);
    // Harden RUM: 30 days, 29 prompts, 5 automated, 7 active days.
    expect(
      scoreCoordinator({ ...base, prompts: 29, machinePrompts: 5, activeDays: 7 }).isCoordinator,
    ).toBe(false);
    // Optimize CI: busy with workers but two days old.
    expect(
      scoreCoordinator({
        ...base,
        ageDays: 2,
        workers: 40,
        prompts: 50,
        machinePrompts: 40,
        activeDays: 2,
        namesRole: true,
      }).isCoordinator,
    ).toBe(false);
  });

  test("signals come from the last 14 days only", () => {
    const now = Date.UTC(2026, 11, 18);
    const signals = promptSignals(
      [
        { createdAt: now - 3_600_000, text: "Your snooze has ended." },
        { createdAt: now - 2 * 86_400_000, text: "go on" },
        { createdAt: now - 20 * 86_400_000, text: "Your snooze has ended." },
      ],
      now,
    );
    expect(signals).toEqual({ prompts: 2, machinePrompts: 1, activeDays: 2 });
    expect(namesRole(null, "You are the **coordinator for ai-ecoverse/mcpcat**")).toBe(true);
  });

  test("a coordinator holds for a week after its last positive score", () => {
    const now = Date.now();
    const stored = {
      score: 3,
      positiveAt: now - 3 * 86_400_000,
      checkedAt: now,
      attentionAt: 0,
      reasons: [],
    };
    expect(holdsCoordinator(stored, now)).toBe(true);
    expect(holdsCoordinator({ ...stored, positiveAt: now - 8 * 86_400_000 }, now)).toBe(false);
  });
});

describe("gallery questions", () => {
  test("images need one per option", () => {
    const parse = (question: Record<string, unknown>) =>
      decisionCardInputSchema.safeParse({ summary: "s", questions: [question] }).success;
    expect(
      parse({ question: "q", options: ["a", "b"], images: ["/x/a.png", "https://e.com/b.jpg"] }),
    ).toBe(true);
    expect(parse({ question: "q", options: ["a", "b"], images: ["/x/a.png"] })).toBe(false);
    expect(parse({ question: "q", images: ["/x/a.png", "/x/b.png"] })).toBe(false);
    expect(parse({ question: "q", options: ["a", "b"], images: ["a.png", "/x/b.png"] })).toBe(
      false,
    );
    expect(parse({ question: "q", options: ["a", "b"], images: ["/x/a.txt", "/x/b.png"] })).toBe(
      false,
    );
  });

  test("the card keeps the images on the question", () => {
    const card = cardFromInput(
      {
        summary: "s",
        questions: [{ question: "q", options: ["a", "b"], images: ["/x/a.png", "/x/b.png"] }],
      },
      1,
    );
    expect(card.items[0]!.images).toEqual(["/x/a.png", "/x/b.png"]);
    expect(imageTypeOf("/x/b.SVG")).toBe("image/svg+xml");
  });
});

describe("pictures of what a question is about", () => {
  const parse = (question: Record<string, unknown>) =>
    decisionCardInputSchema.safeParse({
      summary: "s",
      questions: [{ question: "Are these screens right?", ...question }],
    });
  const screens = ["/x/list.jpg", "/x/card.jpg", "https://e.com/closed.png"];

  test("their number has nothing to do with the options", () => {
    expect(parse({ options: ["Approve", "Not yet"], contextImages: screens }).success).toBe(true);
    expect(parse({ options: ["Approve", "Not yet"], contextImages: ["/x/a.png"] }).success).toBe(
      true,
    );
    expect(parse({ contextImages: screens }).success).toBe(true);
    expect(
      parse({ options: ["A", "B"], images: ["/x/a.png", "/x/b.png"], contextImages: screens })
        .success,
    ).toBe(true);
  });

  test("they are one to four image files or URLs", () => {
    expect(parse({ contextImages: [] }).success).toBe(false);
    expect(parse({ contextImages: [...screens, "/x/4.png", "/x/5.png"] }).success).toBe(false);
    expect(parse({ contextImages: ["list.jpg"] }).success).toBe(false);
    expect(parse({ contextImages: ["/x/notes.md"] }).success).toBe(false);
  });

  test("films and models can take a picture's place", () => {
    const films = ["/x/a.mp4", "/x/b.m4v", "/x/c.MOV", "https://e.com/d.webm"];
    const models = ["/x/a.glb", "/x/b.usdz", "https://e.com/c.stl"];
    expect(parse({ contextImages: films }).success).toBe(true);
    expect(parse({ options: ["A", "B", "C"], images: models }).success).toBe(true);
    expect(parse({ contextImages: ["/x/a.avi"] }).success).toBe(false);
  });

  test("an agent that sends them as the options' images is told where they go", () => {
    const refused = parse({ options: ["Approve", "Not yet"], images: screens });
    expect(refused.error?.issues.map((issue) => issue.message).join()).toContain("contextImages");
  });

  test("the card keeps them, with their sizes, apart from the options' images", () => {
    const card = cardFromInput(
      {
        summary: "s",
        questions: [
          { question: "q", options: ["Approve", "Not yet"], contextImages: screens },
          { question: "r", options: ["Yes", "No"] },
        ],
      },
      1,
      new Map([
        ["/x/list.jpg", { width: 1280, height: 720 }],
        ["/x/card.jpg", null],
      ]),
    );
    expect(card.items[0]!.contextImages).toEqual([
      { image: "/x/list.jpg", size: { width: 1280, height: 720 } },
      { image: "/x/card.jpg", size: null },
      { image: "https://e.com/closed.png", size: null },
    ]);
    expect(card.items[0]!.images).toBeUndefined();
    expect(card.items[1]).not.toHaveProperty("contextImages");
  });
});

describe("coordinator difficulty", () => {
  const row = (backlog: number, mttr: Array<number | null>) => ({
    openThreads: 0,
    metrics: { issuesOpen: backlog, prOpen: 0, prDraft: 0, mttr },
  });
  test("blends backlog and recent resolution time, both on a log scale", () => {
    const quick = coordinatorDifficulty(row(182, [0.5, 0.5, 0.5]));
    const slow = coordinatorDifficulty(row(20, [30, 40, 50]));
    const empty = coordinatorDifficulty(row(0, [null, null]));
    expect(slow).toBeGreaterThan(quick);
    expect(quick).toBeGreaterThan(empty);
    expect(empty).toBe(0);
    expect(
      coordinatorDifficulty({
        openThreads: 20,
        metrics: null,
        threadStats: { mttr: [30, 40, 50] },
      }),
    ).toBeCloseTo(slow);
    // Only the last seven days count.
    expect(coordinatorDifficulty(row(5, [500, 500, 500, 1, 1, 1, 1, 1, 1, 1]))).toBeCloseTo(
      coordinatorDifficulty(row(5, [1, 1, 1, 1, 1, 1, 1])),
    );
  });
});
