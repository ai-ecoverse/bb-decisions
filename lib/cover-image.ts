// Shrinks one picture to a small JPEG, in plain JavaScript. What it can't read goes to
// a tool of the machine, if there is one. Host only.
import jpeg from "jpeg-js";
import { PNG } from "pngjs";
import { convertWithTool, ToolTimeout } from "./cover-tools.ts";
import { COPY_SIDE, TILE_SIDES, type CopyUse, type PictureCopy } from "./covers-contract.ts";
import { dominantHue, isFlat, type Pixels } from "./oklch.ts";

export const MAX_FILE_BYTES = 25 * 1_048_576;
/** Refused before unpacking: a small file can unpack to gigabytes. */
const MAX_MEGAPIXELS = 50;
/** Above this a tool has to do it, as JavaScript takes too much memory. */
const MAX_OWN_MEGAPIXELS = 26;
const MAX_MEMORY_MB = 512;
const MIN_SIDES = {
  cover: { short: 200, long: 500 },
  tile: { short: 200, long: 500 },
  icon: { short: 32, long: 32 },
} as const;
const QUALITY = 80;

export type PictureType = "jpeg" | "png" | "svg" | "other";

/** What a file is by its first bytes, whatever its name says; null if no picture. */
export function pictureType(bytes: Buffer): PictureType | null {
  if (bytes.length < 16) return null;
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "jpeg";
  if (bytes.readUInt32BE(0) === 0x89504e47 && bytes.readUInt32BE(4) === 0x0d0a1a0a) return "png";
  const start = bytes.toString("latin1", 0, 12);
  if (start.startsWith("GIF8")) return "other";
  if (start.startsWith("RIFF") && start.endsWith("WEBP")) return "other";
  if (/^ftyp(?:avif|heic|heix|mif1|msf1)/u.test(start.slice(4))) return "other";
  const text = bytes.toString("utf8", 0, 1024).trimStart();
  return /^(?:<\?xml[^>]*>\s*|<!--[\s\S]*?-->\s*|<!DOCTYPE[^>]*>\s*)*<svg[\s>]/iu.test(text)
    ? "svg"
    : null;
}

/** The size of a GIF, WebP, HEIC or AVIF. */
function otherSize(bytes: Buffer): { width: number; height: number } | null {
  if (bytes.length < 32) return null;
  if (bytes.toString("latin1", 0, 3) === "GIF") {
    return { width: bytes.readUInt16LE(6), height: bytes.readUInt16LE(8) };
  }
  const part = bytes.toString("latin1", 12, 16);
  if (bytes.toString("latin1", 0, 4) === "RIFF") {
    if (part === "VP8X") {
      return { width: 1 + bytes.readUIntLE(24, 3), height: 1 + bytes.readUIntLE(27, 3) };
    }
    if (part === "VP8L") {
      const both = bytes.readUInt32LE(21);
      return { width: 1 + (both & 0x3fff), height: 1 + ((both >>> 14) & 0x3fff) };
    }
    if (part !== "VP8 ") return null;
    return { width: bytes.readUInt16LE(26) & 0x3fff, height: bytes.readUInt16LE(28) & 0x3fff };
  }
  // The largest of the sizes it lists: the whole picture's, not a tile's or a preview's.
  let size: { width: number; height: number } | null = null;
  const head = bytes.subarray(0, 65_536);
  for (let at = head.indexOf("ispe"); at >= 0; at = head.indexOf("ispe", at + 4)) {
    if (at + 16 > head.length) break;
    const [width, height] = [head.readUInt32BE(at + 8), head.readUInt32BE(at + 12)];
    if (size === null || width * height > size.width * size.height) size = { width, height };
  }
  return size;
}

/** Width and height as the file's own header has them. */
export function headerSize(
  bytes: Buffer,
  type: PictureType,
): { width: number; height: number } | null {
  if (type === "png") {
    return bytes.length < 24
      ? null
      : { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
  }
  if (type === "other") return otherSize(bytes);
  if (type !== "jpeg") return null;
  for (let at = 2; at + 9 < bytes.length;) {
    if (bytes[at] !== 0xff) return null;
    const marker = bytes[at + 1]!;
    if (marker === 0xff) {
      at += 1;
      continue;
    }
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
      return { height: bytes.readUInt16BE(at + 5), width: bytes.readUInt16BE(at + 7) };
    }
    at += 2 + bytes.readUInt16BE(at + 2);
  }
  return null;
}

