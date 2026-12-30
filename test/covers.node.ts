import assert from "node:assert/strict";
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, it } from "node:test";
import { createFakePluginHost, makeThreadResponse } from "@get-bb/plugin-sdk/testing";
import jpeg from "jpeg-js";
import plugin from "../server.ts";
import {
  createCoverStore,
  lastingColourMigrations,
  newestCoversMigrations,
} from "../lib/cover-store.ts";
import type { Cover, PictureCopy } from "../lib/covers-contract.ts";

const HOST = "host_shed";
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const copyOf = (seed: number, extra: Partial<PictureCopy> = {}): PictureCopy => {
  const data = Buffer.alloc(16 * 16 * 4, seed);
  return {
    jpeg: jpeg.encode({ width: 16, height: 16, data }, 80).data.toString("base64"),
    width: 900,
    height: 600,
    fullWidth: 1800,
    fullHeight: 1200,
    hue: seed,
    isFlat: false,
    ...extra,
  };
};

let dispose = async () => {};
afterEach(() => dispose());

async function load() {
  const threads = new Map<string, ReturnType<typeof makeThreadResponse>>();
  const requests = new Map<string, Array<{ seq: number; createdAt: number; data: unknown }>>();
  const answers = new Map<string, unknown[]>();
  const metadata = new Map<string, Record<string, unknown>>();
  const files = new Map<string, PictureCopy>();
  const asked: string[] = [];
  const state = {
    isHostUp: true,
    failures: 0,
    readme: null as PictureCopy | null,
    languages: {} as Record<string, number>,
  };
  const add = (id: string, extra: Record<string, unknown> = {}) => {
    threads.set(
      id,
      makeThreadResponse({
        id,
        projectId: "proj_garden",
        title: `Title of ${id}`,
        createdAt: 1_000,
        latestAttentionAt: 2_000,
        ...extra,
      } as never),
    );
  };
  const { bb, harness } = createFakePluginHost({
    pluginId: "decisions",
    agentSkillIds: ["configure-gtd-naming"],
    experimental_callHostRpc: async ({ method, input }: { method: string; input: unknown }) => {
      const { path, data } = input as { path?: string; data?: string };
      if (method === "projectLanguages") {
        return { commit: "commit-1", counts: state.languages };
      }
      if (method === "projectPictures") {
        const pictures =
          state.readme === null
            ? []
            : [{ source: "docs/beds.png", from: "readme", copy: state.readme }];
        return { key: "commit-1", pictures };
      }
      const name = path ?? Buffer.from(data!, "base64").toString();
      asked.push(name);
      if (state.failures > 0) {
        state.failures -= 1;
        throw new Error("The worker took too long.");
      }
      const copy = files.get(name);
      return copy ? { state: "copied", copy } : { state: "gone" };
    },
    sdk: {
      subscribe: () => () => {},
      plugins: { list: async () => ({ plugins: [] }) as never },
      hosts: {
        list: async () =>
          [{ id: HOST, status: state.isHostUp ? "connected" : "disconnected" }] as never,
      },
      projects: {
        list: async () =>
          [
            {
              id: "proj_garden",
              name: "Garden",
              kind: "standard",
              gitRemoteUrl: null,
              sources: [{ hostId: HOST, path: "/garden", isDefault: true }],
            },
            { id: "proj_own", name: "Personal", kind: "personal", gitRemoteUrl: null, sources: [] },
          ] as never,
        attachments: {
          read: async ({ path }: { path: string }) => {
            if (!files.has(path)) throw new Error("404");
            return { bytes: Buffer.from(path), mimeType: "image/png", sizeBytes: path.length };
          },
        },
      },
      threads: {
        list: async (query: { threadIds?: string[]; archived?: boolean; offset?: number } = {}) =>
          (query.offset ?? 0) > 0
            ? []
            : [...threads.values()].filter(
                (thread) =>
                  (query.threadIds?.includes(thread.id) ?? true) &&
                  (query.archived === undefined || query.archived === (thread.archivedAt !== null)),
              ),
        count: async () => ({ total: 0 }) as never,
        promptHistory: async () => [] as never,
        output: async () => ({ output: null }) as never,
        experimental_listPluginMetadata: async ({ threadIds }: { threadIds: string[] }) =>
          ({
            threads: threadIds.map((threadId) => ({
              threadId,
              metadata: metadata.get(threadId) ?? {},
            })),
          }) as never,
        // As bb does it, a finished turn has its rows only on request.
        timeline: async (asked: {
          threadId: string;
          includeNestedRows?: boolean;
          beforeAnchorSeq?: number;
        }) => {
          const all = (answers.get(asked.threadId) ?? []) as Array<{ kind: string; page?: number }>;
          // Rows with a `page` come on their own, the one with the highest number first.
          const pages = all.map(({ page }) => page ?? 0);
          const page = Math.max(
            ...pages.filter((one) => one < (asked.beforeAnchorSeq ?? Infinity)),
          );
          const rows = all.filter((row) => (row.page ?? 0) === page);
          const isLast = pages.every((one) => one >= page);
          return {
            rows: rows.map((row) =>
              row.kind === "turn" && !asked.includeNestedRows
                ? Object.assign({}, row, { children: null })
                : row,
            ),
            timelinePage: { olderCursor: isLast ? null : { anchorSeq: page, anchorId: "turn" } },
          } as never;
        },
        events: {
          list: async ({ threadId, afterSeq }: { threadId: string; afterSeq?: number }) =>
            (requests.get(threadId) ?? []).filter(({ seq }) => seq > (afterSeq ?? 0)) as never,
        },
      },
    },
  } as never);
  dispose = () => harness.lifecycle.dispose();
  await plugin(bb as never);
  const covers = async (threadIds?: string[]) => {
    const input = threadIds === undefined ? {} : { threadIds };
    const { covers: list } = (await harness.callRpc("listCovers", input)) as { covers: Cover[] };
    return new Map(list.map((cover) => [cover.threadId, cover]));
  };
  /** Has the thread's news read, as after a turn. */
  const settle = async (...ids: string[]) => {
    for (const id of ids) {
      const thread = threads.get(id)!;
      Object.assign(thread, { latestAttentionAt: thread.latestAttentionAt + 1_000 });
      await harness.emitThreadEvent("thread.idle", { thread, lastAssistantText: null });
    }
    for (let round = 0; round < 200; round++) {
      const rows = createCoverStore(bb.storage.database(), () => "").rows(ids);
      if (ids.every((id) => rows.get(id)?.readAt === threads.get(id)!.latestAttentionAt)) {
        return covers(ids);
      }
      await pause(20);
    }
    throw new Error("The covers were never read.");
  };
  const user = (threadId: string, seq: number, ...paths: string[]) =>
    requests.set(threadId, [
      ...(requests.get(threadId) ?? []),
      {
        seq,
        createdAt: seq * 60_000,
        data: {
          initiator: "user",
          input: paths.map((path) => ({ type: "localImage", path })),
        },
      },
    ]);
  const shown = (threadId: string, ...paths: string[]) =>
    answers.set(
      threadId,
      paths.map((path, index) => ({
        kind: "conversation",
        role: "assistant",
        text: `![Bed](${path})`,
        startedAt: index,
      })),
    );
  return {
    bb,
    harness,
    threads,
    metadata,
    files,
    asked,
    answers,
    state,
    add,
    covers,
    settle,
    user,
    shown,
  };
}

