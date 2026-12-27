// Asks Claude Code's smallest model for a few words, for the features whose setting says so.
//
// bb's Plugin SDK lets a plugin provide AI services (titles, commit messages)
// but not call them, so this runs Claude Code's headless mode on the bb server's
// machine: no tools, no MCP servers, no user settings or hooks, no saved session,
// in an empty temporary folder.
import { execFile } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";

const CLAUDE_CANDIDATES = [
  "claude",
  join(homedir(), ".local/bin/claude"),
  "/opt/homebrew/bin/claude",
  "/usr/local/bin/claude",
];
const HAIKU_ARGS = [
  "-p",
  "--model",
  "haiku",
  "--no-session-persistence",
  "--setting-sources",
  "",
  "--tools",
  "",
  "--strict-mcp-config",
];

interface Run {
  cwd: string;
  signal: AbortSignal;
  timeoutMs: number;
}

function run(file: string, args: string[], input: string, { cwd, signal, timeoutMs }: Run) {
  return new Promise<{ ok: boolean; stdout: string }>((resolve) => {
    const child = execFile(
      file,
      args,
      { cwd, timeout: timeoutMs, maxBuffer: 1024 * 1024, signal },
      (error, stdout) => resolve({ ok: error === null, stdout: String(stdout ?? "") }),
    );
    // One that ends before it has read everything only fails its own call.
    child.stdin?.on("error", () => undefined);
    child.stdin?.end(input);
  });
}

/** Answers a prompt, or null if the model can't be asked. */
export type Haiku = (prompt: string) => Promise<string | null>;

export function createHaiku({
  signal,
  timeoutMs = 45_000,
  onMissing,
}: {
  signal: AbortSignal;
  timeoutMs?: number;
  /** Called once if there is no Claude Code on this machine. */
  onMissing(): void;
}): Haiku {
  let claudePath: string | null | undefined;
  const resolveClaude = async (options: Run) => {
    if (claudePath !== undefined) return claudePath;
    for (const candidate of CLAUDE_CANDIDATES) {
      if ((await run(candidate, ["--version"], "", options)).ok) return (claudePath = candidate);
    }
    onMissing();
    return (claudePath = null);
  };

  return async (prompt) => {
    if (signal.aborted) return null;
    const cwd = await mkdtemp(join(tmpdir(), "decisions-haiku-"));
    const options = { cwd, signal, timeoutMs };
    try {
      const claude = await resolveClaude(options);
      if (claude === null) return null;
      const result = await run(claude, HAIKU_ARGS, prompt, options);
      return result.ok ? result.stdout : null;
    } finally {
      await rm(cwd, { recursive: true, force: true }).catch(() => undefined);
    }
  };
}
