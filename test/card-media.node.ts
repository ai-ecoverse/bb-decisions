import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, truncate, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { before, describe, it } from "node:test";
import { createFakePluginHost, makeThreadResponse } from "@get-bb/plugin-sdk/testing";
import { byteRange, MAX_MEDIA_BYTES, MEDIA_PART_BYTES, threePath } from "../lib/card-media.ts";
import { filmStill, readMediaPart } from "../lib/card-media-host.ts";
import type { Queue } from "../lib/decisions-contract.ts";
import { pictureSize } from "../lib/picture-header.ts";
import packageJson from "../package.json" with { type: "json" };
import plugin from "../server.ts";

const HOST = "host_studio";
const hasFfmpeg = spawnSync("ffmpeg", ["-version"], { stdio: "ignore" }).status === 0;
const skip = hasFfmpeg ? false : "ffmpeg isn't installed, and it makes the test's film";

const STL = `solid ramp
facet normal 0 0 1
outer loop
vertex 0 0 0
vertex 1 0 0
vertex 0 1 0
endloop
endfacet
endsolid ramp
`;

async function load() {
  const metadata = new Map<string, Record<string, unknown>>();
  const parts: number[] = [];
  const thread = makeThreadResponse({
    id: "garden",
    projectId: "proj_garden",
    parentThreadId: null,
    environmentHostId: HOST,
  } as never);
  const { bb, harness } = createFakePluginHost({
    pluginId: "decisions",
    settings: { agentDecisionCards: true },
    agentSkillIds: ["configure-gtd-naming"],
    experimental_callHostRpc: async ({ hostId, method, input }) => {
      assert.equal(hostId, HOST);
      if (method === "filmStill") {
        return filmStill((input as { path: string }).path, AbortSignal.timeout(20_000));
      }
      assert.equal(method, "readMediaPart");
      const part = input as Parameters<typeof readMediaPart>[0];
      parts.push(part.length);
      return readMediaPart(part);
    },
    sdk: {
      subscribe: () => () => {},
      system: { config: async () => ({ primaryHostId: HOST }) as never },
      projects: {
        list: async () =>
          [{ id: "proj_garden", name: "Garden", kind: "standard", gitRemoteUrl: null }] as never,
      },
      threads: {
        interactions: { list: async () => [] as never },
        list: async ({ archived, offset }) => (archived || (offset ?? 0) > 0 ? [] : [thread]),
        count: async () => ({ total: 0 }),
        promptHistory: async () => [] as never,
        output: async () => ({ output: "Nothing needs you." }),
        experimental_listPluginMetadata: async ({ threadIds }) => ({
          threads: threadIds.map((threadId) => ({
            threadId,
            metadata: (metadata.get(threadId) ?? {}) as never,
          })),
        }),
        updatePluginMetadata: async ({ threadId, set }) => {
          const next = { ...metadata.get(threadId), ...set };
          metadata.set(threadId, next);
          return { metadata: next } as never;
        },
      },
    },
  });
  await plugin(bb);
  const post = (question: Record<string, unknown>) =>
    harness.behavior.callAgentTool(
      "post_decision_card",
      { summary: "s", questions: [{ question: "Right?", options: ["Yes", "No"], ...question }] },
      { threadId: "garden", projectId: "proj_garden" },
    );
  const get = (query: string, range?: string) =>
    harness.behavior.fetchHttp(
      "GET",
      `/decision-image?threadId=garden&itemId=q0&v=1&${query}`,
      range === undefined ? {} : { headers: { range } },
    );
  const entry = async () =>
    ((await harness.behavior.callRpc("listQueue", {})) as Queue).entries.find(
      ({ threadId }) => threadId === "garden",
    )!;
  return { harness, post, get, entry, parts };
}

