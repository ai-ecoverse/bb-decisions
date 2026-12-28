// Which pictures a thread's cover shows and which colour it gives the thread. Pure, so
// that the same thread always gets the same cover.
import { z } from "zod";
import { COVER_TILES, type Cover, type PictureOrigin } from "./covers-contract.ts";
import { hueDistance, hueOf, oklab, wrapHue } from "./oklch.ts";

// ── Colour ──────────────────────────────────────────────────────────────────
function fnv(text: string): number {
  let sum = 2_166_136_261;
  for (const character of text) sum = Math.imul(sum ^ character.codePointAt(0)!, 16_777_619) >>> 0;
  return sum;
}

/**
 * The hue a name has by itself, one of twelve. The apps colour the letters that stand
 * for a name the same way, so this must not change.
 */
export function hueOfName(name: string): number {
  const sixth = (fnv(name) % 12) / 2;
  const [high, low] = [0.7, 0.35];
  const middle = high - (high - low) * Math.abs((sixth % 2) - 1);
  const channels = [
    [high, middle, low],
    [middle, high, low],
    [low, high, middle],
    [low, middle, high],
    [middle, low, high],
    [high, low, middle],
  ][Math.floor(sixth) % 6]! as [number, number, number];
  const [, a, b] = oklab(...channels);
  return hueOf(a, b);
}

const SHIFTS = [-30, -15, 0, 15, 30];
/** Moves the hue that threads of one project share, so they can be told apart. */
export const hueWithin = (hue: number, threadId: string) =>
  wrapHue(hue + SHIFTS[fnv(threadId) % SHIFTS.length]!);

/** Closer than this, two pinned coordinators look the same. */
export const PINNED_GAP = 30;
/** The wanted hue if it's far enough from the taken ones, else the closest that is. */
export function freeHue(wanted: number, taken: readonly number[]): number {
  const gap = Math.min(PINNED_GAP, Math.floor(360 / (taken.length + 1) / 2));
  for (let away = 0; away <= 180; away++) {
    for (const hue of [wrapHue(wanted + away), wrapHue(wanted - away)]) {
      if (taken.every((other) => hueDistance(hue, other) >= gap)) return hue;
    }
  }
  return wrapHue(wanted);
}

// ── Pictures ────────────────────────────────────────────────────────────────
export interface CoverPicture {
  source: string;
  from: PictureOrigin;
  at: number;
  hash: string;
  width: number;
  height: number;
  hue: number | null;
  isFlat: boolean;
}

/** What was sent and what was shown are both what the thread is about by now. */
export const ORIGIN_ORDER: Readonly<Record<PictureOrigin, number>> = {
  hand: 0,
  user: 1,
  shown: 1,
  agent: 2,
  readme: 3,
  repo: 4,
};
const WIDEST = 2.4;

/** Banners and pages of grey text only stand in where there's nothing else. */
export const isPoor = ({
  width,
  height,
  hue,
  isFlat,
}: Pick<CoverPicture, "width" | "height" | "hue" | "isFlat">) =>
  Math.max(width / height, height / width) > WIDEST || (isFlat && hue === null);
const isOfProject = ({ from }: CoverPicture) => from === "readme" || from === "repo";

/** Whether a picture is to be taken anew where it is known already: its file may have changed. */
export function isNewer(
  one: Pick<CoverPicture, "from" | "at">,
  known: Pick<CoverPicture, "from" | "at">,
): boolean {
  const lead = ORIGIN_ORDER[known.from] - ORIGIN_ORDER[one.from];
  return lead > 0 || (lead === 0 && one.at > known.at);
}

/** The best pictures first: of a thread's own the newest, while a project's keep their order. */
export function rankPictures(pictures: readonly CoverPicture[]): CoverPicture[] {
  const place = (picture: CoverPicture): number[] => [
    Number(picture.from !== "hand"),
    Number(isPoor(picture)),
    ORIGIN_ORDER[picture.from],
    isOfProject(picture) ? picture.at : -picture.at,
  ];
  return pictures
    .map((picture) => ({ picture, place: place(picture) }))
    .sort((one, other) => {
      const index = one.place.findIndex((value, at) => value !== other.place[at]);
      return index < 0 ? 0 : one.place[index]! - other.place[index]!;
    })
    .map(({ picture }) => picture);
}

/** What stays with a thread: the picture its colour came from, and the colour. */
export interface Settled {
  source: string | null;
  hue: number;
  from: "picture" | "project" | "name";
}

const WORTH = { name: 0, project: 1, picture: 2 } as const;

/**
 * The tiles and the colour. The tiles go along with the thread, the newest in front.
 * The colour stays what the first one gave it: only a picture of the thread's own takes
 * the place of its project's, and one chosen by hand any other's. `nameHue` is for a
 * thread without a colourful picture.
 */
