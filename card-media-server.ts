// The files of decision cards: pictures, films, models and recordings, read on the thread's machine.
// Pictures are read whole. The others go through in parts, so that none is ever held in
// memory.
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { basename, dirname, join } from "node:path";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import type { CoverDeps } from "./covers-server.ts";
import {
  byteRange,
  MAX_MEDIA_BYTES,
  MEDIA_PART_BYTES,
  mediaKindOf,
  mediaTypeOf,
  threePath,
} from "./lib/card-media.ts";
import { imageTypeOf, isImageUrl, type StoredCard } from "./lib/decisions.ts";
import { pictureSize, type PictureSize } from "./lib/picture-header.ts";
import packageJson from "./package.json" with { type: "json" };

const MAX_IMAGE_BYTES = 8 * 1_048_576;
const PART_TIMEOUT_MS = 20_000;
/** What the model viewer needs of three.js: its modules and those they import. */
const THREE_FILES = [
  "build/three.module.js",
  "build/three.core.js",
  "examples/jsm/controls/OrbitControls.js",
  "examples/jsm/environments/RoomEnvironment.js",
  "examples/jsm/loaders/GLTFLoader.js",
  "examples/jsm/loaders/STLLoader.js",
  "examples/jsm/utils/BufferGeometryUtils.js",
  "examples/jsm/utils/SkeletonUtils.js",
];

/**
 * Serves three.js from `node_modules`, for the viewer to import once a model is on screen.
 * As a chunk of the app bundle it would not wait for that: bb fetches all of a plugin's
 * chunks soon after it starts.
 */
function serveThree(bb: BbPluginApi) {
  const root = () => dirname(dirname(createRequire(import.meta.url).resolve("three")));
  for (const file of THREE_FILES) {
    const path = threePath(packageJson.dependencies.three, basename(file));
    bb.http.route("GET", path, async (c) => {
      const source = await readFile(join(root(), file), "utf8").catch(() => null);
      if (source === null) return c.text("Not found", 404);
      // All lie in one place here, and a browser can't look up "three" by its name.
      const code = source.replace(
        /(\bfrom\s*)'(three|\.[^']*)'/gu,
        (_, from: string, name: string) =>
          `${from}'./${name === "three" ? "three.module.js" : basename(name)}'`,
      );
      return new Response(code, {
        headers: {
          "content-type": "text/javascript; charset=utf-8",
          "cache-control": "private, max-age=31536000, immutable",
          "x-content-type-options": "nosniff",
        },
      });
    });
  }
}

/** What a file may take, for the message to an agent whose file is over it. */
export const MEDIA_LIMITS = `${MAX_IMAGE_BYTES / 1_048_576} MB, a film, a model or a recording over ${MAX_MEDIA_BYTES / 1_048_576} MB`;

