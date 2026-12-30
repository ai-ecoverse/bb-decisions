// What a thread's cover is, for the apps that draw it, and what the plugin asks its
// host entry to do for it. Pictures are read and shrunk on the thread's machine, in
// the plugin's own worker, never in the bb server.
import { z } from "zod";

export const COVER_TAG = "covers";
export const PROJECT_PICTURES_TAG = "project-pictures";
export const COVER_PICTURE_PATH = "cover-picture";
/** The most pictures a cover shows. */
export const COVER_TILES = 6;
/** The long side of a copy, in pixels. */
export const COPY_SIDE = 900;
/** A copy for a small square: how long its short side is, and its long one at most. */
export const TILE_SIDES = { short: 200, long: 600 } as const;
/** How large a copy may come back from the host. */
const MAX_COPY_BASE64 = 2 * 1_048_576;

export const pictureOriginSchema = z.enum(["hand", "user", "shown", "agent", "readme", "repo"]);
export type PictureOrigin = z.output<typeof pictureOriginSchema>;

/** What the apps have a pattern for. Some stand for others like them, as `r` for Julia. */
export const LANGUAGES = [
  "javascript",
  "typescript",
  "swift",
  "rust",
  "go",
  "python",
  "shell",
  "c",
  "cpp",
  "text",
  "html",
  "data",
  "vcl",
  "zig",
  "sql",
  "csharp",
  "java",
  "kotlin",
  "ruby",
  "php",
  "lua",
  "haskell",
  "elixir",
  "r",
  "terraform",
  "wasm",
  "lisp",
  "perl",
  "shader",
] as const;
export type Language = (typeof LANGUAGES)[number];
/** The most languages a picture shows. */
export const MOST_LANGUAGES = 3;
export const languagesSchema = z
  .array(z.object({ name: z.enum(LANGUAGES), share: z.number().min(0).max(1) }))
  .max(MOST_LANGUAGES);
export type LanguageShare = z.output<typeof languagesSchema>[number];

export const coverSchema = z.object({
  threadId: z.string(),
  /** The thread's colour as an OKLCH hue, 0 to 359. Only the user changes it. */
  hue: z.number().int().min(0).max(359),
  /** New threads have `name`; the others but `hand` are from before colours stayed. */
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
  createdAt: z.number(),
  /** What it's written in, the largest share first: the thread's changes, or its project. */
  languages: languagesSchema,
});
export type Cover = z.output<typeof coverSchema>;

export const projectPictureSchema = z.object({
  projectId: z.string(),
  hash: z.string(),
  /** The copy's size. A picture isn't always square. */
  width: z.number(),
  height: z.number(),
  /** `icon` is that of the repository's owner, which many projects may share. */
  kind: z.enum(["picture", "icon"]),
});
export type ProjectPicture = z.output<typeof projectPictureSchema>;

export const projectStateSchema = z.object({
  projectId: z.string(),
  /** When something last happened in one of its archived threads; null without any. */
  archivedThreadUsedAt: z.number().nullable(),
  /** Whether its repository is archived on GitHub; false while that isn't known. */
  isArchived: z.boolean(),
});
export type ProjectState = z.output<typeof projectStateSchema>;

const threadId = z.string().trim().min(1);

export const coversContractEntries = {
  listCovers: {
    experimental_description:
      "Each thread's cover: its colour, up to six small pictures, and when it worked. Without thread ids, for the open threads. A picture is at picturePath plus its hash.",
    input: z.object({ threadIds: z.array(threadId).max(500).optional() }).strict(),
    output: z.object({ picturePath: z.string(), covers: z.array(coverSchema) }),
    tags: () => [COVER_TAG],
  },
  listProjectPictures: {
    experimental_description:
      "A small picture for each project that has one: its own, or the icon of its repository's owner. A picture is at picturePath plus its hash.",
    input: z.object({}).strict(),
    output: z.object({ picturePath: z.string(), projects: z.array(projectPictureSchema) }),
    tags: () => [PROJECT_PICTURES_TAG],
  },
  listProjectStates: {
    experimental_description:
      "For each project, when its archived threads were last used, and whether its GitHub repository is archived.",
    input: z.object({}).strict(),
    output: z.object({ projects: z.array(projectStateSchema) }),
  },
  setCover: {
    experimental_description:
      "Choose a thread's cover: a picture by its hash or file path, a hue, or both. A picture leaves the hue as it is. Null goes back to the plugin's picture, or to the hue the thread had.",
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

/** What a copy is for: a thread's cover, or the small square of a project. */
const copyUseSchema = z.enum(["cover", "tile", "icon"]);
export type CopyUse = z.output<typeof copyUseSchema>;

export const coversHostContractEntries = {
  copyPicture: {
    input: z
      .object({
        path: z.string().min(1).optional(),
        /** The picture itself, for one that lies on the server. */
        data: z.string().optional(),
        /** On the web. Loaded as safely as those of a readme. */
        url: z.string().min(1).max(2048).optional(),
        use: copyUseSchema.optional(),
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
  projectLanguages: {
    experimental_retryable: true,
    input: z.object({ cwd: z.string().min(1), known: z.string().nullable() }).strict(),
    output: z.object({
      /** What was counted; null without a repository. */
      commit: z.string().nullable(),
      /** Bytes by language; null when nothing changed since `known`. */
      counts: z.record(z.string(), z.number()).nullable(),
    }),
  },
  readmePicture: {
    input: z.object({ cwd: z.string().min(1), known: z.string().nullable() }).strict(),
    output: z.object({
      /** Stands for the commit and the readme; null if it should be read again. */
      key: z.string().nullable(),
      isNew: z.boolean(),
      picture: z.object({ source: z.string(), copy: pictureCopySchema }).nullable(),
    }),
  },
} as const;
