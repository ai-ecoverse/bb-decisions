import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, it } from "node:test";
import { createFakePluginHost } from "@get-bb/plugin-sdk/testing";
import jpeg from "jpeg-js";
import { PNG } from "pngjs";
import { readmePicture } from "../lib/cover-host.ts";
import { copyPicture } from "../lib/cover-image.ts";
import type { PictureCopy, ProjectPicture, ProjectState } from "../lib/covers-contract.ts";
import { pictureQuestion, readPictureAnswer } from "../lib/project-pictures.ts";
import plugin from "../server.ts";

const [HOST, SHED] = ["host_own", "host_shed"];
const DAY_MS = 86_400_000;
const copyOf = (seed: number): PictureCopy => ({
  jpeg: jpeg
    .encode({ width: 16, height: 16, data: Buffer.alloc(16 * 16 * 4, seed) }, 80)
    .data.toString("base64"),
  width: 400,
  height: 200,
  fullWidth: 1280,
  fullHeight: 640,
  hue: null,
  isFlat: false,
});

/** Stands in for `gh`: notes each question and answers it from a file. */
const GH = `#!${process.execPath}
const { appendFileSync, readFileSync } = require("node:fs");
const folder = __dirname;
const query = process.argv.find((word) => word.startsWith("query="));
if (query === undefined) process.exit(0);
appendFileSync(folder + "/asked", JSON.stringify(query) + "\\n");
const { repos, archived, owners, isDown } = JSON.parse(readFileSync(folder + "/github.json", "utf8"));
if (isDown) {
  console.error("gh: API rate limit exceeded (HTTP 403)");
  process.exit(1);
}
const [data, errors] = [{}, []];
const icon = (login) => "https://icons.example/" + login;
for (const [, alias, owner, name] of query.matchAll(/(r\\d+): repository\\(owner: "([^"]+)", name: "([^"]+)"/g)) {
  const social = repos[(owner + "/" + name).toLowerCase()];
  data[alias] = social === undefined ? null : {
    isArchived: archived.includes((owner + "/" + name).toLowerCase()),
    usesCustomOpenGraphImage: social !== "",
    openGraphImageUrl: social || "https://made-up.example/" + name,
    owner: { avatarUrl: icon(owner.toLowerCase()) },
  };
  if (social === undefined) errors.push({ type: "NOT_FOUND", path: [alias], message: "No." });
}
for (const [, alias, login] of query.matchAll(/(o\\d+): repositoryOwner\\(login: "([^"]+)"/g)) {
  data[alias] = owners.includes(login) ? { avatarUrl: icon(login) } : null;
}
console.log(JSON.stringify(errors.length > 0 ? { data, errors } : { data }));
process.exit(errors.length > 0 ? 1 : 0);
`;

let dispose = async () => {};
afterEach(() => dispose());

interface Garden {
  id: string;
  remote?: string;
  hostId?: string;
}

type ArchiveQuery = { archived?: boolean; offset?: number; limit?: number };
/** A thread that is archived. */
type Weed = { projectId: string; latestAttentionAt: number; visibility: string };