export function registerCardMedia(
  bb: BbPluginApi,
  deps: {
    host: CoverDeps["host"];
    signal: AbortSignal;
    readCard(threadId: string): Promise<StoredCard | null>;
  },
) {
  serveThree(bb);

  const machineOf = async (threadId: string): Promise<string | undefined> => {
    const find = (archived: boolean) =>
      bb.sdk.threads.list({ threadIds: [threadId], archived, includeHidden: true, limit: 1 });
    const thread = (await find(false))[0] ?? (await find(true))[0];
    return thread?.environmentHostId ?? undefined;
  };

  /** A picture, read from the thread's machine, then the server's. */
  const readPicture = async (
    threadId: string,
    path: string,
  ): Promise<{ bytes: Buffer; type: string } | null> => {
    const type = imageTypeOf(path);
    if (type === null) return null;
    for (const hostId of new Set([await machineOf(threadId), undefined])) {
      try {
        const file = await bb.sdk.files.read({ path, ...(hostId ? { hostId } : {}) });
        const bytes = Buffer.from(
          file.content,
          file.contentEncoding === "base64" ? "base64" : "utf8",
        );
        return bytes.byteLength > MAX_IMAGE_BYTES ? null : { bytes, type };
      } catch {
        // Try the next machine.
      }
    }
    return null;
  };

  const readPart = (hostId: string, path: string, start: number, length: number) =>
    deps.host.call(
      "readMediaPart",
      { path, start, length },
      { hostId, timeoutMs: PART_TIMEOUT_MS, signal: deps.signal },
    );

  /** Where any other file lies and how large it is, by the same rule as for a picture. */
  const findMedia = async (
    threadId: string,
    path: string,
  ): Promise<{ hostId: string; size: number } | null> => {
    const own = async () => (await bb.sdk.system.config()).primaryHostId ?? undefined;
    for (const machine of [() => machineOf(threadId), own]) {
      const hostId = await machine();
      const found = hostId && (await readPart(hostId, path, 0, 0).catch(() => null));
      if (!found) continue;
      return found.size === 0 || found.size > MAX_MEDIA_BYTES ? null : { hostId, size: found.size };
    }
    return null;
  };

  const readStill = async (hostId: string, path: string): Promise<Buffer | null> => {
    const still = await deps.host
      .call("filmStill", { path }, { hostId, timeoutMs: PART_TIMEOUT_MS, signal: deps.signal })
      .catch(() => null);
    return still === null ? null : Buffer.from(still, "base64");
  };

  const readSeconds = (hostId: string, path: string): Promise<number | null> =>
    deps.host
      .call(
        "recordingSeconds",
        { path },
        { hostId, timeoutMs: PART_TIMEOUT_MS, signal: deps.signal },
      )
      .catch(() => null);

  /** From `start` to `end`, both included, a part at a time and only as fast as it's taken. */
  const streamMedia = (
    { hostId, size }: { hostId: string; size: number },
    path: string,
    { start, end }: { start: number; end: number },
  ): ReadableStream<Uint8Array> => {
    let at = start;
    return new ReadableStream<Uint8Array>(
      {
        async pull(controller) {
          const part = await readPart(hostId, path, at, Math.min(MEDIA_PART_BYTES, end - at + 1));
          const bytes = Buffer.from(part?.data ?? "", "base64");
          if (part?.size !== size || bytes.length === 0) {
            throw new Error("The file changed while it was read.");
          }
          controller.enqueue(new Uint8Array(bytes));
          at += bytes.length;
          if (at > end) controller.close();
        },
      },
      { highWaterMark: 0 },
    );
  };

  const headersFor = (type: string) => ({
    "content-type": type,
    "cache-control": "private, max-age=600",
    "x-content-type-options": "nosniff",
  });

  const servePicture = async (threadId: string, path: string): Promise<Response | null> => {
    const image = await readPicture(threadId, path).catch(() => null);
    return (
      image &&
      new Response(new Uint8Array(image.bytes), {
        headers: {
          ...headersFor(image.type),
          // An svg is drawn as an image; it may not run script or load anything.
          "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; img-src data:",
        },
      })
    );
  };

  const serveStill = async (threadId: string, path: string): Promise<Response | null> => {
    if (mediaKindOf(path) !== "film") return null;
    const found = await findMedia(threadId, path).catch(() => null);
    const still = found && (await readStill(found.hostId, path));
    return still && new Response(new Uint8Array(still), { headers: headersFor("image/jpeg") });
  };

  const serveMedia = async (
    threadId: string,
    path: string,
    wanted: string | undefined,
  ): Promise<Response | null> => {
    const found = await findMedia(threadId, path).catch(() => null);
    if (found === null) return null;
    const { size } = found;
    const range = byteRange(wanted, size);
    if (range === "outside") {
      return new Response(null, { status: 416, headers: { "content-range": `bytes */${size}` } });
    }
    const { start, end } = range ?? { start: 0, end: size - 1 };
    const name = encodeURIComponent(path.split(/[\\/]/).pop()!).replace(/['()*]/g, "_");
    return new Response(streamMedia(found, path, { start, end }), {
      status: range === null ? 200 : 206,
      headers: {
        ...headersFor(mediaTypeOf(path)!),
        "accept-ranges": "bytes",
        "content-length": String(end - start + 1),
        "content-disposition": `inline; filename*=UTF-8''${name}`,
        ...(range === null ? {} : { "content-range": `bytes ${start}-${end}/${size}` }),
      },
    });
  };

  // Serves only files a card lists, by position: never an arbitrary path.
  bb.http.route("GET", "/decision-image", async (c) => {
    const threadId = c.req.query("threadId") ?? "";
    const itemId = c.req.query("itemId") ?? "";
    const contextIndex = c.req.query("contextIndex");
    const card = threadId.length > 0 ? await deps.readCard(threadId) : null;
    const item = card?.items.find((candidate) => candidate.id === itemId);
    const ref =
      contextIndex === undefined
        ? item?.images?.[Number(c.req.query("index"))]
        : item?.contextImages?.[Number(contextIndex)]?.image;
    if (ref === undefined || isImageUrl(ref)) return c.text("Not found", 404);
    let served: Response | null;
    if (mediaKindOf(ref) === "image") served = await servePicture(threadId, ref);
    else if (c.req.query("still") === "1") served = await serveStill(threadId, ref);
    else served = await serveMedia(threadId, ref, c.req.header("range"));
    return served ?? c.text("Not found", 404);
  });

  return {
    /**
     * Which of these files can't be read, how large the pictures and stills are, and how
     * long the recordings.
     */
    async check(threadId: string, paths: readonly string[]) {
      const unreadable: string[] = [];
      const sizes = new Map<string, PictureSize | null>();
      const seconds = new Map<string, number | null>();
      for (const path of paths) {
        const kind = mediaKindOf(path);
        if (kind === "image") {
          const image = await readPicture(threadId, path).catch(() => null);
          if (image === null) unreadable.push(path);
          else sizes.set(path, pictureSize(image.bytes));
          continue;
        }
        const found = await findMedia(threadId, path).catch(() => null);
        if (found === null) unreadable.push(path);
        else if (kind === "film") {
          const still = await readStill(found.hostId, path);
          sizes.set(path, still && pictureSize(still));
        } else if (kind === "recording") {
          seconds.set(path, await readSeconds(found.hostId, path));
        }
      }
      return { unreadable, sizes, seconds };
    },
  };
}
