// The host entry's part of a card's films, models and recordings: reads them where they lie,
// a part at a time. Host only.
import { open, stat } from "node:fs/promises";
import { isAbsolute } from "node:path";
import { mediaKindOf, mediaTypeOf } from "./card-media.ts";
import { secondsOfRecording, stillFromFilm } from "./cover-tools.ts";

const isMediaFile = async (path: string): Promise<boolean> =>
  isAbsolute(path) &&
  mediaTypeOf(path) !== null &&
  // A pipe or a device would be waited for, or never end.
  (await stat(path).catch(() => null))?.isFile() === true;

export async function readMediaPart({
  path,
  start,
  length,
}: {
  path: string;
  start: number;
  length: number;
}): Promise<{ size: number; data: string } | null> {
  if (!(await isMediaFile(path))) return null;
  const file = await open(path, "r");
  try {
    const { size } = await file.stat();
    const part = Buffer.alloc(Math.max(0, Math.min(length, size - start)));
    const { bytesRead } = await file.read(part, 0, part.length, start);
    return { size, data: part.toString("base64", 0, bytesRead) };
  } finally {
    await file.close();
  }
}

export async function filmStill(path: string, signal: AbortSignal): Promise<string | null> {
  if (mediaKindOf(path) !== "film" || !(await isMediaFile(path))) return null;
  const still = await stillFromFilm(path, signal).catch(() => null);
  return still?.toString("base64") ?? null;
}

export async function recordingSeconds(path: string, signal: AbortSignal): Promise<number | null> {
  if (mediaKindOf(path) !== "recording" || !(await isMediaFile(path))) return null;
  return secondsOfRecording(path, signal).catch(() => null);
}
