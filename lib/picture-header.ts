// What a picture is and how large, by the first bytes of its file, without unpacking it.

export interface PictureSize {
  width: number;
  height: number;
}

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
function otherSize(bytes: Buffer): PictureSize | null {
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
  let size: PictureSize | null = null;
  const head = bytes.subarray(0, 65_536);
  for (let at = head.indexOf("ispe"); at >= 0; at = head.indexOf("ispe", at + 4)) {
    if (at + 16 > head.length) break;
    const [width, height] = [head.readUInt32BE(at + 8), head.readUInt32BE(at + 12)];
    if (size === null || width * height > size.width * size.height) size = { width, height };
  }
  return size;
}

/** Width and height as the file's own header has them. */
export function headerSize(bytes: Buffer, type: PictureType): PictureSize | null {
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

/** The size of a picture whatever its type, or null where its header doesn't say, as in an SVG. */
export function pictureSize(bytes: Buffer): PictureSize | null {
  const type = pictureType(bytes);
  const size = type === null ? null : headerSize(bytes, type);
  return size !== null && size.width > 0 && size.height > 0 ? size : null;
}
