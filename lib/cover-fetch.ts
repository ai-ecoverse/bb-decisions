// Loads a picture that a readme names by its web address. Only over HTTPS, only from
// public addresses, checked as the connection is made and again after each redirect.
import { lookup } from "node:dns";
import { Agent, get } from "node:https";
import { BlockList, isIP, type LookupFunction } from "node:net";

const MAX_REDIRECTS = 3;
const TIMEOUT_MS = 10_000;
const MAX_BYTES = 10 * 1_048_576;
/** GitHub gives some previews no better type; what they are is checked by their bytes. */
const PICTURE_TYPE = /^(?:image\/|(?:binary|application)\/octet-stream)/iu;

const blocked = new BlockList();
for (const [address, bits] of [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.0.2.0", 24],
  ["192.88.99.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["198.51.100.0", 24],
  ["203.0.113.0", 24],
  ["224.0.0.0", 3],
] as const) {
  blocked.addSubnet(address, bits, "ipv4");
}
const open6 = new BlockList();
open6.addSubnet("2000::", 3, "ipv6");
for (const [address, bits] of [
  ["2001::", 23],
  ["2001:db8::", 32],
  ["2002::", 16],
  ["3fff::", 20],
] as const) {
  blocked.addSubnet(address, bits, "ipv6");
}

/** Whether an address is out on the internet, not here or in a private network. */
export function isPublicAddress(address: string): boolean {
  const family = isIP(address);
  if (family === 4) return !blocked.check(address, "ipv4");
  return family === 6 && open6.check(address, "ipv6") && !blocked.check(address, "ipv6");
}

/** Looks a name up and refuses it if any of its addresses isn't public. */
const publicLookup: LookupFunction = (hostname, options, callback) => {
  lookup(hostname, { ...options, all: true }, (error, addresses) => {
    if (error) return callback(error, "", 0);
    const first = addresses[0];
    if (first === undefined || !addresses.every(({ address }) => isPublicAddress(address))) {
      return callback(new Error("Not a public address."), "", 0);
    }
    if (options.all) return callback(null, addresses);
    callback(null, first.address, first.family);
  });
};

/** The address if it may be asked at all, else null. */
export function publicUrl(address: string, base?: URL): URL | null {
  if (!URL.canParse(address, base)) return null;
  const url = new URL(address, base);
  const host = url.hostname.replace(/^\[|\]$/gu, "");
  if (url.protocol !== "https:" || url.username !== "" || url.password !== "") return null;
  if (url.port !== "") return null;
  // A name is looked up later; an address in its place never is.
  if (isIP(host) !== 0 && !isPublicAddress(host)) return null;
  return url;
}

type Answer = { bytes: Buffer } | { redirect: string } | null;

function ask(url: URL, agent: Agent, signal: AbortSignal): Promise<Answer> {
  return new Promise((resolve) => {
    const request = get(
      url,
      { agent, signal, headers: { accept: "image/*", "user-agent": "bb-decisions" } },
      (response) => {
        const status = response.statusCode ?? 0;
        const { location } = response.headers;
        const finish = (answer: Answer) => {
          resolve(answer);
          response.destroy();
        };
        if (status >= 300 && status < 400 && location !== undefined) {
          return finish({ redirect: location });
        }
        const type = response.headers["content-type"] ?? "";
        const announced = Number(response.headers["content-length"] ?? 0);
        if (status !== 200 || !PICTURE_TYPE.test(type) || announced > MAX_BYTES) {
          return finish(null);
        }
        const chunks: Buffer[] = [];
        let size = 0;
        response.on("data", (chunk: Buffer) => {
          size += chunk.length;
          if (size > MAX_BYTES) finish(null);
          else chunks.push(chunk);
        });
        response.on("end", () => resolve({ bytes: Buffer.concat(chunks) }));
        response.on("error", () => resolve(null));
      },
    );
    request.on("error", () => resolve(null));
  });
}

/** The picture at an address, or null for any reason not to have it. */
export async function fetchPicture(address: string, signal: AbortSignal): Promise<Buffer | null> {
  // An agent of its own: one that goes through a proxy would skip the lookup.
  const agent = new Agent({ lookup: publicLookup, keepAlive: false });
  const limited = AbortSignal.any([signal, AbortSignal.timeout(TIMEOUT_MS)]);
  let url = publicUrl(address);
  try {
    for (let hop = 0; url !== null && hop <= MAX_REDIRECTS; hop++) {
      const answer: Answer = await ask(url, agent, limited);
      if (answer === null) return null;
      if ("bytes" in answer) return answer.bytes;
      url = publicUrl(answer.redirect, url);
    }
    return null;
  } finally {
    agent.destroy();
  }
}
