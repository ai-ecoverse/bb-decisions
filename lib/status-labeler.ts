// Coordinator status lines, rewritten by a small model.
//
// It only runs when the user picks it in settings, and any failure falls back
// to the first sentence of the coordinator's message.
import { createHaiku } from "./claude-cli.ts";

export type StatusModel = "off" | "claude-haiku";
export const STATUS_MODELS: readonly StatusModel[] = ["off", "claude-haiku"];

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

export function createStatusLabeler(signal: AbortSignal, warn: (message: string) => void) {
  const ask = createHaiku({
    signal,
    onMissing: () =>
      warn("coordinator status model: Claude Code CLI not found; using message sentences"),
  });
  return async function label(model: StatusModel, message: string): Promise<string | null> {
    if (model === "off") return null;
    const answer = await ask(statusPrompt(message));
    return answer === null ? null : cleanStatusLine(answer);
  };
}
