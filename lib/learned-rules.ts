/**
 * The part of the global instructions that was learned from the user's decisions. It stands
 * between two marks, and nothing outside of them is ever changed.
 */
import { createHash } from "node:crypto";
import type { LearnedChange } from "./decisions.ts";
import { similarity } from "./finished-items.ts";
import { withoutKeys } from "./redact.ts";

/** Each stands on a line of its own, exactly like this. */
export const BEGIN_MARK = "<!-- begin: learned from decisions -->";
export const END_MARK = "<!-- end: learned from decisions -->";
export const LEARNED_HEADING = "## Learned from decisions";
/** What bb takes as custom instructions, in UTF-16 units like all lengths here. */
export const MAX_INSTRUCTIONS = 4_096;
export const DEFAULT_LEARNED_LIMIT = 1_500;
/** How alike two rules are at least for one to be a new version of the other. */
const SAME_RULE = 0.45;

/** Marks as people get them wrong: with other spaces or capitals, or within a line. */
const ALMOST_MARK = /<!--\s*(begin|end)\s*:?\s*learned\s+from\s+decisions\s*-->/giu;

export interface LearnedPart {
  /** What stands before the begin mark, or everything if there is no such part. */
  before: string;
  /** What stands after the end mark. */
  after: string;
  /** Everything between the lines of the marks, or null if there is no such part. */
  inner: string | null;
  eol: "\n" | "\r\n";
}

export type ReadLearned = { ok: true; part: LearnedPart } | { ok: false; problem: string };

const refuse = (problem: string) => ({ ok: false, problem }) as const;

interface Mark {
  isBegin: boolean;
  start: number;
  end: number;
  isExact: boolean;
}

function marksOf(instructions: string): Mark[] {
  return Array.from(instructions.matchAll(ALMOST_MARK), (match) => {
    const start = match.index;
    const end = start + match[0].length;
    const isBegin = match[1]!.toLowerCase() === "begin";
    const startsLine = start === 0 || instructions[start - 1] === "\n";
    const endsLine = /^(?:\r?\n|$)/u.test(instructions.slice(end, end + 2));
    const isExact = match[0] === (isBegin ? BEGIN_MARK : END_MARK) && startsLine && endsLine;
    return { isBegin, start, end, isExact };
  });
}

const lineOf = (instructions: string, at: number) => instructions.slice(0, at).split("\n").length;

/** Finds the learned part. With marks that aren't one clear pair, nothing may be written. */
export function readLearned(instructions: string): ReadLearned {
  const marks = marksOf(instructions);
  if (marks.length === 0) {
    const eol = instructions.includes("\r\n") ? "\r\n" : "\n";
    return { ok: true, part: { before: instructions, after: "", inner: null, eol } };
  }
  const wrong = marks.find(({ isExact }) => !isExact);
  if (wrong !== undefined) {
    return refuse(
      `The ${wrong.isBegin ? "begin" : "end"} mark in line ${lineOf(instructions, wrong.start)} is not exactly \`${wrong.isBegin ? BEGIN_MARK : END_MARK}\` on a line of its own.`,
    );
  }
  const begins = marks.filter(({ isBegin }) => isBegin);
  const ends = marks.filter(({ isBegin }) => !isBegin);
  if (begins.length > 1 || ends.length > 1) {
    return refuse(
      `There must be one begin mark and one end mark, and there are ${begins.length} and ${ends.length}.`,
    );
  }
  const [begin] = begins;
  const [end] = ends;
  if (begin === undefined) return refuse(`The begin mark is missing: \`${BEGIN_MARK}\`.`);
  if (end === undefined) return refuse(`The end mark is missing: \`${END_MARK}\`.`);
  if (end.start < begin.start) return refuse("The end mark stands before the begin mark.");
  const eol = instructions.startsWith("\r\n", begin.end) ? "\r\n" : "\n";
  return {
    ok: true,
    part: {
      before: instructions.slice(0, begin.start),
      after: instructions.slice(end.end),
      inner: instructions.slice(begin.end + eol.length, end.start),
      eol,
    },
  };
}

/**
 * The rules without the empty lines around them. With the line breaks of the instructions
 * they are what is shown to the user and what is written, the same to the last character.
 */
export const rulesText = (source: string, eol: LearnedPart["eol"] = "\n"): string =>
  source
    .replaceAll("\r\n", "\n")
    .replace(/^(?:[ \t]*\n)+/u, "")
    .trimEnd()
    .replaceAll("\n", eol);

/** The line breaks that put an empty line between the user's text and a new part. */
export const gapAfter = ({ before, eol }: LearnedPart): string => {
  if (before === "" || before.endsWith(eol + eol)) return "";
  return before.endsWith("\n") ? eol : eol + eol;
};

/** The instructions with this as the learned part, and all else as it is. */
export function withLearned(part: LearnedPart, text: string): string {
  const { before, after, inner, eol } = part;
  const gap = inner === null ? gapAfter(part) : "";
  return `${before}${gap}${BEGIN_MARK}${eol}${rulesText(text, eol)}${eol}${END_MARK}${after}`;
}

/**
 * Puts back what stood between the marks, as it was. If there was no such part, the marks go
 * too, with the empty line that came with them, as long as it's still there.
 */