const until = async (isSo: () => Promise<boolean>) => {
  for (let round = 0; round < 200; round++) {
    if (await isSo()) return;
    await pause(20);
  }
  throw new Error("It never came.");
};

const copies = (bb: { storage: { experimental_directory(): string } }) => {
  const folder = join(bb.storage.experimental_directory(), "covers");
  return existsSync(folder) ? readdirSync(folder) : [];
};

describe("covers", () => {
  it("gives a thread that was never read its name's colour and no pictures", async () => {
    const { add, covers } = await load();
    add("thr_new", { projectId: "proj_own", title: "Kitchen" });
    assert.deepEqual((await covers()).get("thr_new"), {
      threadId: "thr_new",
      hue: 249,
      hueFrom: "name",
      pictures: [],
      total: null,
      turns: null,
      createdAt: 1_000,
      languages: [],
    });
  });

  it("says what a thread changed, or what its project is written in", async () => {
    const { add, answers, covers, harness, settle, state, threads } = await load();
    state.languages = { typescript: 6_200, rust: 2_900, shell: 900, data: 90_000 };
    add("thr_a", { environmentPath: "/work/garden" });
    await harness.emitThreadEvent("thread.created", { thread: threads.get("thr_a")! });
    const project = [
      { name: "typescript", share: 0.6 },
      { name: "rust", share: 0.3 },
    ];
    await until(async () => (await covers()).get("thr_a")!.languages.length > 0);
    assert.deepEqual((await covers()).get("thr_a")!.languages, project);

    let seq = 0;
    const change = (path: string) => ({
      kind: "work",
      workKind: "file-change",
      sourceSeqEnd: ++seq,
      change: { path },
    });
    const first = ["a.swift", "b.swift", "c.swift", "/work/garden/README.md"].map(change);
    answers.set("thr_a", [{ kind: "turn", children: first }]);
    assert.deepEqual((await settle("thr_a")).get("thr_a")!.languages, project, "Four are too few");
    // The same rows come again with the new ones, and notes elsewhere don't count.
    const next = ["d.swift", "/tmp/notes.md", "/work/garden-2/plan.md"].map(change);
    answers.set("thr_a", [{ kind: "turn", children: [...first, ...next] }]);
    assert.deepEqual((await settle("thr_a")).get("thr_a")!.languages, [
      { name: "swift", share: 0.8 },
      { name: "text", share: 0.2 },
    ]);
    // While nobody read, more than one page came. `page` is the first event on it.
    const page = (count: number) => {
      const start = seq + 1;
      return { kind: "turn", page: start, children: Array(count).fill("e.lua").map(change) };
    };
    const seen = { kind: "turn", page: 1, children: [...first, ...next] };
    answers.set("thr_a", [seen, page(10), page(5)]);
    assert.deepEqual((await settle("thr_a")).get("thr_a")!.languages, [
      { name: "lua", share: 0.8 },
      { name: "swift", share: 0.2 },
    ]);
  });

  it("copies what the user sent and what the agent showed, and serves it", async () => {
    const { add, files, user, shown, settle, harness } = await load();
    add("thr_a");
    files.set("rose.png", copyOf(40)).set("/tmp/plan.png", copyOf(90));
    user("thr_a", 1, "rose.png");
    shown("thr_a", "/tmp/plan.png", "/tmp/gone.png");
    const cover = (await settle("thr_a")).get("thr_a")!;
    assert.deepEqual([cover.hue, cover.hueFrom, cover.total], [51, "name", 3]);
    assert.deepEqual(
      cover.pictures.map(({ from }) => from),
      ["user", "shown"],
    );
    assert.deepEqual(cover.turns, { from: 60_000, step: 60_000, counts: [1] });
    const { picturePath } = (await harness.callRpc("listCovers", {})) as { picturePath: string };
    assert.equal(picturePath, "/api/v1/plugins/decisions/http/cover-picture?hash=");
    const got = await harness.fetchHttp("GET", `/cover-picture?hash=${cover.pictures[0]!.hash}`);
    assert.equal(got.status, 200);
    assert.equal(got.headers.get("content-type"), "image/jpeg");
    assert.match(got.headers.get("cache-control")!, /immutable/u);
    for (const hash of ["", "../../data.db", "0".repeat(24)]) {
      const none = await harness.fetchHttp(
        "GET",
        `/cover-picture?hash=${encodeURIComponent(hash)}`,
      );
      assert.equal(none.status, 404);
    }
  });

  it("puts a new picture first, keeps the colour, and asks for no picture twice", async () => {
    const { add, files, user, shown, settle, asked } = await load();
    add("thr_a");
    files.set("/tmp/one.png", copyOf(40)).set("two.png", copyOf(200));
    shown("thr_a", "/tmp/one.png");
    const first = (await settle("thr_a")).get("thr_a")!;
    user("thr_a", 5, "two.png");
    const next = (await settle("thr_a")).get("thr_a")!;
    assert.equal(next.hue, first.hue);
    assert.equal(next.pictures.length, 2);
    assert.equal(next.pictures[1]!.hash, first.pictures[0]!.hash);
    assert.deepEqual(asked, ["/tmp/one.png", "two.png"]);
  });

  it("goes along with a thread whose user sent enough pictures long ago", async () => {
    const { add, files, user, answers, settle } = await load();
    add("thr_a");
    for (let index = 0; index < 8; index++) files.set(`p${index}.png`, copyOf(index + 1));
    user("thr_a", 1, ...Array.from({ length: 8 }, (_, index) => `p${index}.png`));
    await settle("thr_a");
    const show = (path: string, startedAt: number) =>
      answers.set("thr_a", [
        { kind: "conversation", role: "assistant", text: `![Bed](${path})`, startedAt },
      ]);
    files.set("/tmp/plan.png", copyOf(90));
    show("/tmp/plan.png", 100_000);
    const plan = (await settle("thr_a")).get("thr_a")!.pictures;
    assert.deepEqual([plan[0]!.from, plan.length], ["shown", 6]);
    files.set("/tmp/plan.png", copyOf(120));
    show("/tmp/plan.png", 200_000);
    const redrawn = (await settle("thr_a")).get("thr_a")!.pictures;
    assert.equal(redrawn[0]!.from, "shown");
    assert.notEqual(redrawn[0]!.hash, plan[0]!.hash);
    files.delete("/tmp/plan.png");
    show("/tmp/plan.png", 300_000);
    const gone = (await settle("thr_a")).get("thr_a")!.pictures;
    assert.equal(gone[0]!.hash, redrawn[0]!.hash);
  });

  it("reads open threads once more for the newest, and keeps the settled ones", async () => {
    const { bb } = await load();
    const db = bb.storage.database();
    const store = createCoverStore(db, () => bb.storage.experimental_directory());
    const from = "shown";
    for (const [id, settledAt] of [
      ["thr_open", null],
      ["thr_done", 5],
    ] as const) {
      store.write({ ...store.row(id), readSeq: 7, readAt: 9, settledAt });
      await store.keep(id, { source: "/tmp/old.png", from, at: 1 }, null);
    }
    for (const statement of newestCoversMigrations) db.exec(statement);
    const open = store.row("thr_open");
    assert.deepEqual([open.readSeq, open.readAt], [0, 0]);
    assert.equal(store.known("thr_open", "/tmp/old.png"), null);
    assert.equal(store.row("thr_done").readSeq, 7);
    assert.deepEqual(store.known("thr_done", "/tmp/old.png"), { from, at: 1 });
  });

  it("keeps no more copies than show", async () => {
    const { add, files, user, settle, bb } = await load();
    add("thr_a");
    for (let index = 0; index < 20; index++) files.set(`p${index}.png`, copyOf(index + 1));
    user("thr_a", 1, ...Array.from({ length: 10 }, (_, index) => `p${index}.png`));
    await settle("thr_a");
    user("thr_a", 2, ...Array.from({ length: 10 }, (_, index) => `p${index + 10}.png`));
    const cover = (await settle("thr_a")).get("thr_a")!;
    assert.deepEqual([cover.pictures.length, cover.total], [6, 20]);
    await createCoverStore(bb.storage.database(), () => bb.storage.experimental_directory()).tidy(
      Date.now(),
    );
    assert.equal(copies(bb).length, 6);
  });

  it("falls back to the readme's pictures", async () => {
    const { add, state, settle } = await load();
    state.readme = copyOf(120);
    add("thr_a");
    const cover = (await settle("thr_a")).get("thr_a")!;
    assert.deepEqual([cover.hueFrom, cover.pictures[0]!.from], ["name", "readme"]);
  });

  it("waits for a machine that is away instead of giving up on its pictures", async () => {
    const { add, files, user, settle, state, harness, covers } = await load();
    add("thr_a");
    files.set("rose.png", copyOf(40));
    user("thr_a", 1, "rose.png");
    state.isHostUp = false;
    await harness.runSchedule("covers");
    assert.equal((await covers()).get("thr_a")!.total, null);
    state.isHostUp = true;
    assert.equal((await settle("thr_a")).get("thr_a")!.pictures.length, 1);
  });

  it("doesn't take a failed copy for no picture", async () => {
    const { add, files, user, settle, state, covers, harness, asked } = await load();
    add("thr_a");
    files.set("rose.png", copyOf(40)).set("/tmp/plan.png", copyOf(200));
    user("thr_a", 1, "rose.png");
    state.failures = 1;
    assert.equal((await settle("thr_a")).get("thr_a")!.pictures.length, 1);
    assert.deepEqual(asked, ["rose.png", "rose.png"]);

    add("thr_b");
    user("thr_b", 1, "rose.png");
    state.failures = 2;
    await harness.runSchedule("covers");
    const missed = (await covers()).get("thr_b")!;
    assert.deepEqual([missed.pictures.length, missed.total, missed.hueFrom], [0, null, "name"]);
    await harness.runSchedule("covers");
    const found = (await covers()).get("thr_b")!;
    assert.deepEqual([found.pictures[0]!.from, found.hue, found.total], ["user", missed.hue, 1]);
    assert.deepEqual(found.turns!.counts, [1]);
  });

  it("tells apps of many reads in one go, and of coordinators only if one was read", async () => {
    const { add, metadata, settle, harness } = await load();
    const told = () =>
      harness.inspection.experimental_rpcInvalidations.filter((tags) => tags?.includes("covers"));
    for (const id of ["thr_a", "thr_b", "thr_c"]) add(id);
    await settle("thr_a", "thr_b", "thr_c");
    assert.deepEqual(told(), [["covers"]]);
    metadata.set("thr_c", { coordinatorOverride: "on" });
    await harness.callRpc("setCover", { threadId: "thr_c", hue: 10 });
    assert.deepEqual(told().slice(1), [["covers", "coordinators"]]);
  });

  it("lets the user choose a picture and a colour, and take both back", async () => {
    const { add, files, user, settle, harness } = await load();
    add("thr_a");
    files.set("rose.png", copyOf(40)).set("/tmp/pick.png", copyOf(200));
    user("thr_a", 1, "rose.png");
    const { hue } = (await settle("thr_a")).get("thr_a")!;
    const set = async (input: object) =>
      (await harness.callRpc("setCover", { threadId: "thr_a", ...input })) as {
        ok: boolean;
        reason?: string;
        cover?: Cover;
      };
    const picked = (await set({ picture: "/tmp/pick.png" })).cover!;
    assert.deepEqual([picked.pictures[0]!.from, picked.hue, picked.total], ["hand", hue, 1]);
    const coloured = (await set({ hue: 10 })).cover!;
    assert.deepEqual([coloured.hue, coloured.hueFrom], [10, "hand"]);
    const other = (await set({ picture: picked.pictures[1]!.hash, hue: null })).cover!;
    assert.deepEqual([other.pictures[0]!.hash, other.hue], [picked.pictures[1]!.hash, hue]);
    const back = (await set({ picture: null })).cover!;
    assert.deepEqual([back.pictures[0]!.from, back.hueFrom], ["user", "name"]);
    const missing = await set({ picture: "/tmp/none.png" });
    assert.deepEqual([missing.ok, typeof missing.reason], [false, "string"]);
  });

  it("gives a new thread its colour at once, and only the user changes it", async () => {
    const { add, files, user, metadata, threads, state, settle, covers, harness } = await load();
    add("thr_a", { projectId: "proj_own", title: null, titleFallback: "Kitchen" });
    const thread = threads.get("thr_a")!;
    await harness.emitThreadEvent("thread.created", { thread });
    Object.assign(thread, { title: "Paint the kitchen", projectId: "proj_garden", pinnedAt: 5 });
    metadata.set("thr_a", { coordinatorOverride: "on" });
    state.readme = copyOf(120);
    files.set("rose.png", copyOf(40));
    user("thr_a", 1, "rose.png");
    const cover = (await settle("thr_a")).get("thr_a")!;
    assert.deepEqual([cover.hue, cover.hueFrom, cover.pictures.length], [249, "name", 2]);
    const { coordinators } = (await harness.callRpc("listCoordinators", {})) as {
      coordinators: Array<{ cover?: Cover }>;
    };
    assert.deepEqual(coordinators[0]!.cover, cover);
    await harness.callRpc("setCover", { threadId: "thr_a", hue: 10 });
    assert.equal((await covers()).get("thr_a")!.hue, 10);
  });

  it("keeps the colour that threads from before show", async () => {
    const { add, bb, covers, settle, files, user, threads } = await load();
    const db = bb.storage.database();
    const insert = db.prepare(
      `INSERT INTO covers (thread_id, read_at, source, hue, hue_from, pinned_hue)
       VALUES (?, 1, NULL, ?, ?, ?)`,
    );
    for (const id of ["thr_read", "thr_pinned", "thr_unread"]) add(id);
    insert.run("thr_read", 77, "picture", null);
    insert.run("thr_pinned", 21, "name", 51);
    for (const statement of lastingColourMigrations) db.exec(statement);
    const shown = async () =>
      Object.fromEntries(
        [...(await covers())].map(([id, { hue, hueFrom }]) => [id, [hue, hueFrom]]),
      );
    const before = await shown();
    assert.deepEqual(
      [before.thr_read, before.thr_pinned],
      [
        [77, "picture"],
        [51, "pinned"],
      ],
    );
    files.set("rose.png", copyOf(140));
    for (const id of Object.keys(before)) user(id, 1, "rose.png");
    await settle(...Object.keys(before));
    for (const thread of threads.values()) Object.assign(thread, { projectId: "proj_own" });
    assert.deepEqual(await shown(), before);
  });

  it("stays small with 200 threads of six pictures", async () => {
    const { add, bb, harness } = await load();
    const store = createCoverStore(bb.storage.database(), () => "");
    const insert = bb.storage
      .database()
      .prepare(`INSERT INTO cover_pictures VALUES (?, ?, 'user', ?, ?, 900, 600, 40, 0, 60000)`);
    for (let index = 0; index < 200; index++) {
      const id = `thr_${String(index).padStart(10, "0")}`;
      add(id);
      for (let tile = 0; tile < 6; tile++) {
        insert.run(id, `p${tile}`, tile, (index * 6 + tile).toString(16).padStart(24, "0"));
      }
      store.write({
        ...store.row(id),
        readAt: 1,
        turns: { from: 1_790_000_000_000, step: 1_920_000, counts: Array(32).fill(3) },
      });
    }
    const list = await harness.callRpc("listCovers", {});
    const size = JSON.stringify(list).length;
    assert.equal((list as { covers: Cover[] }).covers.length, 200);
    assert.ok(size < 150_000);
  });

  it("removes a thread's copies with it", async () => {
    const { add, files, user, settle, harness, threads, bb } = await load();
    add("thr_a");
    files.set("rose.png", copyOf(40));
    user("thr_a", 1, "rose.png");
    await settle("thr_a");
    assert.equal(copies(bb).length, 1);
    await harness.emitThreadEvent("thread.deleted", { thread: threads.get("thr_a")! });
    await pause(50);
    assert.equal(copies(bb).length, 0);
    add("thr_b");
    user("thr_b", 1, "rose.png", "rose.png");
    await harness.emitThreadEvent("thread.idle", {
      thread: threads.get("thr_b")!,
      lastAssistantText: null,
    });
    while (copies(bb).length === 0) await pause(5);
    await harness.emitThreadEvent("thread.deleted", { thread: threads.get("thr_b")! });
    await pause(600);
    assert.equal(copies(bb).length, 0);
    const store = createCoverStore(bb.storage.database(), () => "");
    assert.equal(store.rows(["thr_b"]).size, 0);
  });

  it("stays within its bytes and lets go of threads settled long ago", async () => {
    const { add, files, user, settle, bb } = await load();
    const store = createCoverStore(bb.storage.database(), () =>
      bb.storage.experimental_directory(),
    );
    for (const [index, id] of ["thr_a", "thr_b", "thr_c"].entries()) {
      add(id);
      files.set(`${id}.png`, copyOf(20 * (index + 1)));
      user(id, 1, `${id}.png`);
      await settle(id);
    }
    store.markSettled("thr_a", 1_000);
    store.markSettled("thr_b", Date.now());
    await store.tidy(Date.now());
    assert.deepEqual(
      [store.row("thr_a").readAt, store.row("thr_a").colour, store.pictures(["thr_a"]).size],
      [null, { hue: 51, from: "name" }, 0],
    );
    assert.equal(copies(bb).length, 2);
    await store.tidy(Date.now(), { bytes: 1_000, settledMs: Number.MAX_SAFE_INTEGER });
    const left = store.pictures(["thr_b", "thr_c"]);
    assert.ok(copies(bb).length <= 1 && !left.has("thr_b"));
  });

  it("chooses and shows a cover on the command line", async () => {
    const { add, files, harness, settle } = await load();
    add("thr_a");
    files.set("/tmp/pick.png", copyOf(200));
    await settle("thr_a");
    const run = (...argv: string[]) => harness.runCli(["cover", "thr_a", ...argv]);
    const set = await run("--picture", "/tmp/pick.png", "--hue", "12");
    assert.match(set.stdout ?? "", /^Hue 12 \(hand\)\n[0-9a-f]{24} {2}900 x 600 {2}hand\n$/u);
    assert.notEqual((await run("--hue", "400")).exitCode, 0);
    const json = JSON.parse((await run("--hue", "auto", "--json")).stdout!) as Cover;
    assert.deepEqual([json.hue, json.hueFrom], [51, "name"]);
  });
});
