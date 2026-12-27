// The host entry's part of covers: reads pictures where they lie and makes the small
// copies, one at a time. Host only.
import { createHash } from "node:crypto";
import { open, readdir, realpath, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { experimental_execHostFile as execFileAsync } from "@get-bb/plugin-sdk/process";
import { copyPicture, MAX_FILE_BYTES } from "./cover-image.ts";
import { ToolTimeout } from "./cover-tools.ts";
import { fetchPicture } from "./cover-fetch.ts";
import { isSign, readmePictures } from "./cover-readme.ts";
import { COVER_TILES, type CopyResult, type PictureCopy } from "./covers-contract.ts";

interface Work {
  tempDir: string;
  signal: AbortSignal;
}

let last: Promise<unknown> = Promise.resolve();
/** One picture after the other, however many ask. */
function inTurn<T>(run: () => Promise<T>): Promise<T> {
  const next = last.then(run, run);
  last = next.catch(() => undefined);
  return next;
}

const MAX_README_BYTES = 1_048_576;

async function readUpTo(path: string, limit: number): Promise<Buffer | null | "gone"> {
  let file: Awaited<ReturnType<typeof open>>;
  try {
    // A pipe or a device would be waited for, or never end.
    if (!(await stat(path)).isFile()) return null;
    file = await open(path, "r");
  } catch {
    return "gone";
  }
  try {
    const { size } = await file.stat();
    return size > limit ? null : await file.readFile();
  } finally {
    await file.close();
  }
}

export async function copyFrom(
  input: { path?: string | undefined; data?: string | undefined },
  work: Work,
): Promise<CopyResult> {
  return inTurn(async () => {
    let bytes: Buffer | null | "gone" = null;
    if (input.data !== undefined) bytes = Buffer.from(input.data, "base64");
    else if (input.path !== undefined) {
      const path = input.path.replace(/^~(?=\/)/u, homedir());
      bytes = isAbsolute(path) ? await readUpTo(path, MAX_FILE_BYTES) : "gone";
    }
    if (bytes === "gone") return { state: "gone" };
    const copy = bytes && (await copyPicture(bytes, work));
    return copy ? { state: "copied", copy } : { state: "no" };
  });
}

const git = async (cwd: string, args: string[], signal: AbortSignal): Promise<string> =>
  (
    await execFileAsync("git", args, {
      cwd,
      encoding: "utf8",
      maxBuffer: 16 * 1_048_576,
      signal,
      timeout: 10_000,
    })
  ).stdout;

/** Folders whose pictures are for tests or for a program, not for people. */
const NOT_FOR_PEOPLE =
  /(?:^|\/)(?:tests?|__\w+__|fixtures?|snapshots?|node_modules|vendor|third[_-]party|examples?|icons?|sprites?|textures?|\w+\.xcassets)\//iu;
const FOR_PEOPLE = /(?:^|\/)(?:docs?|media|screenshots?|images?|assets|public|static)\//iu;
const MAX_LISTED = 60;
const MIN_REPO_BYTES = 40_000;

/** Large pictures in the repository, those most likely made to be looked at first. */
async function repoPictures(cwd: string, signal: AbortSignal): Promise<string[]> {
  const listed = await git(
    cwd,
    ["ls-files", "-z", "--", "*.png", "*.jpg", "*.jpeg", "*.webp"],
    signal,
  ).catch(() => "");
  const paths = listed
    .split("\0")
    .filter((path) => path !== "" && !NOT_FOR_PEOPLE.test(path) && !isSign(path))
    .sort((one, other) => Number(FOR_PEOPLE.test(other)) - Number(FOR_PEOPLE.test(one)))
    .slice(0, MAX_LISTED);
  const sizes = await Promise.all(
    paths.map(async (path) => ({
      path,
      size: (await stat(join(cwd, path)).catch(() => null))?.size ?? 0,
    })),
  );
  return sizes
    .filter(({ size }) => size >= MIN_REPO_BYTES && size <= MAX_FILE_BYTES)
    .sort((one, other) => other.size - one.size)
    .map(({ path }) => path);
}

/** A readme's picture that lies in the project, never one outside of it. */
async function projectFile(cwd: string, target: string): Promise<string | null> {
  let path = target.split(/[?#]/u)[0]!;
  try {
    path = decodeURIComponent(path);
  } catch {
    // Then it's meant as it is.
  }
  const root = await realpath(cwd).catch(() => null);
  const file = await realpath(resolve(cwd, path.replace(/^\/+/u, ""))).catch(() => null);
  if (root === null || file === null) return null;
  const within = relative(root, file);
  return within === ".." || within.startsWith(`..${sep}`) || isAbsolute(within) ? null : file;
}

export async function projectPictures(
  { cwd, known }: { cwd: string; known: string | null },
  work: Work,
): Promise<{
  key: string | null;
  pictures: Array<{ source: string; from: "readme" | "repo"; copy: PictureCopy }> | null;
}> {
  const names = await readdir(cwd).catch((): string[] => []);
  const name = names.find((entry) => /^readme(?:\.(?:md|markdown|mdx))?$/iu.test(entry));
  const readme = name === undefined ? "gone" : await readUpTo(join(cwd, name), MAX_README_BYTES);
  const commit = await git(cwd, ["rev-parse", "HEAD"], work.signal).catch(() => "");
  const text = Buffer.isBuffer(readme) ? readme.toString("utf8") : "";
  const key = createHash("sha256").update(`v1\0${commit}\0${text}`).digest("hex").slice(0, 24);
  if (key === known) return { key, pictures: null };

  const pictures: Array<{ source: string; from: "readme" | "repo"; copy: PictureCopy }> = [];
  let isWhole = true;
  const add = async (
    source: string,
    from: "readme" | "repo",
    bytes: () => Promise<Buffer | null>,
  ) => {
    const copy = await inTurn(async () => {
      const read = await bytes();
      return read && copyPicture(read, work);
    }).catch((error: unknown) => {
      isWhole &&= !(error instanceof ToolTimeout);
      return null;
    });
    if (copy) pictures.push({ source, from, copy });
  };
  const fileBytes = async (path: string | null) => {
    const bytes = path === null ? null : await readUpTo(path, MAX_FILE_BYTES);
    return bytes === "gone" ? null : bytes;
  };
  for (const target of readmePictures(text).slice(0, 2 * COVER_TILES)) {
    if (pictures.length >= COVER_TILES || work.signal.aborted) break;
    if (/^[a-z][a-z\d+.-]*:|^\/\//iu.test(target)) {
      await add(target, "readme", () => fetchPicture(target, work.signal));
    } else {
      await add(target, "readme", async () => fileBytes(await projectFile(cwd, target)));
    }
  }
  if (pictures.length === 0) {
    for (const path of (await repoPictures(cwd, work.signal)).slice(0, 2 * COVER_TILES)) {
      if (pictures.length >= COVER_TILES || work.signal.aborted) break;
      await add(path, "repo", async () => fileBytes(await projectFile(cwd, path)));
    }
  }
  return { key: isWhole ? key : null, pictures };
}
