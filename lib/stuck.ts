import { endsMidTask, excerpt } from "./decisions.ts";

export const STUCK_AFTER_MS = 30 * 60_000;

const FUTURE = String.raw`(?:I['’]ll|I will|I['’]m going to|then I(?:['’]ll| will)?)`;
const CONDITION = String.raw`(?:when(?:ever)?|once|as soon as|after|until|at \d|in (?:an?|\d+) (?:minutes?|hours?)|sooner)`;
const PROMISE = new RegExp(
  String.raw`\b${FUTURE}\b[^.!?\n]*\b${CONDITION}|\b${CONDITION}[^.!?\n]*[,;:]? ${FUTURE}\b`,
  "i",
);
const WAITS =
  /\bI(?:['’]m| am) (?:still |now |only |just |currently )*(?:waiting (?:for|on)|watching)\b/i;
const SNOOZE_CLAIM =
  /\b(?:thread|I['’]m|I am|I['’]ve|I) (?:is |stays |have |has |now |still )*(?:snoozed|wakes?|comes? back|will wake)\b/i;

const READER_MOVES =
  /\?\s*$|\byour (?:go(?:-ahead)?|ok(?:ay)?|approval|answer|decision|call|word|relay|merge|review|reply|input|choice|pick|confirmation)\b|\b(?:waiting|waits|wait) (?:on|for) you\b|\b(?:if|once|when|after|until|unless|whenever|before|as soon as) you\b|\b(?:tell|let|ask) me\b|\b(?:he|she|they) (?:agrees?|approves?|answers?|decides?|confirms?|says?|replies|reply)\b|\bsay (?:so|the word)\b|\bgo-ahead\b|\byou(?:['’]ll| will| can| could| should| may| need| have)? (?:to )?(?:merge|agree|approve|say|want|decide|confirm|choose|pick|like|prefer)\b/i;

const STANDING_RULE = /\bfrom now on\b|\bin future\b|\balways\b/i;

export function openEnd(output: string | null): string | null {
  if (output === null) return null;
  const closing = excerpt(output, 4_000);
  if (closing.length === 0 || READER_MOVES.test(closing)) return null;
  const sentences = closing.split(/(?<=[.!?])\s+/).reverse();
  return (
    sentences.find(
      (sentence) =>
        !STANDING_RULE.test(sentence) &&
        (PROMISE.test(sentence) || WAITS.test(sentence) || SNOOZE_CLAIM.test(sentence)),
    ) ?? null
  );
}

export function unfinishedWords(output: string | null): string | null {
  if (output === null || output.trim().length === 0) return null;
  return openEnd(output) ?? (endsMidTask(output) ? excerpt(output) : null);
}

const WAITS_FOR_READER =
  /\?\s*$|\b(?:waiting|waits|wait) (?:on|for) you(?:r)?\b|\b(?:once|when|after|until|as soon as) you\b/i;

export function hasWorkLeft(output: string | null): boolean {
  if (output === null || output.trim().length === 0) return false;
  return unfinishedWords(output) !== null || WAITS_FOR_READER.test(excerpt(output, 4_000));
}

export interface FamilyMember {
  id: string;
  running: boolean;
  asks: boolean;
  timed: boolean;
  quietSince: number;
}

export function standsStill(family: readonly FamilyMember[], now: number): boolean {
  return (
    family.length > 0 &&
    family.every(
      (member) =>
        !member.running &&
        !member.asks &&
        !member.timed &&
        now - member.quietSince >= STUCK_AFTER_MS,
    )
  );
}