async function load(gardens: Garden[], weeds: Weed[] = []) {
  const folder = await mkdtemp(join(tmpdir(), "fake-gh-"));
  await writeFile(join(folder, "package.json"), "{}");
  await writeFile(join(folder, "gh"), GH, { mode: 0o755 });
  const github = {
    repos: {} as Record<string, string>,
    archived: [] as string[],
    owners: ["acorn"],
    isDown: false,
  };
  const path = process.env.PATH;
  process.env.PATH = `${folder}:${path}`;
  const connected = new Set([HOST, SHED]);
  /** By address or folder. */
  const pictures = new Map<string, PictureCopy>();
  const loads: string[] = [];
  const { bb, harness } = createFakePluginHost({
    pluginId: "decisions",
    agentSkillIds: ["configure-gtd-naming"],
    experimental_callHostRpc: async ({ method, input }: { method: string; input: unknown }) => {
      const { url, cwd, known } = input as { url?: string; cwd?: string; known?: string | null };
      const name = (url ?? cwd)!;
      loads.push(name);
      const copy = pictures.get(name);
      if (method === "copyPicture") return copy ? { state: "copied", copy } : { state: "gone" };
      if (copy === undefined) return { key: null, isNew: true, picture: null };
      const key = `key-${copy.jpeg.length}-${copy.jpeg.slice(-60)}`;
      return known === key
        ? { key, isNew: false, picture: null }
        : { key, isNew: true, picture: { source: "docs/beds.png", copy } };
    },
    sdk: {
      subscribe: () => () => {},
      plugins: { list: async () => ({ plugins: [] }) as never },
      system: { config: async () => ({ primaryHostId: HOST }) as never },
      hosts: {
        list: async () =>
          [HOST, SHED].map((id) => ({
            id,
            status: connected.has(id) ? "connected" : "disconnected",
          })) as never,
      },
      projects: {
        list: async () =>
          gardens.map(({ id, remote, hostId = HOST }) => ({
            id,
            name: id,
            kind: "standard",
            gitRemoteUrl: remote === undefined ? null : `git@github.com:${remote}.git`,
            sources: [{ hostId, path: `/${id}`, isDefault: true }],
          })) as never,
      },
      threads: {
        list: async ({ archived, offset = 0, limit = 500 }: ArchiveQuery) =>
          (archived ? weeds.slice(offset, offset + limit) : []) as never,
      },
    },
  } as never);
  dispose = async () => {
    await harness.lifecycle.dispose();
    process.env.PATH = path;
    await rm(folder, { recursive: true, force: true });
  };
  await plugin(bb as never);
  const list = async () => {
    const { projects } = (await harness.callRpc("listProjectPictures", {})) as {
      projects: ProjectPicture[];
    };
    return new Map(projects.map((project) => [project.projectId, project]));
  };
  return {
    gardens,
    github,
    connected,
    pictures,
    loads,
    harness,
    list,
    /** What the schedule does each hour. */
    async read() {
      await writeFile(join(folder, "github.json"), JSON.stringify(github));
      await harness.runSchedule("project-pictures");
      return list();
    },
    async asked(): Promise<string[]> {
      const text = await readFile(join(folder, "asked"), "utf8").catch(() => "");
      return text.split("\n").filter((line) => line !== "");
    },
    later: (ms: number) =>
      bb.storage.database().prepare(`UPDATE cover_projects SET read_at = read_at - ?`).run(ms),
  };
}

const SOCIAL = "https://pictures.example/roses";
const ICON = "https://icons.example/acorn";

describe("projects' pictures", () => {
  it("takes the owner's choice, else the readme's, else the owner's icon, else none", async () => {
    const { github, pictures, read, harness } = await load([
      { id: "proj_roses", remote: "acorn/roses" },
      { id: "proj_beans", remote: "acorn/beans" },
      { id: "proj_peas", remote: "Acorn/Peas" },
      { id: "proj_shed" },
      { id: "proj_bare" },
    ]);
    github.repos = { "acorn/roses": SOCIAL, "acorn/beans": "", "acorn/peas": "" };
    pictures.set(SOCIAL, copyOf(10)).set("/proj_roses", copyOf(20)).set("/proj_beans", copyOf(30));
    pictures.set("/proj_shed", copyOf(40)).set(ICON, copyOf(50));
    const found = await read();
    assert.deepEqual(
      [...found].map(([id, { kind }]) => [id, kind]),
      [
        ["proj_roses", "picture"],
        ["proj_beans", "picture"],
        ["proj_peas", "icon"],
        ["proj_shed", "picture"],
      ],
    );
    assert.equal(new Set([...found.values()].map(({ hash }) => hash)).size, 4);
    const hash = found.get("proj_roses")!.hash;
    const got = await harness.fetchHttp("GET", `/cover-picture?hash=${hash}`);
    assert.deepEqual(Buffer.from(await got.arrayBuffer()).toString("base64"), copyOf(10).jpeg);
    assert.deepEqual(harness.inspection.experimental_rpcInvalidations.flat(), ["project-pictures"]);
  });

  it("asks once for all of an owner's projects, and once a day at most", async () => {
    const gardens = Array.from({ length: 12 }, (_, index) => ({
      id: `proj_${index}`,
      remote: `acorn/bed-${index}`,
    }));
    const { github, pictures, loads, read, asked, later } = await load(gardens);
    github.repos = Object.fromEntries(gardens.map(({ remote }) => [remote, ""]));
    pictures.set(ICON, copyOf(50));
    const found = await read();
    assert.equal(found.size, 12);
    assert.equal(new Set([...found.values()].map(({ hash }) => hash)).size, 1);
    assert.equal(loads.filter((name) => name === ICON).length, 1);
    assert.equal((await asked()).length, 1);
    assert.equal((await asked())[0]!.match(/repositoryOwner/gu)!.length, 1);
    const before = loads.length;
    await read();
    assert.deepEqual([(await asked()).length, loads.length], [1, before]);
    later(DAY_MS);
    await read();
    assert.equal((await asked()).length, 2);
    assert.equal(loads.filter((name) => name === ICON).length, 1);
  });

  it("gives a repository that's gone or private its owner's icon", async () => {
    const { pictures, read, asked } = await load([
      { id: "proj_gone", remote: "acorn/gone" },
      { id: "proj_lost", remote: "nobody/lost" },
    ]);
    pictures.set(ICON, copyOf(50));
    assert.deepEqual(
      [...(await read())].map(([id, { kind }]) => [id, kind]),
      [["proj_gone", "icon"]],
    );
    await read();
    assert.equal((await asked()).length, 1);
  });

  it("keeps what it has while GitHub or a machine doesn't answer", async () => {
    const { github, pictures, connected, read, later, gardens, asked } = await load([
      { id: "proj_roses", remote: "acorn/roses" },
      { id: "proj_shed", hostId: SHED },
    ]);
    github.repos = { "acorn/roses": SOCIAL };
    pictures.set(SOCIAL, copyOf(10)).set("/proj_shed", copyOf(40)).set("/proj_new", copyOf(60));
    const first = await read();
    assert.equal(first.size, 2);
    later(DAY_MS);
    github.isDown = true;
    connected.delete(SHED);
    gardens.push({ id: "proj_new", remote: "acorn/new" });
    const second = await read();
    assert.deepEqual(second.get("proj_roses"), first.get("proj_roses"));
    assert.deepEqual(second.get("proj_shed"), first.get("proj_shed"));
    assert.equal(second.get("proj_new")!.kind, "picture");
    github.isDown = false;
    github.repos["acorn/new"] = SOCIAL;
    // The question that had no answer is asked again, and what it finds goes first.
    assert.equal((await read()).get("proj_new")!.hash, first.get("proj_roses")!.hash);
    assert.equal((await asked()).length, 3);
  });

  it("follows a picture that changes or goes, and forgets projects that are gone", async () => {
    const { github, pictures, read, later, gardens, harness } = await load([
      { id: "proj_roses", remote: "acorn/roses" },
      { id: "proj_shed" },
    ]);
    github.repos = { "acorn/roses": SOCIAL };
    pictures.set(SOCIAL, copyOf(10)).set(ICON, copyOf(50)).set("/proj_shed", copyOf(40));
    const first = await read();
    later(DAY_MS);
    github.repos = { "acorn/roses": "" };
    pictures.set("/proj_shed", copyOf(41));
    const second = await read();
    assert.equal(second.get("proj_roses")!.kind, "icon");
    assert.notEqual(second.get("proj_shed")!.hash, first.get("proj_shed")!.hash);
    later(DAY_MS);
    pictures.delete("/proj_shed");
    assert.equal((await read()).has("proj_shed"), false);
    gardens.splice(0);
    assert.equal((await read()).size, 0);
    const { hash } = second.get("proj_roses")!;
    assert.equal((await harness.fetchHttp("GET", `/cover-picture?hash=${hash}`)).status, 404);
  });
});