export function withFormer(
  part: LearnedPart,
  former: { inner: string | null; gap: string },
): string {
  const { before, after, inner, eol } = part;
  if (former.inner !== null) {
    const gap = inner === null ? gapAfter(part) : "";
    return `${before}${gap}${BEGIN_MARK}${eol}${former.inner}${END_MARK}${after}`;
  }
  if (inner === null) return before;
  const own = before.endsWith(former.gap)
    ? before.slice(0, -former.gap.length || undefined)
    : before;
  return own + after;
}

/** How long the rules may be: the limit, or what the user's own text leaves of bb's. */
export function roomFor(part: LearnedPart, limit: number): number {
  const frame = withLearned(part, "").length;
  // The empty text of the frame has its line break already.
  return Math.max(0, Math.min(limit, MAX_INSTRUCTIONS - frame));
}

/** The length that counts: as it will stand there, with the line breaks of the instructions. */
export const lengthOf = (text: string, { eol }: Pick<LearnedPart, "eol">): number =>
  rulesText(text, eol).length;

const firstLine = (text: string) => text.split("\n", 1)[0]!.trim();
const isHeading = (line: string) => /learned from decisions/iu.test(line);

/** Why these rules can't be suggested, or null if they can. */
export function problemWith(source: string, part: LearnedPart, limit: number): string | null {
  const text = rulesText(source);
  if (text === "") return "The new text is empty.";
  if (marksOf(text).length > 0) return "Leave out the marks. They are put around the text.";
  const current = rulesText(part.inner ?? "");
  if (text === current)
    return "This is the text that is there already, so there is nothing to suggest.";
  const heading = isHeading(firstLine(current)) ? firstLine(current) : LEARNED_HEADING;
  const needsHeading = current === "" || isHeading(firstLine(current));
  if (needsHeading && firstLine(text) !== heading) {
    return `The first line has to be the heading: ${heading}`;
  }
  if (withoutKeys(text) !== text) {
    return "It has something in it that looks like a key or a password. Every agent would read that.";
  }
  const length = lengthOf(text, part);
  const room = roomFor(part, limit);
  if (length <= room) return null;
  const why =
    room < limit
      ? `the user's own text leaves ${room} of the ${MAX_INSTRUCTIONS} that bb takes`
      : `the limit is ${limit}`;
  return `It has ${length} characters, and ${why}. Shorten it by ${length - room}: merge rules, or drop the one that helps least.`;
}

/** What a suggestion was made from, to see before it's written whether that is still there. */
export const fingerprint = ({ before, after, inner }: LearnedPart) => {
  const hash = (value: string) => createHash("sha256").update(value).digest("hex");
  return {
    own: hash(JSON.stringify([before, after])),
    learned: inner === null ? "none" : hash(inner),
  };
};
export type Fingerprint = ReturnType<typeof fingerprint>;

// ── What changes ────────────────────────────────────────────────────────────

/** One rule each: a line, or a point of a list with the lines below that belong to it. */
export function rulesOf(text: string): string[] {
  const rules: string[] = [];
  let isOpen = false;
  for (const [index, line] of rulesText(text).split("\n").entries()) {
    const words = line.trim();
    if (words === "" || /^#{1,6}\s/u.test(words) || (index === 0 && isHeading(words))) {
      isOpen = false;
      continue;
    }
    if (isOpen && /^\s/u.test(line) && !/^\s*(?:[-*+]|\d+[.)])\s/u.test(line)) {
      rules[rules.length - 1] += ` ${words}`;
      continue;
    }
    rules.push(words.replace(/^(?:[-*+]|\d+[.)])\s+/u, ""));
    isOpen = true;
  }
  return rules;
}

/** Which rules are new, which say something else now, and which are gone. */
export function changesBetween(
  from: string,
  to: string,
): Omit<LearnedChange, "id" | "why" | "text"> {
  const before = rulesOf(from);
  const added = rulesOf(to).filter((rule) => {
    const index = before.indexOf(rule);
    if (index >= 0) before.splice(index, 1);
    return index < 0;
  });
  const pairs = before
    .flatMap((old) => added.map((rule) => ({ from: old, to: rule, score: similarity(old, rule) })))
    .filter(({ score }) => score >= SAME_RULE)
    .sort((one, other) => other.score - one.score);
  const changed: LearnedChange["changed"] = [];
  for (const { from: old, to: rule } of pairs) {
    if (!before.includes(old) || !added.includes(rule)) continue;
    before.splice(before.indexOf(old), 1);
    added.splice(added.indexOf(rule), 1);
    changed.push({ from: old, to: rule });
  }
  return { added, changed, dropped: before };
}

/** The changes and the whole new text in plain words, for whoever only shows a text. */
export function describeLearned({ why, added, changed, dropped, text }: LearnedChange): string {
  const list = (label: string, lines: readonly string[]) =>
    lines.length === 0 ? [] : [`${label}:\n${lines.map((line) => `- ${line}`).join("\n")}`];
  return [
    ...(why === "" ? [] : [why]),
    ...list("Added", added),
    ...list(
      "Changed",
      changed.map(({ from, to }) => `${to}\n  Before: ${from}`),
    ),
    ...list("Dropped", dropped),
    ...(added.length + changed.length + dropped.length === 0
      ? ["No rule is another one; only the order or the headings change."]
      : []),
    `The full new text:\n${text}`,
  ].join("\n\n");
}
