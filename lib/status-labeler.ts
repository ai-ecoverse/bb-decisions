// Coordinator status lines, rewritten by a small model.
//
// bb's Plugin SDK lets a plugin provide AI services (titles, commit messages)
// but not call them, so this runs Claude Code's headless mode with its
// smallest model on the bb server's machine: no tools, no MCP servers, no
// user settings or hooks, no saved session, in an empty temporary folder.
// It only runs when the user picks it in settings, and any failure falls back
// to the first sentence of the coordinator's message.
import { execFile } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";

export type StatusModel = "off" | "claude-haiku";
export const STATUS_MODELS: readonly StatusModel[] = ["off", "claude-haiku"];

const TIMEOUT_MS = 45_000;
const MAX_INPUT = 2400;

export function statusPrompt(message: string): string {
  return [
    "Rewrite this coordinator report as a sidebar status line for its project.",
    "Rules: at most 8 words; say what the project is waiting on or doing next; keep PR and issue numbers without '#';",
    "no 'nothing needs you', no greeting, no trailing period, no quotes. Reply with the line only.",
    "",
    "Report:",
    message.slice(0, MAX_INPUT),
  ].join("\n");
}

/** One line of model output, cleaned, or null when it is unusable. */
export function cleanStatusLine(raw: string): string | null {
  const line = raw
    .split("\n")
    .map((part) => part.trim())
    .find((part) => part.length > 0);
  if (!line) return null;
  const clean = line
    .replace(/^(status( line)?|line)\s*:\s*/i, "")
    .replace(/^["'“”`]+|["'“”`]+$/g, "")
    .replace(/[.]+$/, "")
    .replace(/#(?=\d)/g, "")
    .trim();
  if (clean.length === 0 || clean.length > 120) return null;
  return clean;
}

const CLAUDE_CANDIDATES = [
  "claude",
  join(homedir(), ".local/bin/claude"),
  "/opt/homebrew/bin/claude",
  "/usr/local/bin/claude",
];

function run(file: string, args: string[], input: string, cwd: string, signal: AbortSignal) {
  return new Promise<{ ok: boolean; stdout: string }>((resolve) => {
    const child = execFile(
      file,
      args,
      { cwd, timeout: TIMEOUT_MS, maxBuffer: 1024 * 1024, signal },
      (error, stdout) => resolve({ ok: error === null, stdout: String(stdout ?? "") }),
    );
    child.stdin?.end(input);
  });
}

export function createStatusLabeler(signal: AbortSignal, warn: (message: string) => void) {
  let claudePath: string | null | undefined;
  const resolveClaude = async (cwd: string) => {
    if (claudePath !== undefined) return claudePath;
    for (const candidate of CLAUDE_CANDIDATES) {
      if ((await run(candidate, ["--version"], "", cwd, signal)).ok)
        return (claudePath = candidate);
    }
    warn("coordinator status model: Claude Code CLI not found; using message sentences");
    return (claudePath = null);
  };

  return async function label(model: StatusModel, message: string): Promise<string | null> {
    if (model === "off" || signal.aborted) return null;
    const cwd = await mkdtemp(join(tmpdir(), "gtd-status-"));
    try {
      const claude = await resolveClaude(cwd);
      if (claude === null) return null;
      const result = await run(
        claude,
        [
          "-p",
          "--model",
          "haiku",
          "--no-session-persistence",
          "--setting-sources",
          "",
          "--tools",
          "",
          "--strict-mcp-config",
        ],
        statusPrompt(message),
        cwd,
        signal,
      );
      return result.ok ? cleanStatusLine(result.stdout) : null;
    } finally {
      await rm(cwd, { recursive: true, force: true }).catch(() => undefined);
    }
  };
}