describe("a picture that is slow", () => {
  it("is tried again at once and in the next round, with the next best till then", async () => {
    const { github, pictures, loads, read, asked } = await load([
      { id: "proj_roses", remote: "acorn/roses" },
    ]);
    github.repos = { "acorn/roses": SOCIAL };
    pictures.set(ICON, copyOf(50));
    assert.equal((await read()).get("proj_roses")!.kind, "icon");
    assert.equal(loads.filter((name) => name === SOCIAL).length, 2);
    pictures.set(SOCIAL, copyOf(10));
    assert.equal((await read()).get("proj_roses")!.kind, "picture");
    assert.equal((await asked()).length, 1);
  });
});

describe("projects' states", () => {
  const states = async (harness: Awaited<ReturnType<typeof load>>["harness"]) => {
    const { projects } = (await harness.callRpc("listProjectStates", {})) as {
      projects: ProjectState[];
    };
    return projects.map((state) => [state.projectId, state.archivedThreadUsedAt, state.isArchived]);
  };
  const weed = (projectId: string, latestAttentionAt: number, visibility = "visible") => ({
    projectId,
    latestAttentionAt,
    visibility,
  });

  it("says when archived threads were last used, not when they were archived", async () => {
    // As bb has them: the one archived last comes first, whenever it was used.
    const weeds = [
      weed("proj_roses", 10),
      weed("proj_roses", 90, "hidden"),
      ...Array.from({ length: 600 }, () => weed("proj_other", 5)),
      weed("proj_roses", 70),
    ];
    const { harness } = await load([{ id: "proj_roses" }, { id: "proj_shed" }], weeds);
    assert.deepEqual(await states(harness), [
      ["proj_roses", 70, false],
      ["proj_shed", null, false],
    ]);
    await harness.behavior.emitThreadEvent("thread.archived", {
      thread: weed("proj_shed", 80),
    } as never);
    assert.deepEqual((await states(harness))[1], ["proj_shed", 80, false]);
  });

  it("says which repositories are archived, and keeps that while GitHub is away", async () => {
    const { github, harness, read, later } = await load([
      { id: "proj_roses", remote: "Acorn/Roses" },
      { id: "proj_peas", remote: "acorn/peas" },
    ]);
    github.repos = { "acorn/roses": "", "acorn/peas": "" };
    github.archived = ["acorn/roses"];
    const archived = async () => (await states(harness)).map(([, , isArchived]) => isArchived);
    assert.deepEqual(await archived(), [false, false]);
    await read();
    assert.deepEqual(await archived(), [true, false]);
    later(DAY_MS);
    github.isDown = true;
    await read();
    assert.deepEqual(await archived(), [true, false]);
    github.isDown = false;
    github.archived = [];
    await read();
    assert.deepEqual(await archived(), [false, false]);
  });
});

