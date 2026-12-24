import { describe, expect, test } from "bun:test";
import {
  applyCardAction,
  CHECKED_OFF_MAX_AGE_MS,
  CHECKED_OFF_MAX_ITEMS,
  forgetCheckedOff,
  isCheckedOff,
  postCard,
  readCheckedOff,
  rememberCheckedOff,
  type CheckedOffItem,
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
  openItemCount,
  saysNothingForUser,
  workerConcurrency,
} from "../lib/decisions";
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
    const done = applyCardAction(card, "l0", { kind: "done" })!;
    expect(done.message).toBeNull();
    expect(applyCardAction(done.card, "l0", { kind: "reopen" })!.card.items[2]!.state).toBe("open");
    expect(applyCardAction(card, "l0", { kind: "handBack" })!.message).toContain(
      "Audit the other checks",
    );
  });

  test("actions that do not fit the item are refused", () => {
    expect(applyCardAction(card, "q0", { kind: "run" })).toBeNull();
    expect(applyCardAction(card, "n0", { kind: "done" })).toBeNull();
    expect(applyCardAction(card, "zz", { kind: "run" })).toBeNull();
  });
});

describe("checked-off loose ends", () => {
  const git = "Open Seven and click Update for git";
  const long = `${git} (security fix for CVE-2026-1234, still pending on this Mac)`;

  test.each([
    [git, "open seven and click “Update” for git."],
    [git, long],
    [long, git],
    [git, "In Seven, click Update for git"],
    [git, "Click Update for git in Seven"],
    [git, "For git, click Update in the Seven app"],
    [git, "Update for git"],
    [git, `${git} — it closes CVE-2026-1234`],
    [git, `${git}, because it closes CVE-2026-1234`],
    [long, `${git} (closes CVE-2026-1234)`],
    ["Merge PR #12", "Merge PR 12 (all checks are green)"],
  ])("%p covers %p", (checked, posted) => {
    expect(isCheckedOff(checked, posted)).toBe(true);
  });

  test.each([
    [git, "Open Seven and click Update for node"],
    ["Update for git", "Update for node"],
    ["Update for git", "Update for git LFS"],
    [git, "Open Xcode and click Update for git"],
    [git, `${git}, then restart the Mac`],
    [git, `${git} (again: a new version came out)`],
    [`${git} (security fix for CVE-2026-1234)`, `${git} (security fix for CVE-2026-9999)`],
    ["Merge PR #12", "Merge PR #13"],
    ["Merge the PR", "Merge the PR (#13 is green now)"],
    ["Approve the deploy (staging)", "Approve the deploy (production)"],
    ["Approve the deploy", "Approve the deploy (production)"],
    ["Approve the deploy (homescoop to staging)", "Approve the deploy (homescoop to production)"],
    ["Test sync on iPhone", "Test sync on iPhone and Android"],
    ["Test login", "Test login in Safari"],
    ["Turn the flag off", "Turn the flag on"],
    ["Cancel the production deploy", "Production deploy"],
    ["Move data from A to B", "Move data from B to A"],
    ["Merge alpha and close beta", "Merge beta and close alpha"],
  ])("%p does not cover %p", (checked, posted) => {
    expect(isCheckedOff(checked, posted)).toBe(false);
  });

  test("memory is newest first, one entry per wording, and bounded in age and count", () => {
    let items: CheckedOffItem[] = [];
    for (let index = 0; index < CHECKED_OFF_MAX_ITEMS + 5; index++) {
      items = rememberCheckedOff(items, `Check item ${index}`, 1000 + index);
    }
    expect(items).toHaveLength(CHECKED_OFF_MAX_ITEMS);
    expect(items[0]!.text).toBe(`Check item ${CHECKED_OFF_MAX_ITEMS + 4}`);
    expect(items.at(-1)!.text).toBe("Check item 5");
    expect(rememberCheckedOff(items, "check item 9", 9999)).toHaveLength(CHECKED_OFF_MAX_ITEMS);
    expect(readCheckedOff(items, null, 1010 + CHECKED_OFF_MAX_AGE_MS)).toHaveLength(
      CHECKED_OFF_MAX_ITEMS + 5 - 11,
    );
  });

  test("a card from before the memory existed still counts", () => {
    const { card } = postCard({ summary: "s", looseEnds: [git, "Sign the CLA"] }, [], 1);
    const done = applyCardAction(card, "l0", { kind: "done" })!.card;
    expect(readCheckedOff(undefined, done, 2)).toEqual([{ text: git, at: 1, told: false }]);
    expect(readCheckedOff([], done, 2)).toEqual([]);
  });

  test("forgetting drops every wording of the instruction and nothing else", () => {
    const items = [git, long, "Open Seven and click Update for node"].map((text) => ({
      text,
      at: 1,
      told: true,
    }));
    expect(forgetCheckedOff(items, "Update for git").map((item) => item.text)).toEqual([
      "Open Seven and click Update for node",
    ]);
  });

  test("a relisted item is open and listed once; questions and steps are never matched", () => {
    const checked = [{ text: git, at: 1, told: true }];
    const posted = postCard(
      {
        summary: "s",
        questions: [{ question: git }],
        nextSteps: [git],
        looseEnds: [long],
        relistLooseEnds: [git],
      },
      checked,
      2,
    );
    expect(posted.card.items.map(({ id, state }) => [id, state])).toEqual([
      ["q0", "open"],
      ["n0", "open"],
      ["l0", "open"],
    ]);
    expect(posted.checkedOff).toEqual([]);
    const kept = postCard({ summary: "s", nextSteps: [git] }, checked, 2);
    expect(kept.matches).toEqual([]);
    expect(openItemCount(kept.card)).toBe(1);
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
