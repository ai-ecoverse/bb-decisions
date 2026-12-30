/**
 * The devices a loose end can be done on, such as a check that needs an iPhone. A loose
 * end without any can be done everywhere. They say where it is shown, never which one it
 * is: its words alone do that.
 */
import { z } from "zod";

export const deviceSchema = z.enum(["iphone", "ipad", "mac", "vision", "watch", "car"]);
export type Device = z.output<typeof deviceSchema>;

const NAMES: Readonly<Record<Device, string>> = {
  iphone: "iPhone",
  ipad: "iPad",
  mac: "Mac",
  vision: "Vision Pro",
  watch: "Watch",
  car: "car",
};

/** Each once, in one order. */
export const sortedDevices = (devices: readonly Device[]): Device[] =>
  deviceSchema.options.filter((device) => devices.includes(device));

const oneOf = new Intl.ListFormat("en", { type: "disjunction" });

/** "iPhone or iPad": one of them is enough. */
export const deviceNames = (devices: readonly Device[]): string =>
  oneOf.format(devices.map((device) => NAMES[device]));

const OPENING = /^on\s+(?:your|the)\s+(mac|iphone|ipad|(?:apple\s+)?(?:vision\s+pro|watch)),\s*/i;
/** The list of devices goes on: "On your Mac, iPhone and iPad, …", "On your Mac, or …". */
const GOES_ON =
  /^(?:&|(?:and|or)\b|(?:on\s+)?(?:(?:your|the|an?)\s+)?(?:apple\s+)?(?:mac(?:book)?|iphone|ipad|vision\s+pro|watch|phone|tablet|laptop|pc|car)s?\s*(?:,|&|(?:and|or)\b))/i;

/**
 * The device a text clearly begins with, as in "On your Mac, …" and "On the iPhone, …".
 * Nothing else is taken for one: a wrong guess would hide something from the user.
 */
export function openingDevice(text: string): Device | null {
  const match = OPENING.exec(text);
  if (match === null || GOES_ON.test(text.slice(match[0].length))) return null;
  const name = match[1]!.toLowerCase();
  return deviceSchema.options.find((device) => name.includes(device)) ?? null;
}

/** The device a page is open on, or null for one that a browser doesn't tell. */
export function deviceOf({
  userAgent,
  maxTouchPoints,
}: Pick<Navigator, "userAgent" | "maxTouchPoints">): Device | null {
  if (/\biPad\b/.test(userAgent)) return "ipad";
  if (/\biPhone\b/.test(userAgent)) return "iphone";
  if (!/\bMacintosh\b/.test(userAgent)) return null;
  // An iPad says it is a Mac, but no Mac has a touch screen.
  return maxTouchPoints > 1 ? "ipad" : "mac";
}

/** What goes along with a device, so that what is for it is for that device too. */
const GOES_WITH: Readonly<Partial<Record<Device, readonly Device[]>>> = {
  iphone: ["watch", "car"],
};

/**
 * Whether an item is for the device it is shown on. Every list and count goes by this one
 * rule, which DoubbleVision has too: the watch and the car go with the iPhone, but what is
 * for the iPhone isn't for them.
 */
export function isForDevice(
  { devices }: { devices?: readonly Device[] | undefined },
  device: Device | null,
): boolean {
  if (!devices?.length) return true;
  if (device === null) return false;
  return [device, ...(GOES_WITH[device] ?? [])].some((one) => devices.includes(one));
}
