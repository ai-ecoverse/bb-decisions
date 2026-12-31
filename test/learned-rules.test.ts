import assert from "node:assert/strict";
import { describe, it } from "bun:test";
import {
  BEGIN_MARK,
  changesBetween,
  describeLearned,
  fingerprint,
  gapAfter,
  LEARNED_HEADING,
  lengthOf,
  MAX_INSTRUCTIONS,
  END_MARK,
  problemWith,
  readLearned,
  roomFor,
  rulesOf,
  rulesText,
  withFormer,
  withLearned,
  type LearnedPart,
} from "../lib/learned-rules.ts";

const RULES = `${LEARNED_HEADING}\n\n- Recommend the smaller change.`;
const part = (instructions: string): LearnedPart => {
  const read = readLearned(instructions);
  if (!read.ok) throw new Error(read.problem);
  return read.part;
};
const problem = (instructions: string): string => {
  const read = readLearned(instructions);
  assert.equal(read.ok, false, "it should be refused");
  return read.ok ? "" : read.problem;
};
/** Rules of exactly this many characters, with the heading. */
const rulesOfLength = (
  length: number,
  rule = "- Ask before you rename a made-up thing, number ",
) => {
  let text = `${LEARNED_HEADING}\n`;
  for (let index = 1; text.length < length; index++) text += `\n${rule}${index}.`;
  return `${text.slice(0, length - 1)}.`;
};

describe("finding the learned part", () => {
  it("is not there in instructions without marks", () => {
    for (const own of ["", "Be brief.", "Be brief.\r\nBe kind.\r\n"]) {
      assert.equal(part(own).inner, null);
      assert.equal(part(own).before, own);
    }
  });

  it("finds one that somebody put there by hand, with its heading", () => {
    const found = part(`Mine.\n\n${BEGIN_MARK}\n## My own heading\n- One.\n${END_MARK}\n\nMore.`);
    assert.equal(found.before, "Mine.\n\n");
    assert.equal(found.inner, "## My own heading\n- One.\n");
    assert.equal(found.after, "\n\nMore.");
  });

  it("takes an empty one", () => {
    assert.equal(part(`${BEGIN_MARK}\n${END_MARK}`).inner, "");
    assert.equal(part(`${BEGIN_MARK}\n\n${END_MARK}\n`).inner, "\n");
  });

  it("refuses marks that aren't one clear pair, and says what is wrong", () => {
    assert.match(problem(`a\n${BEGIN_MARK}\n- One.`), /end mark is missing/);
    assert.match(problem(`a\n- One.\n${END_MARK}`), /begin mark is missing/);
    assert.match(problem(`${END_MARK}\n- One.\n${BEGIN_MARK}`), /stands before/);
    const pair = `${BEGIN_MARK}\n- One.\n${END_MARK}`;
    assert.match(problem(`${pair}\n${pair}`), /there are 2 and 2/);
    assert.match(problem(`${BEGIN_MARK}\n${pair}`), /there are 2 and 1/);
    assert.match(problem(`${pair}\n${END_MARK}`), /there are 1 and 2/);
  });

  it("refuses a mark that is almost right, instead of making a second part", () => {
    const wrong = [
      `${BEGIN_MARK} \n- One.\n${END_MARK}`,
      `  ${BEGIN_MARK}\n- One.\n${END_MARK}`,
      `Text ${BEGIN_MARK}\n- One.\n${END_MARK}`,
      `<!-- Begin: learned from decisions -->\n- One.\n${END_MARK}`,
      `<!--begin: learned from decisions-->\n- One.\n${END_MARK}`,
    ];
    for (const instructions of wrong) {
      assert.match(problem(instructions), /begin mark in line 1 is not exactly/);
    }
    assert.match(problem(`a\n${BEGIN_MARK}\n- One.\n${END_MARK} b`), /end mark in line 4/);
  });
});