describe("GitHub's answer", () => {
  it("leaves open what failed for another reason than being out of sight", () => {
    const repos = ["acorn/roses", "acorn/peas", "Acorn/Beans"];
    const question = pictureQuestion(repos, ["acorn"]);
    assert.equal(question.match(/repository\(/gu)!.length, 3);
    const beans = {
      isArchived: true,
      usesCustomOpenGraphImage: true,
      openGraphImageUrl: SOCIAL,
      owner: { avatarUrl: ICON },
    };
    const answer = readPictureAnswer(
      {
        data: { r0: null, r1: null, r2: beans, o0: null },
        errors: [
          { type: "NOT_FOUND", path: ["r0"] },
          { type: "SERVICE_UNAVAILABLE", path: ["r1"] },
        ],
      },
      repos,
      ["acorn"],
    )!;
    assert.deepEqual(
      [...answer.repos],
      [
        ["acorn/roses", null],
        ["acorn/beans", SOCIAL],
      ],
    );
    assert.deepEqual([...answer.archived], ["acorn/beans"]);
    // An owner that was renamed is known by its repository.
    assert.deepEqual([...answer.owners], [["acorn", ICON]]);
    assert.equal(readPictureAnswer({ message: "Bad credentials" }, repos, []), null);
  });
});

describe("a copy for a small square", () => {
  const work = { tempDir: "/nonexistent", signal: new AbortController().signal };
  /** A round mark on nothing, in one shade of grey. */
  const logo = (side: number, shade: number) => {
    const png = new PNG({ width: side, height: side });
    for (let at = 0; at < side * side; at++) {
      const away = Math.hypot((at % side) - side / 2, Math.floor(at / side) - side / 2);
      png.data.set([shade, shade, shade, away < side / 3 ? 255 : 0], at * 4);
    }
    return PNG.sync.write(png);
  };
  const cornerOf = (copy: PictureCopy) => jpeg.decode(Buffer.from(copy.jpeg, "base64")).data[0]!;

  it("puts a see-through logo on a ground it can be seen on", async () => {
    const [black, white] = await Promise.all(
      [0, 255].map((shade) => copyPicture(logo(120, shade), work, "icon")),
    );
    assert.ok(cornerOf(black!) > 240 && cornerOf(white!) < 60);
    assert.equal(await copyPicture(logo(120, 0), work, "tile"), null);
  });

  it("keeps the short side at 200 pixels", async () => {
    const wide = jpeg.encode({ width: 1280, height: 640, data: Buffer.alloc(1280 * 640 * 4, 90) });
    const copy = (await copyPicture(wide.data, work, "tile"))!;
    assert.deepEqual([copy.width, copy.height], [400, 200]);
  });

  it("is made of the readme's first picture that shows something", async () => {
    const folder = await mkdtemp(join(tmpdir(), "readme-"));
    try {
      await mkdir(join(folder, "docs"));
      const picture = (width: number, height: number) => {
        const data = Buffer.alloc(width * height * 4);
        for (let at = 0; at < width * height; at++) {
          data.set([(at * 7) % 256, (at % width) % 256, 40, 255], at * 4);
        }
        return jpeg.encode({ width, height, data }, 80).data;
      };
      await writeFile(join(folder, "docs/banner.jpg"), picture(1200, 240));
      await writeFile(join(folder, "docs/beds.jpg"), picture(900, 600));
      await writeFile(
        join(folder, "README.md"),
        "# Garden\n![](docs/logo.png)\n![](docs/banner.jpg)\n![](docs/beds.jpg)\n",
      );
      execFileSync("git", ["init", "-q"], { cwd: folder });
      const read = await readmePicture({ cwd: folder, known: null }, work);
      assert.equal(read.picture!.source, "docs/beds.jpg");
      assert.deepEqual(await readmePicture({ cwd: folder, known: read.key }, work), {
        key: read.key,
        isNew: false,
        picture: null,
      });
      await writeFile(join(folder, "README.md"), "# Garden\n");
      assert.deepEqual(await readmePicture({ cwd: folder, known: read.key }, work), {
        key: null,
        isNew: true,
        picture: null,
      });
    } finally {
      await rm(folder, { recursive: true, force: true });
    }
  });
});
