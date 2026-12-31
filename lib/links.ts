/**
 * Links in the texts of a decision card. An agent writes them in Markdown, as in any
 * message. Here they are taken out once, on the server: the text keeps the plain words and
 * the links stand beside it, so whoever only reads the text has something sensible.
 *
 * Nothing but links is taken apart. All other Markdown stays as it was written, which also
 * means that reading plain words again changes nothing.
 */
import { z } from "zod";

export const textLinkSchema = z.object({
  /** Where its words begin in the text, in UTF-16 units. */
  at: z.number(),
  /** How long its words are, in UTF-16 units. */
  length: z.number(),
  /** https or http, as a browser spells it. */
  url: z.string(),
});
export type TextLink = z.output<typeof textLinkSchema>;

export const MAX_LINKS = 4;
export const MAX_ADDRESS = 2048;

export interface ReadText {
  /** The plain words. */
  text: string;
  /** In order, never overlapping, at most `MAX_LINKS`. */
  links: TextLink[];
  /** Why a new card with this text is refused, in words for its agent. */
  problems: string[];
}

/** A stretch of the source that is or looks like a link. */
type Found = { end: number } & ({ words: string; url: string } | { problem: string });

/**
 * What follows the words of a Markdown link: `(address)`, `(<address>)`, and either with a
 * title. An address can have one level of brackets, as those of Wikipedia do.
 */