describe("writing the learned part", () => {
  const own = [
    "",
    "Be brief.",
    "Be brief.\n",
    "Be brief.\n\n",
    "  Be brief. \n\n\n\t",
    "Be brief.\r\nBe kind.",
    "Ä ö 🎈 \u2028 — “quotes”\r\n",
  ];

  it("adds it below the user's text, and takes it away without a trace", () => {
    for (const text of own) {
      const before = part(text);
      const written = withLearned(before, RULES);
      assert.ok(written.startsWith(text), "the user's text stays");
      const now = part(written);
      assert.equal(now.inner, rulesText(RULES, now.eol) + now.eol);
      const back = withFormer(now, { inner: null, gap: gapAfter(before) });
      assert.equal(back, text, "to the last character");
    }
  });

  it("changes nothing around it, wherever it stands", () => {
    for (const before of own.map((text) =>
      text === "" || text.endsWith("\n") ? text : `${text}\n`,
    )) {
      for (const after of ["", "\n", "\n\nMine again. \n", "\r\n\r\nMine again."]) {
        const instructions = `${before}${BEGIN_MARK}\n## Old\n- Old.\n\n${END_MARK}${after}`;
        const written = withLearned(part(instructions), RULES);
        assert.equal(written, `${before}${BEGIN_MARK}\n${RULES}\n${END_MARK}${after}`);
        const back = withFormer(part(written), { inner: part(instructions).inner, gap: "" });
        assert.equal(back, instructions);
      }
    }
  });

  it("keeps the line breaks of Windows inside the part, and counts them", () => {
    const instructions = `Mine.\r\n\r\n${BEGIN_MARK}\r\n- Old.\r\n${END_MARK}\r\n`;
    const written = withLearned(part(instructions), "- One.\n- Two.");
    assert.equal(written, `Mine.\r\n\r\n${BEGIN_MARK}\r\n- One.\r\n- Two.\r\n${END_MARK}\r\n`);
    assert.equal(lengthOf("- One.\n- Two.", part(instructions)), 14);
  });

  it("leaves what the user wrote below in the meantime when it's taken away", () => {
    const written = withLearned(part("Mine."), RULES);
    const back = withFormer(part(`${written}\nNew below.`), { inner: null, gap: "\n\n" });
    assert.equal(back, "Mine.\nNew below.");
    const moved = written.replace("Mine.\n\n", "Mine.\n");
    assert.equal(withFormer(part(moved), { inner: null, gap: "\n\n" }), "Mine.\n");
  });
});

