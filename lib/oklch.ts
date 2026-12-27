// The little of OKLCH that covers need: a colour's hue and how colourful it is.
const linear = (value: number) =>
  value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;

/** Lightness, a and b of an sRGB colour, each channel from 0 to 1. */
export function oklab(red: number, green: number, blue: number): [number, number, number] {
  const r = linear(red);
  const g = linear(green);
  const b = linear(blue);
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  ];
}

export const wrapHue = (degrees: number) => ((Math.round(degrees) % 360) + 360) % 360;

/** The hue of a and b, in whole degrees. */
export const hueOf = (a: number, b: number) => wrapHue((Math.atan2(b, a) * 180) / Math.PI);

/** How far apart two hues are, at most 180. */
export function hueDistance(one: number, other: number): number {
  const apart = Math.abs(wrapHue(one) - wrapHue(other));
  return Math.min(apart, 360 - apart);
}

const SAMPLES = 48;
const BINS = 36;
/** Below this a pixel counts as grey. */
const GREY = 0.025;
/** The share of colourful pixels a picture needs for a colour of its own. */
const LEAST = 0.012;

export interface Pixels {
  width: number;
  height: number;
  /** Red, green, blue and alpha, a byte each. */
  data: Uint8Array;
}

/**
 * The hue that covers most of a picture, weighted by how colourful it is; null for
 * one that is as good as grey.
 */
export function dominantHue({ width, height, data }: Pixels): number | null {
  const weight = Array.from({ length: BINS }, () => 0);
  const sumA = Array.from({ length: BINS }, () => 0);
  const sumB = Array.from({ length: BINS }, () => 0);
  let total = 0;
  for (let row = 0; row < SAMPLES; row++) {
    for (let column = 0; column < SAMPLES; column++) {
      const x = Math.min(width - 1, Math.floor(((column + 0.5) * width) / SAMPLES));
      const y = Math.min(height - 1, Math.floor(((row + 0.5) * height) / SAMPLES));
      const at = (y * width + x) * 4;
      const [light, a, b] = oklab(data[at]! / 255, data[at + 1]! / 255, data[at + 2]! / 255);
      const chroma = Math.hypot(a, b);
      if (chroma < GREY || light < 0.12 || light > 0.97) continue;
      const bin = Math.floor(hueOf(a, b) / (360 / BINS)) % BINS;
      const share = Math.min(chroma, 0.16);
      weight[bin]! += share;
      sumA[bin]! += a * share;
      sumB[bin]! += b * share;
      total += share;
    }
  }
  if (total < SAMPLES * SAMPLES * LEAST) return null;
  const near = (bin: number) => [(bin + BINS - 1) % BINS, bin, (bin + 1) % BINS];
  const around = weight.map((own, bin) => {
    const [before, , after] = near(bin);
    return own + 0.6 * (weight[before!]! + weight[after!]!);
  });
  const best = near(around.indexOf(Math.max(...around)));
  return hueOf(
    best.reduce((sum, bin) => sum + sumA[bin]!, 0),
    best.reduce((sum, bin) => sum + sumB[bin]!, 0),
  );
}

/** Whether a few even colours fill most of a picture, as in a screenshot. */
export function isFlat({ width, height, data }: Pixels): boolean {
  const counts = new Map<number, number>();
  for (let row = 0; row < SAMPLES; row++) {
    for (let column = 0; column < SAMPLES; column++) {
      const x = Math.min(width - 1, Math.floor(((column + 0.5) * width) / SAMPLES));
      const y = Math.min(height - 1, Math.floor(((row + 0.5) * height) / SAMPLES));
      const at = (y * width + x) * 4;
      const colour = ((data[at]! >> 3) << 10) | ((data[at + 1]! >> 3) << 5) | (data[at + 2]! >> 3);
      counts.set(colour, (counts.get(colour) ?? 0) + 1);
    }
  }
  const most = [...counts.values()].sort((one, other) => other - one).slice(0, 3);
  return most.reduce((sum, count) => sum + count, 0) > SAMPLES * SAMPLES * 0.5;
}