const TARGET =
  /\(\s*(?:<([^<>\n]*)>|((?:\\\S|[^\s()\\]|\((?:\\\S|[^\s()\\])*\))*))(?:\s+(?:"(?:\\[\s\S]|[^"\\])*"|'(?:\\[\s\S]|[^'\\])*'|\((?:\\[\s\S]|[^()\\])*\)))?\s*\)/y;
/** An address that `TARGET` doesn't take, so it has a space in it or no end. */
const BROKEN_TARGET = /\(\s*<?(?:https?:|[a-z][a-z\d+.-]*:\/\/)/iy;
/** As in Markdown, a backslash takes its meaning from a sign, and is itself before a letter. */
const ESCAPED = /\\([!-/:-@[-`{-~])/y;
const ANGLE_ADDRESS = /<(https?:\/\/[^\s<>]+)>/iy;
const BARE_START = /https?:\/\//iy;
/** What no address goes on after, though a browser would take some of it. */
const BARE_STOP = /[\s<>"`\\“”„«»—\p{Cc}\u3000-\u303f\uff00-\uffef]/u;
/** What belongs to the sentence when an address ends with it. */
const BARE_TRAIL = /(?:['’]s|[?!.,:;*_~'’‘…&([{])+$/;
const CLOSERS: Readonly<Record<string, string>> = { "(": ")", "[": "]", "{": "}" };

const matchAt = (pattern: RegExp, source: string, at: number) => {
  pattern.lastIndex = at;
  return pattern.exec(source);
};

/** The end of the code that begins here, or null: as many backticks have to close it. */
function codeEnd(source: string, at: number): number | null {
  const ticks = matchAt(/`+/y, source, at)![0];
  for (const { 0: run, index } of source.slice(at + ticks.length).matchAll(/`+/g)) {
    if (run === ticks) return at + ticks.length + index + ticks.length;
  }
  return null;
}

/** Where what begins here ends, if nothing in it can be part of a link's Markdown. */
function literalEnd(source: string, at: number): number | null {
  if (source[at] === "`") return codeEnd(source, at) ?? matchAt(/`+/y, source, at)![0].length + at;
  return matchAt(ESCAPED, source, at) === null ? null : at + 2;
}

/** The bracket that closes the one at `at`. */
function closingBracket(source: string, at: number): number | null {
  let depth = 0;
  for (let index = at; index < source.length;) {
    const skipTo = literalEnd(source, index);
    if (skipTo !== null) {
      index = skipTo;
      continue;
    }
    if (source[index] === "[") depth++;
    else if (source[index] === "]" && --depth === 0) return index;
    index++;
  }
  return null;
}

const clip = (value: string, max = 60) =>
  value.length > max ? `${value.slice(0, max - 1).trimEnd()}…` : value;

/** An address as a browser spells it, or why it can't be one on a card. */
function readAddress(address: string, words: string): { url: string } | { problem: string } {
  const link = `The link “${clip(words)}”`;
  const scheme = /^([a-z][a-z\d+.-]*):/i.exec(address)?.[1]!.toLowerCase();
  if (scheme === undefined || !["http", "https"].includes(scheme)) {
    const target =
      scheme !== undefined
        ? `goes to a ${scheme}: address, which a card can't open`
        : address === ""
          ? "has no address"
          : `goes to “${clip(address)}”, which isn't a web address`;
    const code = scheme === undefined ? " If it's code, put it in backticks." : "";
    return {
      problem: `${link} ${target}. Only links to https:// and http:// addresses work there. Give one, or write the words without a link.${code}`,
    };
  }
  let url: string;
  try {
    url = new URL(address).href;
  } catch {
    return { problem: `${link} goes to “${clip(address)}”, which isn't a complete web address.` };
  }
  return url.length > MAX_ADDRESS
    ? {
        problem: `The address of ${link.slice(4)} has ${url.length} characters, over ${MAX_ADDRESS}.`,
      }
    : { url };
}

/** The Markdown link or picture that begins here. */
function markdownAt(source: string, at: number): Found | null {
  const isPicture = source.startsWith("![", at);
  const open = isPicture ? at + 1 : at;
  if (source[open] !== "[" || !source.includes("](", open)) return null;
  const close = closingBracket(source, open);
  if (close === null || source[close + 1] !== "(") return null;
  const target = matchAt(TARGET, source, close + 1);
  const inner = source.slice(open + 1, close);
  if (target === null) {
    if (matchAt(BROKEN_TARGET, source, close + 1) === null) return null;
    return {
      end: close + 1,
      problem: `The link “${clip(inner)}” is broken: “)” has to end its address, and a space in it is written %20.`,
    };
  }
  const end = close + 1 + target[0].length;
  if (isPicture) {
    return {
      end,
      problem: `“${clip(source.slice(at, end))}” is a picture, which can't stand in a text. Give it in \`contextImages\` of a question, or link to it: [words](address).`,
    };
  }
  const nested = readText(inner);
  if (nested.text !== inner || nested.problems.length > 0) {
    return {
      end,
      problem: `The link “${clip(inner)}” has another link or a picture in its words.`,
    };
  }
  const address = (target[1] ?? target[2]!).replaceAll(new RegExp(ESCAPED, "g"), "$1");
  // Only brackets need a backslash in the words of a link, so only theirs goes.
  const words = inner.replace(/\\([[\]])/g, "$1").trim() || address;
  return { end, words, ...readAddress(address, words) };
}

/** The web address that begins here without any Markdown, with what it stands for. */
function bareAt(source: string, at: number): Found | null {
  const angled = matchAt(ANGLE_ADDRESS, source, at);
  if (angled !== null) {
    const words = angled[1]!;
    return { end: at + angled[0].length, words, ...readAddress(words, words) };
  }
  const start = matchAt(BARE_START, source, at);
  if (start === null || /[\p{L}\p{N}+]/u.test(source[at - 1] ?? "")) return null;
  const closers: string[] = [];
  let end = at + start[0].length;
  for (; end < source.length && !BARE_STOP.test(source[end]!); end++) {
    const char = source[end]!;
    if (CLOSERS[char] !== undefined) {
      // A Markdown link that follows right away is one of its own.
      if (markdownAt(source, end) !== null) break;
      closers.push(CLOSERS[char]);
    } else if (")]}".includes(char) && closers.pop() !== char) break;
  }
  const words = source.slice(at, end).replace(BARE_TRAIL, "");
  if (words.length <= start[0].length) return null;
  const read = readAddress(words, words);
  // Too long for a link and too long for the text as well, which is what the agent is told.
  return "url" in read ? { end: at + words.length, words, ...read } : null;
}

/**
 * The plain words of a text and its links. What can't be a link on a card stays as it is
 * written, since cards from before there were links are read with this too.
 */
export function readText(source: string): ReadText {
  const links: TextLink[] = [];
  const problems: string[] = [];
  let text = "";
  /** Up to here is Markdown that can't be a link. It's reported once. */
  let refusedUntil = 0;
  for (let index = 0; index < source.length;) {
    const found =
      (index < refusedUntil ? null : markdownAt(source, index)) ?? bareAt(source, index);
    if (found !== null && "url" in found) {
      links.push({ at: text.length, length: found.words.length, url: found.url });
      text += found.words;
      index = found.end;
      continue;
    }
    if (found !== null) {
      problems.push(found.problem);
      refusedUntil = found.end;
    }
    const next = literalEnd(source, index) ?? index + 1;
    text += source.slice(index, next);
    index = next;
  }
  if (links.length > MAX_LINKS) {
    problems.push(
      `It has ${links.length} links, and ${MAX_LINKS} fit. Leave some out, or make several items of it.`,
    );
  }
  return { text, links: links.slice(0, MAX_LINKS), problems };
}

/** A text without the Markdown of its links, as cards have it and agents may quote it. */
export const plainWords = (source: string): string => readText(source).text;

/** A text with its links in it again, in Markdown. An address that is written out stays as it is. */
export const markdownOf = (text: string, links: readonly TextLink[] = []): string =>
  textParts(text, links)
    .map(({ words, url }) => {
      if (url === undefined || isAddress(words, url)) return words;
      // A bracket in the address would end it.
      return `[${words.replace(/[\\[\]]/g, "\\$&")}](${/[()]/.test(url) ? `<${url}>` : url})`;
    })
    .join("");

/** Whether the words of a link are its address, however it's spelled. */
export const isAddress = (words: string, url: string): boolean =>
  readText(words).links[0]?.url === url;

/** A text cut at its links. The words of a link have its `url`. */
export function textParts(
  text: string,
  links: readonly TextLink[] = [],
): Array<{ at: number; words: string; url?: string }> {
  const parts: ReturnType<typeof textParts> = [];
  let from = 0;
  for (const { at, length, url } of links) {
    if (at > from) parts.push({ at: from, words: text.slice(from, at) });
    from = at + length;
    parts.push({ at, words: text.slice(at, from), url });
  }
  if (from < text.length) parts.push({ at: from, words: text.slice(from) });
  return parts;
}
