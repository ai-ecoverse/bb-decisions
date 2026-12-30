// What a card can show besides pictures: short films and 3D models. Pure; the server, the
// host entry and the browser share it.
import { z } from "zod";

export const mediaKindSchema = z.enum(["image", "film", "model"]);
export type MediaKind = z.output<typeof mediaKindSchema>;

export const FILM_TYPES: Readonly<Record<string, string>> = {
  mp4: "video/mp4",
  m4v: "video/x-m4v",
  mov: "video/quicktime",
  webm: "video/webm",
};
export const MODEL_TYPES: Readonly<Record<string, string>> = {
  glb: "model/gltf-binary",
  usdz: "model/vnd.usdz+zip",
  stl: "model/stl",
};

/** The largest film or model a card takes. What agents make has 30 MB at most. */
export const MAX_MEDIA_BYTES = 32 * 1_048_576;
/** Read at a time. As base64 it stays well below the 8 MiB that a host may answer with. */
export const MEDIA_PART_BYTES = 2 * 1_048_576;

/** Where the plugin serves the files of three.js, under their own names. */
export const threePath = (version: string, file: string): string => `/three/${version}/${file}`;

/** The extension of a path or web address, in lower case and without the dot. */
export function extensionOf(ref: string): string {
  return ref.split(/[?#]/)[0]!.split(".").pop()?.toLowerCase() ?? "";
}

/** The MIME type of a film or a model, or null for anything else. */
export function mediaTypeOf(ref: string): string | null {
  const extension = extensionOf(ref);
  return FILM_TYPES[extension] ?? MODEL_TYPES[extension] ?? null;
}

/** What a card's file or address shows. A picture, unless its name says otherwise. */
export function mediaKindOf(ref: string): MediaKind {
  const extension = extensionOf(ref);
  if (Object.hasOwn(FILM_TYPES, extension)) return "film";
  return Object.hasOwn(MODEL_TYPES, extension) ? "model" : "image";
}

/**
 * The part of a file that a `Range` header asks for, both ends included. Null for the whole
 * file, also when it asks for several parts; `outside` if the file has none of it.
 */
export function byteRange(
  header: string | undefined,
  size: number,
): { start: number; end: number } | null | "outside" {
  const match = /^bytes=(\d*)-(\d*)$/u.exec(header?.trim() ?? "");
  if (match === null) return null;
  const [, from = "", to = ""] = match;
  if (from === "") {
    if (to === "") return null;
    return Number(to) === 0 ? "outside" : { start: Math.max(0, size - Number(to)), end: size - 1 };
  }
  const start = Number(from);
  const end = to === "" ? size - 1 : Math.min(Number(to), size - 1);
  if (to !== "" && Number(to) < start) return null;
  return start >= size ? "outside" : { start, end };
}

export const cardMediaHostContractEntries = {
  /** A part of a film or a model, and the size of the whole; null if there is none. */
  readMediaPart: {
    experimental_retryable: true,
    input: z
      .object({
        path: z.string().min(1),
        start: z.number().int().min(0),
        length: z.number().int().min(0).max(MEDIA_PART_BYTES),
      })
      .strict(),
    output: z.object({ size: z.number(), data: z.string() }).nullable(),
  },
  /** A film's still as a JPEG in base64; null without `ffmpeg`, or if it can't read the film. */
  filmStill: {
    input: z.object({ path: z.string().min(1) }).strict(),
    output: z.string().nullable(),
  },
} as const;