/** How a camera held the picture, 1 to 8, from its EXIF data. */
export function orientationOf(exif: Uint8Array | undefined): number {
  if (exif === undefined) return 1;
  const bytes = Buffer.from(exif.buffer, exif.byteOffset, exif.byteLength);
  const start = bytes.toString("latin1", 0, 4) === "Exif" ? 6 : 0;
  if (bytes.length < start + 10) return 1;
  const little = bytes.toString("latin1", start, start + 2) === "II";
  const short = (at: number) => (little ? bytes.readUInt16LE(at) : bytes.readUInt16BE(at));
  const long = (at: number) => (little ? bytes.readUInt32LE(at) : bytes.readUInt32BE(at));
  const directory = start + long(start + 4);
  if (directory + 2 > bytes.length) return 1;
  for (let index = 0; index < short(directory); index++) {
    const entry = directory + 2 + index * 12;
    if (entry + 12 > bytes.length) return 1;
    if (short(entry) !== 0x0112) continue;
    const value = short(entry + 8);
    return value >= 1 && value <= 8 ? value : 1;
  }
  return 1;
}

type Ground = readonly [red: number, green: number, blue: number];
const WHITE: Ground = [255, 255, 255];
const DARK: Ground = [36, 41, 47];
/** So many pixels say enough about a whole picture. */
const SAMPLES = 100_000;

/** What a see-through picture shows best on: white, unless it's mostly drawn in white. */
export function groundFor({ width, height, data }: Pixels): Ground {
  const step = Math.max(1, Math.floor((width * height) / SAMPLES));
  let [ink, light, dark] = [0, 0, 0];
  for (let at = 0; at < width * height * 4; at += 4 * step) {
    const alpha = data[at + 3]! / 255;
    const shade = (0.299 * data[at]! + 0.587 * data[at + 1]! + 0.114 * data[at + 2]!) / 255;
    ink += alpha;
    if (shade > 0.85) light += alpha;
    if (shade < 0.25) dark += alpha;
  }
  return light > dark && light > 0.3 * ink ? DARK : WHITE;
}

/** Makes a picture smaller, each new pixel the mean of those it stands for. */
export function shrink(from: Pixels, side: number, ground: Ground = WHITE): Pixels {
  const scale = Math.min(1, side / Math.max(from.width, from.height));
  const width = Math.max(1, Math.round(from.width * scale));
  const height = Math.max(1, Math.round(from.height * scale));
  const data = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++) {
    const top = Math.floor((y * from.height) / height);
    const bottom = Math.max(top + 1, Math.floor(((y + 1) * from.height) / height));
    for (let x = 0; x < width; x++) {
      const left = Math.floor((x * from.width) / width);
      const right = Math.max(left + 1, Math.floor(((x + 1) * from.width) / width));
      let [red, green, blue] = [0, 0, 0];
      for (let row = top; row < bottom; row++) {
        for (let column = left; column < right; column++) {
          const at = (row * from.width + column) * 4;
          const alpha = from.data[at + 3]! / 255;
          red += from.data[at]! * alpha + ground[0] * (1 - alpha);
          green += from.data[at + 1]! * alpha + ground[1] * (1 - alpha);
          blue += from.data[at + 2]! * alpha + ground[2] * (1 - alpha);
        }
      }
      const count = (bottom - top) * (right - left);
      const to = (y * width + x) * 4;
      data[to] = Math.round(red / count);
      data[to + 1] = Math.round(green / count);
      data[to + 2] = Math.round(blue / count);
      data[to + 3] = 255;
    }
  }
  return { width, height, data };
}

/** Turns a picture the way its camera was held. */
export function upright(from: Pixels, orientation: number): Pixels {
  if (orientation === 1) return from;
  const isTurned = orientation >= 5;
  const width = isTurned ? from.height : from.width;
  const height = isTurned ? from.width : from.height;
  const data = new Uint8Array(from.data.length);
  const flipsX = [2, 3, 7, 8].includes(orientation);
  const flipsY = [3, 4, 6, 7].includes(orientation);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const column = isTurned ? y : x;
      const row = isTurned ? x : y;
      const at =
        ((flipsY ? from.height - 1 - row : row) * from.width +
          (flipsX ? from.width - 1 - column : column)) *
        4;
      data.set(from.data.subarray(at, at + 4), (y * width + x) * 4);
    }
  }
  return { width, height, data };
}

