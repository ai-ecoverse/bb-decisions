// Which events are calls, how they spread over time, and which lines Git counts.
import { SINCE_READ_BARS, type SinceReadWork } from "./since-read-contract.ts";

const CALLS = new Set([
  "commandExecution",
  "delegation",
  "fileChange",
  "fileRead",
  "imageGeneration",
  "imageView",
  "search",
  "toolCall",
  "webFetch",
  "webSearch",
]);

export function isCall(data: unknown): boolean {
  const type = (data as { item?: { type?: unknown } } | null)?.item?.type;
  return typeof type === "string" && CALLS.has(type);
}

export function barsOf(times: readonly number[], since: number, now: number): number[] {
  const bars = Array.from({ length: SINCE_READ_BARS }, () => 0);
  const stretch = Math.max(1, now - since) / SINCE_READ_BARS;
  for (const time of times) {
    const place = Math.floor((time - since) / stretch);
    bars[Math.min(SINCE_READ_BARS - 1, Math.max(0, place))]! += 1;
  }
  return bars;
}

/** Nobody writes that much into one file, so a tool did. */
const MOST_LINES = 5_000;
const LOCK = /(?:^|\/)(?:[^/]*-lock\.(?:json|ya?ml)|[^/]*\.lockb?|go\.sum|[^/]*\.snap)$/u;

export function isWritten(path: string, lines: number): boolean {
  return lines <= MOST_LINES && !LOCK.test(path);
}

/**
 * Adds up `git log --numstat --format=<mark>%at`, or a plain `--numstat`. A commit
 * written before `since` counts for nothing, though it may have been moved since.
 */
export function readNumstat(output: string, since: number): SinceReadWork {
  const work = { commits: 0, added: 0, removed: 0 };
  let isCounted = true;
  for (const line of output.split("\n")) {
    if (line.startsWith(COMMIT_MARK)) {
      isCounted = Number(line.slice(COMMIT_MARK.length)) * 1000 >= since;
      if (isCounted) work.commits += 1;
      continue;
    }
    // A picture has "-" for both.
    const [, added, removed, path] = /^(\d+)\t(\d+)\t(.+)$/u.exec(line) ?? [];
    if (!isCounted || path === undefined || !isWritten(path, Number(added))) continue;
    work.added += Number(added);
    work.removed += Number(removed);
  }
  return work;
}

export const COMMIT_MARK = "commit ";
