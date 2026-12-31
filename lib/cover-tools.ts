// Has a tool of the machine read what plain JavaScript can't: WebP, GIF, HEIC and AVIF,
// and drawings in SVG, a still of a film, and the length of a recording. None of them has
// to be there. Host only.
import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { COPY_SIDE } from "./covers-contract.ts";
import { extensionOf } from "./card-media.ts";
import type { PictureType } from "./picture-header.ts";

const TIMEOUT_MS = 10_000;
const MAX_OUTPUT_BYTES = 32 * 1_048_576;
const SIDE = String(2 * COPY_SIDE);
const FIT = `scale='min(${SIDE},iw)':'min(${SIDE},ih)':force_original_aspect_ratio=decrease`;

/** The tool was stopped before it was done, as on a machine that is very busy. */
export class ToolTimeout extends Error {}

/** Runs a tool without a shell, the picture on its input; null if that fails. */
function run(
  command: string,
  args: readonly string[],
  input: Buffer | null,
  signal: AbortSignal,
): Promise<Buffer | null> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    let child: ReturnType<typeof spawn>;
    try {
      child = spawn(command, args, {
        shell: false,
        stdio: ["pipe", "pipe", "ignore"],
        signal,
        timeout: TIMEOUT_MS,
        killSignal: "SIGKILL",
      });
    } catch {
      return resolve(null);
    }
    child.stdout!.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_OUTPUT_BYTES) child.kill("SIGKILL");
      else chunks.push(chunk);
    });
    child.on("error", () => resolve(null));
    child.on("close", (code, stoppedBy) => {
      if (stoppedBy === "SIGKILL" && size <= MAX_OUTPUT_BYTES) {
        return reject(new ToolTimeout(`${command} took too long`));
      }
      resolve(code === 0 ? Buffer.concat(chunks) : null);
    });
    child.stdin!.on("error", () => undefined);
    child.stdin!.end(input ?? undefined);
  });
}

/**
 * The picture as a PNG. An SVG comes in on standard input, so it has no place from
 * which it could load anything.
 */
export async function convertWithTool(
  bytes: Buffer,
  type: PictureType,
  { tempDir, signal }: { tempDir: string; signal: AbortSignal },
): Promise<Buffer | null> {
  if (type === "svg") {
    return run(
      "rsvg-convert",
      ["--format", "png", "--keep-aspect-ratio", "--width", SIDE, "--height", SIDE],
      bytes,
      signal,
    );
  }
  const made = await run(
    "ffmpeg",
    // prettier-ignore
    ["-hide_banner", "-loglevel", "error", "-protocol_whitelist", "pipe", "-i", "pipe:0",
     "-frames:v", "1", "-vf", FIT, "-f", "image2pipe", "-c:v", "png", "pipe:1"],
    bytes,
    signal,
  );
  if (made !== null && made.length > 0) return made;
  if (process.platform !== "darwin") return null;
  const folder = await mkdtemp(join(tempDir, "cover-"));
  try {
    const [from, to] = [join(folder, "in"), join(folder, "out.png")];
    await writeFile(from, bytes, { mode: 0o600 });
    const args = ["--resampleHeightWidthMax", SIDE, "-s", "format", "png", from, "--out", to];
    const done = await run("/usr/bin/sips", args, null, signal);
    return done === null ? null : await readFile(to).catch(() => null);
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
}

/**
 * A film's still as a JPEG, or null: of its first second or so the frame most like the
 * others, as the very first is often blank. The format is given, so a file that only calls
 * itself a film can't name others to read.
 */
export function stillFromFilm(path: string, signal: AbortSignal): Promise<Buffer | null> {
  return run(
    "ffmpeg",
    // prettier-ignore
    ["-hide_banner", "-loglevel", "error", "-protocol_whitelist", "file",
     "-f", extensionOf(path) === "webm" ? "matroska" : "mov", "-i", `file:${path}`,
     "-frames:v", "1", "-vf", `thumbnail=24,${FIT}`, "-f", "image2pipe", "-c:v", "mjpeg",
     "-q:v", "3", "pipe:1"],
    null,
    signal,
  ).then((still) => (still !== null && still.length > 0 ? still : null));
}

/** What ffmpeg calls the formats of recordings, by their endings. */
const RECORDING_FORMATS: Readonly<Record<string, string>> = { m4a: "mov", aif: "aiff" };

/** How long a recording is, or null. The format is given for the same reason as for a film. */
export async function secondsOfRecording(
  path: string,
  signal: AbortSignal,
): Promise<number | null> {
  const extension = extensionOf(path);
  const told = await run(
    "ffprobe",
    // prettier-ignore
    ["-hide_banner", "-loglevel", "error", "-protocol_whitelist", "file",
     "-f", RECORDING_FORMATS[extension] ?? extension, "-show_entries", "format=duration",
     "-of", "default=noprint_wrappers=1:nokey=1", `file:${path}`],
    null,
    signal,
  );
  const seconds = Number.parseFloat(told?.toString("utf8") ?? "");
  return Number.isFinite(seconds) && seconds > 0 ? Math.round(seconds * 1000) / 1000 : null;
}