describe("what may be suggested", () => {
  const full = rulesOfLength(1_499);
  const withFull = `Mine.\n\n${BEGIN_MARK}\n${full}\n${END_MARK}\n`;

  it("counts what stands between the marks, with the heading", () => {
    assert.equal(full.length, 1_499);
    assert.equal(lengthOf(full, part(withFull)), 1_499);
    assert.equal(roomFor(part(withFull), 1_500), 1_500);
    assert.equal(problemWith(rulesOfLength(1_500), part(withFull), 1_500), null);
  });

  it("refuses to add to a full part, and takes a rule in place of another or merged", () => {
    const added = `${full}\n- Name the port in the question.`;
    assert.match(
      problemWith(added, part(withFull), 1_500)!,
      /has 1532 characters, and the limit is 1500. Shorten it by 32: merge rules, or drop/,
    );
    const lines = full.split("\n");
    const instead = (count: number, rule: string) =>
      [...lines.slice(0, 3), rule, ...lines.slice(3 + count)].join("\n");
    const replaced = instead(1, "- Name the port in the question.");
    assert.equal(problemWith(replaced, part(withFull), 1_500), null);
    const merged = instead(2, "- Ask before you rename made-up things 2 and 3.");
    assert.equal(problemWith(merged, part(withFull), 1_500), null);
  });

  it("has only the room that the user's own text leaves", () => {
    const mine = "x".repeat(3_000);
    const room = roomFor(part(mine), 1_500);
    assert.ok(room < 1_100);
    const most = withLearned(part(mine), rulesOfLength(room));
    assert.equal(most.length, MAX_INSTRUCTIONS);
    assert.match(
      problemWith(rulesOfLength(room + 1), part(mine), 1_500)!,
      new RegExp(`leaves ${room} of the 4096 .* Shorten it by 1:`),
    );
    assert.equal(roomFor(part("x".repeat(4_090)), 1_500), 0);
    // The room is the same whether the part is there already or not.
    assert.equal(roomFor(part(most), 1_500), room);
  });

  it("wants the heading that is there, and the usual one for the first rules", () => {
    assert.match(problemWith("- One.", part("Mine."), 1_500)!, /## Learned from decisions/);
    const other = `${BEGIN_MARK}\n**Learned from decisions** (short)\n- One.\n${END_MARK}`;
    assert.match(
      problemWith("- Two.", part(other), 1_500)!,
      /\*\*Learned from decisions\*\* \(short\)/,
    );
    assert.equal(
      problemWith("**Learned from decisions** (short)\n- Two.", part(other), 1_500),
      null,
    );
    const without = `${BEGIN_MARK}\n- One.\n${END_MARK}`;
    assert.equal(problemWith("- Two.", part(without), 1_500), null);
  });

  it("refuses an empty text, the same text, marks and keys", () => {
    assert.match(problemWith(" \n\n", part("Mine."), 1_500)!, /empty/);
    assert.match(problemWith(`\n${full}\n\n`, part(withFull), 1_500)!, /there already/);
    assert.match(
      problemWith(`${RULES}\n${END_MARK}`, part("Mine."), 1_500)!,
      /Leave out the marks/,
    );
    const key = `${RULES}\n- Use sk-madeup0123456789abcdef.`;
    assert.match(problemWith(key, part("Mine."), 1_500)!, /looks like a key/);
    const about = `${RULES}\n- Never print a password: ask for a form. The token is never shown.`;
    assert.equal(problemWith(about, part("Mine."), 1_500), null);
  });

  it("sees what changed since, apart from each other", () => {
    const then = fingerprint(part(withFull));
    assert.deepEqual(fingerprint(part(withFull)), then);
    const own = fingerprint(part(withFull.replace("Mine.", "Mine!")));
    assert.deepEqual([own.own === then.own, own.learned === then.learned], [false, true]);
    const learned = fingerprint(part(withFull.replace("number 1.", "number 9.")));
    assert.deepEqual([learned.own === then.own, learned.learned === then.learned], [true, false]);
    // Text that moves from before the part to after it is a change.
    const moved = [`a\n${BEGIN_MARK}\n${END_MARK}\nb`, `a\nb\n${BEGIN_MARK}\n${END_MARK}`];
    assert.notEqual(fingerprint(part(moved[0]!)).own, fingerprint(part(moved[1]!)).own);
  });
});

describe("what a suggestion changes", () => {
  it("reads one rule from each point, with the lines that belong to it", () => {
    const text = `Learned from decisions\n\n- One\n  goes on.\n- Two.\n  - Below two.\n1. Three.\nPlain.\nPlainer.`;
    assert.deepEqual(rulesOf(text), [
      "One goes on.",
      "Two.",
      "Below two.",
      "Three.",
      "Plain.",
      "Plainer.",
    ]);
  });

  it("tells new, changed and dropped rules apart", () => {
    const from = `${LEARNED_HEADING}\n- Recommend the smaller change.\n- Ask before renaming a public command.\n- Keep the old colour.`;
    const to = `${LEARNED_HEADING}\n- Name the port in the question.\n- Recommend the smaller change.\n- Ask before renaming a public command or option.`;
    assert.deepEqual(changesBetween(from, to), {
      added: ["Name the port in the question."],
      changed: [
        {
          from: "Ask before renaming a public command.",
          to: "Ask before renaming a public command or option.",
        },
      ],
      dropped: ["Keep the old colour."],
    });
    assert.deepEqual(changesBetween("", RULES).added, ["Recommend the smaller change."]);
  });

  it("says all of it in plain words, with the text as it will be written", () => {
    const words = describeLearned({
      id: "x",
      why: "Four decisions from two projects.",
      ...changesBetween("- Keep the old colour.", RULES),
      text: RULES,
    });
    assert.match(words, /^Four decisions from two projects\.\n\nAdded:\n- Recommend the smaller/);
    assert.match(words, /Dropped:\n- Keep the old colour\./);
    assert.ok(words.endsWith(`The full new text:\n${RULES}`));
    const same = describeLearned({
      id: "x",
      why: "",
      added: [],
      changed: [],
      dropped: [],
      text: RULES,
    });
    assert.match(same, /^No rule is another one/);
  });
});
