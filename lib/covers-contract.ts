// What a thread's cover is, for the apps that draw it, and what the plugin asks its
// host entry to do for it. Pictures are read and shrunk on the thread's machine, in
// the plugin's own worker, never in the bb server.
import { z } from "zod";

export const COVER_TAG = "covers";
export const COVER_PICTURE_PATH = "cover-picture";
/** The most pictures a cover shows; the first is the one its colour comes from. */
export const COVER_TILES = 6;
/** The long side of a copy, in pixels. */
export const COPY_SIDE = 900;
/** How large a copy may come back from the host. */
const MAX_COPY_BASE64 = 2 * 1_048_576;

export const pictureOriginSchema = z.enum(["hand", "user", "shown", "agent", "readme", "repo"]);
export type PictureOrigin = z.output<typeof pictureOriginSchema>;

export const coverSchema = z.object({
  threadId: z.string(),
  /** The thread's colour as an OKLCH hue, 0 to 359. Kept once given. */
  hue: z.number().int().min(0).max(359),
  /** `pinned` is a pinned coordinator's own, apart from the other pinned ones'. */
  hueFrom: z.enum(["hand", "pinned", "picture", "project", "name"]),
  /** Up to six, the cover first. The size is the copy's. */
  pictures: z.array(
    z.object({
      hash: z.string(),
      width: z.number(),
      height: z.number(),
      from: pictureOriginSchema,
    }),
  ),
  /** How many pictures the thread has; null while that isn't known. */
  total: z.number().nullable(),
  /** When the thread worked: turns per `step` milliseconds, from `from` on. */
  turns: z.object({ from: z.number(), step: z.number(), counts: z.array(z.number()) }).nullable(),
});
export type Cover = z.output<typeof coverSchema>;

const threadId = z.string().trim().min(1);

export const coversContractEntries = {
  listCovers: {
    experimental_description:
      "Each thread's cover: its colour, up to six small pictures, and when it worked. Without thread ids, for the open threads. A picture is at picturePath plus its hash.",
    input: z.object({ threadIds: z.array(threadId).max(500).optional() }).strict(),
    output: z.object({ picturePath: z.string(), covers: z.array(coverSchema) }),
    tags: () => [COVER_TAG],
  },
  setCover: {
    experimental_description:
      "Choose a thread's cover: a picture by its hash or file path, a hue, or both. Null goes back to what the plugin picks.",
    input: z
      .object({
        threadId,
        picture: z.string().trim().min(1).max(4096).nullable().optional(),
        hue: z.number().int().min(0).max(359).nullable().optional(),
      })
      .strict(),
    output: z.object({
      ok: z.boolean(),
      reason: z.string().optional(),
      cover: coverSchema.optional(),
    }),
  },
} as const;

export const pictureCopySchema = z.object({
  /** The copy, a JPEG in base64. */
  jpeg: z.string().max(MAX_COPY_BASE64),
  width: z.number(),
  height: z.number(),
  fullWidth: z.number(),
  fullHeight: z.number(),
  /** The hue that covers most; null for a grey picture. */
  hue: z.number().nullable(),
  /** Large even areas, as in a screenshot. */
  isFlat: z.boolean(),
});
export type PictureCopy = z.output<typeof pictureCopySchema>;

/** `gone`: nothing there. `no`: there, but not a picture for a cover. */
const copyResultSchema = z.discriminatedUnion("state", [
  z.object({ state: z.literal("copied"), copy: pictureCopySchema }),
  z.object({ state: z.literal("gone") }),
  z.object({ state: z.literal("no") }),
]);
export type CopyResult = z.output<typeof copyResultSchema>;

export const coversHostContractEntries = {
  copyPicture: {
    input: z
      .object({
        path: z.string().min(1).optional(),
        /** The picture itself, for one that lies on the server. */
        data: z.string().optional(),
      })
      .strict(),
    output: copyResultSchema,
  },
  projectPictures: {
    input: z.object({ cwd: z.string().min(1), known: z.string().nullable() }).strict(),
    output: z.object({
      /** Stands for the commit and the readme; null if a picture should be tried again. */
      key: z.string().nullable(),
      /** Null when nothing changed since `known`. */
      pictures: z
        .array(
          z.object({
            source: z.string(),
            from: z.enum(["readme", "repo"]),
            copy: pictureCopySchema,
          }),
        )
        .max(COVER_TILES)
        .nullable(),
    }),
  },
} as const;
