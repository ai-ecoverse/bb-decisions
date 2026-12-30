// The host entry's part: how much a repository has in each language. Host only.
import { experimental_execHostFile as execFileAsync } from "@get-bb/plugin-sdk/process";
import { languageOf, type LanguageCounts } from "./languages.ts";

/** Larger ones are made by a tool. */
const MOST_BYTES = 512 * 1024;

/** Counts what `git ls-tree -r -l -z` lists. */
export function countTree(tree: string): LanguageCounts {
  const counts: LanguageCounts = {};
  for (const line of tree.split("\0")) {
    const [about, path] = line.split("\t");
    const size = Number(about?.trim().split(/\s+/u)[3]);
    if (path === undefined || !(size > 0) || size > MOST_BYTES) continue;
    const language = languageOf(path);
    if (language !== null) counts[language] = (counts[language] ?? 0) + size;
  }
  return counts;
}

export async function projectLanguages(
  { cwd, known }: { cwd: string; known: string | null },
  signal: AbortSignal,
): Promise<{ commit: string | null; counts: LanguageCounts | null }> {
  const git = async (...args: string[]) => {
    const { stdout } = await execFileAsync("git", ["--no-optional-locks", ...args], {
      cwd,
      encoding: "utf8",
      maxBuffer: 64 * 1024 * 1024,
      signal,
      timeout: 20_000,
    });
    return stdout;
  };
  const commit = (await git("rev-parse", "HEAD").catch(() => "")).trim();
  signal.throwIfAborted();
  if (commit === "") return { commit: null, counts: {} };
  if (commit === known) return { commit, counts: null };
  return { commit, counts: countTree(await git("ls-tree", "-r", "-l", "-z", commit)) };
}
