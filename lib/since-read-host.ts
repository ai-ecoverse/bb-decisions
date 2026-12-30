// The host entry's part: what a thread's folder gained since a time. Host only.
import { open } from "node:fs/promises";
import { join } from "node:path";
import { experimental_execHostFile as execFileAsync } from "@get-bb/plugin-sdk/process";
import type { SinceReadWork } from "./since-read-contract.ts";
import { COMMIT_MARK, isWritten, readNumstat } from "./since-read.ts";

const MOST_NEW_FILES = 100;
const MOST_BYTES = 262_144;

/** The lines of a new file, which Git counts only once it was added. */
async function linesOf(path: string): Promise<number> {
  try {
    const file = await open(path, "r");
    try {
      const info = await file.stat();
      if (!info.isFile() || info.size > MOST_BYTES) return 0;
      const bytes = await file.readFile();
      if (bytes.includes(0)) return 0;
      return bytes.toString().split("\n").length - (bytes.at(-1) === 10 ? 1 : 0);
    } finally {
      await file.close();
    }
  } catch {
    return 0;
  }
}

export async function workSince(
  { cwd, since }: { cwd: string; since: number },
  signal: AbortSignal,
): Promise<SinceReadWork | null> {
  const git = async (...args: string[]) => {
    // The agent works in the same folder, and its own Git must not find a lock.
    const { stdout } = await execFileAsync("git", ["--no-optional-locks", ...args], {
      cwd,
      encoding: "utf8",
      maxBuffer: 8 * 1024 * 1024,
      signal,
      timeout: 10_000,
    });
    return stdout;
  };
  try {
    const branch = (await git("branch", "--show-current")).trim();
    const [log, open, added] = await Promise.all([
      git(
        "log",
        "HEAD",
        "--first-parent",
        "--no-merges",
        "--max-count=200",
        `--since=@${Math.floor(since / 1000)}`,
        `--format=${COMMIT_MARK}%at`,
        "--numstat",
        // Others' commits came with the branch it began from, or were merged into it.
        "--not",
        ...(branch === "" ? [] : [`--exclude=*/${branch}`]),
        "--remotes",
      ),
      git("diff", "HEAD", "--numstat"),
      git("ls-files", "--others", "--exclude-standard", "-z"),
    ]);
    const done = readNumstat(log, since);
    const doing = readNumstat(open, since);
    let lines = 0;
    for (const path of added.split("\0").filter(Boolean).slice(0, MOST_NEW_FILES)) {
      const count = await linesOf(join(cwd, path));
      if (isWritten(path, count)) lines += count;
    }
    return {
      commits: done.commits,
      added: done.added + doing.added + lines,
      removed: done.removed + doing.removed,
    };
  } catch (error) {
    if (signal.aborted) throw error;
    return null;
  }
}