export function settleCover(
  known: Settled | null,
  own: readonly CoverPicture[],
  project: readonly CoverPicture[],
  {
    nameHue,
    threadId,
    isCoordinator,
  }: { nameHue: number; threadId: string; isCoordinator: boolean },
): { tiles: CoverPicture[]; settled: Settled } {
  const seen = new Set<string>();
  const ranked = rankPictures([...own, ...project]).filter(
    ({ hash }) => !seen.has(hash) && seen.add(hash),
  );
  const best = ranked[0];
  const from = best === undefined ? "name" : isOfProject(best) ? "project" : "picture";
  if (best === undefined) {
    return { tiles: [], settled: known ?? { source: null, hue: nameHue, from } };
  }
  const tiles = ranked.slice(0, COVER_TILES);
  if (known !== null && best.from !== "hand" && WORTH[known.from] >= WORTH[from]) {
    return { tiles, settled: known };
  }
  const coloured = tiles.find(({ hue }) => hue !== null);
  let hue = nameHue;
  if (coloured !== undefined) {
    const isShared = isOfProject(coloured) && !isCoordinator;
    hue = isShared ? hueWithin(coloured.hue!, threadId) : coloured.hue!;
  }
  return { tiles, settled: { source: best.source, hue, from } };
}

// ── When a thread worked ────────────────────────────────────────────────────
export type Turns = NonNullable<Cover["turns"]>;
export const turnsSchema = z.object({
  from: z.number(),
  step: z.number().positive(),
  counts: z.array(z.number()),
});
const MOST_STEPS = 32;
const FIRST_STEP = 60_000;

/** Counts turns by time, in steps that double as the thread gets older. */
export function addTurns(turns: Turns | null, times: readonly number[]): Turns | null {
  let next = turns;
  for (const time of times) {
    if (next === null) {
      next = { from: time, step: FIRST_STEP, counts: [1] };
      continue;
    }
    let { step, counts } = next;
    const since = Math.max(0, time - next.from);
    counts = [...counts];
    while (Math.floor(since / step) >= MOST_STEPS) {
      step *= 2;
      counts = Array.from(
        { length: Math.ceil(counts.length / 2) },
        (_, index) => counts[2 * index]! + (counts[2 * index + 1] ?? 0),
      );
    }
    const index = Math.floor(since / step);
    while (counts.length <= index) counts.push(0);
    counts[index]! += 1;
    next = { from: next.from, step, counts };
  }
  return next;
}

// ── Where pictures are named ────────────────────────────────────────────────
export interface FoundPicture {
  source: string;
  from: "user" | "shown" | "agent";
  at: number;
}

/** A file in bb's store of a project, which has a place only there. */
const ATTACHMENT = "attachment:";
export const attachmentSource = (projectId: string, path: string) =>
  `${ATTACHMENT}${projectId}/${path}`;
export function readAttachment(source: string): { projectId: string; path: string } | null {
  if (!source.startsWith(ATTACHMENT)) return null;
  const [projectId, ...path] = source.slice(ATTACHMENT.length).split("/");
  return { projectId: projectId!, path: path.join("/") };
}
const isPlace = (path: string) => /^(?:[/~]|[A-Za-z]:[\\/])/u.test(path);

const requestSchema = z.object({
  initiator: z.string().optional(),
  input: z.array(z.unknown()),
});
const localImageSchema = z.object({
  type: z.literal("localImage"),
  path: z.string().min(1).max(4096),
  sourceProjectId: z.string().optional(),
});

/** The pictures that went along with a message. */
export function requestPictures(data: unknown, projectId: string, at: number): FoundPicture[] {
  const request = requestSchema.safeParse(data).data;
  return (request?.input ?? []).flatMap((part) => {
    const image = localImageSchema.safeParse(part).data;
    if (image === undefined) return [];
    const source = isPlace(image.path)
      ? image.path
      : attachmentSource(image.sourceProjectId ?? projectId, image.path);
    return [{ source, from: request?.initiator === "user" ? "user" : "agent", at }];
  });
}

/** Limited in all it repeats: it runs on the server, over whatever an agent wrote. */
const IN_TEXT = /!\[[^[\]]{0,500}\]\(\s{0,20}<?(\/[^()>\s]{1,2000})(?=[)>\s])>?[^)]{0,500}\)/gu;
const rowSchema = z.object({
  kind: z.string(),
  role: z.string().optional(),
  text: z.string().optional(),
  workKind: z.string().optional(),
  path: z.string().nullable().optional(),
  startedAt: z.number().optional(),
  children: z.array(z.unknown()).nullable().optional(),
});

/** The pictures an agent showed in an answer, looked at or made. */
export function timelinePictures(rows: readonly unknown[]): FoundPicture[] {
  return rows.flatMap((candidate): FoundPicture[] => {
    const row = rowSchema.safeParse(candidate).data;
    if (row === undefined) return [];
    const at = row.startedAt ?? 0;
    if (row.kind === "turn") return timelinePictures(row.children ?? []);
    if (row.kind === "conversation") {
      if (row.role !== "assistant") return [];
      return [...(row.text ?? "").matchAll(IN_TEXT)].map(([, source]) => ({
        source: source!,
        from: "shown",
        at,
      }));
    }
    const isPicture = row.workKind === "image-view" || row.workKind === "image-generation";
    return isPicture && row.path && isPlace(row.path)
      ? [{ source: row.path, from: "agent", at }]
      : [];
  });
}