describe("films and models in a decision card", () => {
  let folder = "";
  let film = "";
  const model = () => join(folder, "ramp.stl");
  before(async () => {
    folder = await mkdtemp(join(tmpdir(), "card-media-"));
    await writeFile(model(), STL);
    if (!hasFfmpeg) return;
    film = join(folder, "gate opens.mp4");
    const made = spawnSync(
      "ffmpeg",
      // prettier-ignore
      ["-loglevel", "error", "-f", "lavfi", "-i", "testsrc=duration=1:size=64x64:rate=10", film],
      { encoding: "utf8" },
    );
    assert.equal(made.status, 0, made.stderr);
  });

  it("shows a film with its still, and serves any part of it", { skip }, async () => {
    const { harness, post, get, entry } = await load();
    try {
      assert.match(JSON.stringify(await post({ contextImages: [film, model()] })), /Posted/);
      assert.deepEqual((await entry()).contextImages, [
        { image: film, kind: "film", size: { width: 64, height: 64 } },
        { image: model(), kind: "model", size: null },
      ]);

      const still = await get("contextIndex=0&still=1");
      assert.equal(still.headers.get("content-type"), "image/jpeg");
      assert.deepEqual(pictureSize(Buffer.from(await still.arrayBuffer())), {
        width: 64,
        height: 64,
      });
      assert.equal((await get("contextIndex=1&still=1")).status, 404);

      const whole = await get("contextIndex=0");
      assert.equal(whole.status, 200);
      assert.equal(whole.headers.get("content-type"), "video/mp4");
      assert.equal(whole.headers.get("accept-ranges"), "bytes");
      const bytes = Buffer.from(await whole.arrayBuffer());
      assert.equal(whole.headers.get("content-length"), String(bytes.length));
      const part = await get("contextIndex=0", "bytes=10-19");
      assert.equal(part.status, 206);
      assert.equal(part.headers.get("content-range"), `bytes 10-19/${bytes.length}`);
      assert.deepEqual(Buffer.from(await part.arrayBuffer()), bytes.subarray(10, 20));
      const beyond = await get("contextIndex=0", `bytes=${bytes.length}-`);
      assert.equal(beyond.status, 416);
    } finally {
      await harness.lifecycle.dispose();
    }
  });

  it("takes them as options too, and says which is which", async () => {
    const { harness, post, get, entry } = await load();
    try {
      const images = [model(), "https://example.com/bridge.mov?take=2"];
      assert.match(JSON.stringify(await post({ images })), /Posted/);
      assert.deepEqual(
        (await entry()).options.map(({ image, kind }) => [image, kind]),
        [
          [images[0], "model"],
          [images[1], "film"],
        ],
      );
      const served = await get("index=0");
      assert.equal(served.headers.get("content-type"), "model/stl");
      assert.equal(await served.text(), STL);
      assert.equal((await get("index=1")).status, 404);
    } finally {
      await harness.lifecycle.dispose();
    }
  });

  it("takes a film of 32 MB in parts, without a still if none can be made", async () => {
    const { harness, post, get, entry, parts } = await load();
    const large = join(folder, "large.mp4");
    await writeFile(large, "");
    await truncate(large, MAX_MEDIA_BYTES);
    try {
      assert.match(JSON.stringify(await post({ contextImages: [large] })), /Posted/);
      assert.deepEqual((await entry()).contextImages, [{ image: large, kind: "film", size: null }]);
      assert.equal((await get("contextIndex=0&still=1")).status, 404);
      parts.length = 0;
      const body = (await get("contextIndex=0")).body!.getReader();
      let size = 0;
      for (let read = await body.read(); !read.done; read = await body.read()) {
        size += read.value.length;
      }
      assert.equal(size, MAX_MEDIA_BYTES);
      assert.equal(Math.max(...parts), MEDIA_PART_BYTES);

      await truncate(large, MAX_MEDIA_BYTES + 1);
      const refused = await post({ contextImages: [large] });
      assert.match(JSON.stringify(refused), /over 32 MB.*large\.mp4/);
    } finally {
      await harness.lifecycle.dispose();
    }
  });

  it("makes no still where ffmpeg is missing", { skip }, async () => {
    const path = process.env.PATH;
    process.env.PATH = folder;
    try {
      assert.equal(await filmStill(film, AbortSignal.timeout(20_000)), null);
    } finally {
      process.env.PATH = path;
    }
  });

  it("serves three.js so that a browser finds each file it imports", async () => {
    const { harness } = await load();
    try {
      const open = ["three.module", "OrbitControls", "RoomEnvironment", "GLTFLoader", "STLLoader"];
      const files = new Set(open.map((name) => `./${name}.js`));
      for (const file of files) {
        const path = threePath(packageJson.dependencies.three, file.slice(2));
        const served = await harness.behavior.fetchHttp("GET", path);
        assert.equal(served.status, 200, file);
        assert.match(served.headers.get("content-type")!, /^text\/javascript/);
        const imports = /^(?:\}|import\b.*|export\b.*)\s*from\s*['"]([^'"]+)['"]/gmu;
        for (const [, name] of (await served.text()).matchAll(imports)) files.add(name!);
      }
      assert.ok(files.has("./three.core.js"));
    } finally {
      await harness.lifecycle.dispose();
    }
  });

  it("reads a range as players write it", () => {
    assert.deepEqual(byteRange("bytes=0-1", 10), { start: 0, end: 1 });
    assert.deepEqual(byteRange("bytes=4-", 10), { start: 4, end: 9 });
    assert.deepEqual(byteRange("bytes=-3", 10), { start: 7, end: 9 });
    assert.deepEqual(byteRange("bytes=8-99", 10), { start: 8, end: 9 });
    assert.equal(byteRange("bytes=10-", 10), "outside");
    for (const whole of [undefined, "bytes=0-1,4-5", "bytes=5-2", "lines=1-2"]) {
      assert.equal(byteRange(whole, 10), null);
    }
  });
});