/**
 * Whether pngjs unpacks no more of a PNG than its header says: not if it is
 * interlaced, and not if a second header follows the one that was checked.
 */
export function isPlainPng(bytes: Buffer): boolean {
  if (bytes.length < 33 || bytes[28] !== 0) return false;
  for (let at = 8, chunk = 0; at + 8 <= bytes.length; chunk++) {
    const name = bytes.toString("latin1", at + 4, at + 8);
    if ((name === "IHDR") !== (chunk === 0)) return false;
    if (name === "IEND") return true;
    at += 12 + bytes.readUInt32BE(at);
  }
  return true;
}

function unpack(bytes: Buffer, type: PictureType): Pixels | null {
  try {
    if (type === "png") {
      if (!isPlainPng(bytes)) return null;
      const { width, height, data } = PNG.sync.read(bytes, { checkCRC: false });
      return { width, height, data };
    }
    if (type !== "jpeg") return null;
    const picture = jpeg.decode(bytes, {
      useTArray: true,
      formatAsRGBA: true,
      tolerantDecoding: true,
      maxResolutionInMP: MAX_OWN_MEGAPIXELS,
      maxMemoryUsageInMB: MAX_MEMORY_MB,
    });
    const orientation = orientationOf((picture as { exifBuffer?: Uint8Array }).exifBuffer);
    return orientation === 1 ? picture : upright(shrink(picture, 2 * COPY_SIDE), orientation);
  } catch {
    return null;
  }
}

const isLargeEnough = (width: number, height: number, use: CopyUse) =>
  Math.min(width, height) >= MIN_SIDES[use].short && Math.max(width, height) >= MIN_SIDES[use].long;

function copyOf(pixels: Pixels, use: CopyUse): Pixels {
  if (use === "cover") return shrink(pixels, COPY_SIDE);
  const [short, long] = [pixels.width, pixels.height].sort((one, other) => one - other);
  const side = Math.min(TILE_SIDES.long, Math.round((TILE_SIDES.short * long!) / short!));
  return shrink(pixels, side, groundFor(pixels));
}

/**
 * A small copy of a picture, or null for what is none, or too small for a cover.
 * Throws when a tool took too long, which says nothing about the picture.
 */
export async function copyPicture(
  bytes: Buffer,
  tools: { tempDir: string; signal: AbortSignal },
  use: CopyUse = "cover",
): Promise<PictureCopy | null> {
  const type = bytes.length > MAX_FILE_BYTES ? null : pictureType(bytes);
  if (type === null) return null;
  const size = headerSize(bytes, type);
  if (type !== "svg") {
    if (size === null || !isLargeEnough(size.width, size.height, use)) return null;
    if (size.width * size.height > MAX_MEGAPIXELS * 1_000_000) return null;
  }
  const isOwn = size !== null && size.width * size.height <= MAX_OWN_MEGAPIXELS * 1_000_000;
  let pixels = isOwn ? unpack(bytes, type) : null;
  if (pixels === null) {
    const png = await convertWithTool(bytes, type, tools).catch((error: unknown) => {
      if (error instanceof ToolTimeout) throw error;
      return null;
    });
    const made = png && headerSize(png, "png");
    if (!made || made.width * made.height > MAX_MEGAPIXELS * 1_000_000) return null;
    pixels = unpack(png, "png");
  }
  // A drawing has any size it is asked for, so only its shape can speak against it.
  if (pixels === null || !isLargeEnough(pixels.width, pixels.height, use)) return null;
  const copy = copyOf(pixels, use);
  const isSideways = size !== null && size.width > size.height !== pixels.width > pixels.height;
  return {
    jpeg: jpeg
      .encode({ width: copy.width, height: copy.height, data: copy.data }, QUALITY)
      .data.toString("base64"),
    width: copy.width,
    height: copy.height,
    fullWidth: (isSideways ? size?.height : size?.width) ?? pixels.width,
    fullHeight: (isSideways ? size?.width : size?.height) ?? pixels.height,
    hue: dominantHue(copy),
    isFlat: isFlat(copy),
  };
}
