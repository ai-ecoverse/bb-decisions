// A small picture for each project, for the apps' lists: the one its repository's owner
// chose for sharing, else the first of its readme, else the owner's icon. Found in the
// background; GitHub is asked once a day, for all repositories together.
import type { BbPluginApi, ExperimentalHostClient } from "@get-bb/plugin-sdk";
import { repoKey } from "./lib/coordinator-projects.ts";
import type { CoverStore } from "./lib/cover-store.ts";
import {
  COVER_PICTURE_PATH,
  PROJECT_PICTURES_TAG,
  type CopyUse,
  type ProjectPicture,
} from "./lib/covers-contract.ts";
import { githubRepoFromRemote } from "./lib/decisions.ts";
import { githubGraphql, type GhRunner } from "./lib/gh-cli.ts";
import type { gitButlerHostContract } from "./lib/gitbutler-contract.ts";
import {
  ownerOf,
  pictureQuestion,
  readPictureAnswer,
  REPOS_PER_QUESTION,
} from "./lib/project-pictures.ts";
import { stopOnRateLimit } from "./lib/repo-readings.ts";

type Project = Awaited<ReturnType<BbPluginApi["sdk"]["projects"]["list"]>>[number];

export interface ProjectPictureDeps {
  host: ExperimentalHostClient<typeof gitButlerHostContract>;
  gh(): Promise<GhRunner | null>;
  store: CoverStore;
  signal: AbortSignal;
}

const DAY_MS = 86_400_000;
/** Between two pictures, so that bb and the covers have time. */
const PAUSE_MS = 150;
const FIRST_READ_MS = 40_000;
/** Apps read the whole list when told, so they aren't told of each picture. */
const TELL_MS = 10_000;
/** How soon a list with a project that is new may start another round. */
const ROUND_MS = 60_000;
const COPY_TIMEOUT_MS = 45_000;
const README_TIMEOUT_MS = 180_000;
const MOST_FAILURES = 3;
/** How many rounds a picture that doesn't load is tried in before it's left for the day. */
const MOST_ROUNDS = 10;

// What the covers' store calls them, apart from threads and projects.
const TILE = "tile:";
const ICON = "icon:";
const REPO = "repo:";
/** Its key is "yes" if the repository is archived. */
const ARCHIVED = "archived:";
const OWNER = "owner:";

const repoOf = (project: Project) => githubRepoFromRemote(project.gitRemoteUrl);

export function registerProjectPictures(bb: BbPluginApi, deps: ProjectPictureDeps) {
  const { store, signal } = deps;
  const pause = () => new Promise((resolve) => setTimeout(resolve, PAUSE_MS));
  const listProjects = async () =>
    (await bb.sdk.projects.list({ includePersonal: false })).filter(
      ({ kind }) => kind !== "personal",
    );
  const isDue = (name: string) => Date.now() - (store.projectRead(name)?.readAt ?? 0) >= DAY_MS;
  /** An address GitHub gave: null if there is none, undefined if it wasn't asked yet. */
  const known = (name: string): string | null | undefined => {
    const row = store.projectRead(name);
    return row === null ? undefined : row.key;
  };

  let toldAt = 0;
  let isUntold = false;
  const tell = (isLast = false) => {
    if (!isUntold || (!isLast && Date.now() - toldAt < TELL_MS)) return;
    isUntold = false;
    toldAt = Date.now();
    bb.rpc.experimental_invalidate([PROJECT_PICTURES_TAG]);
  };

  /** Asks GitHub for all repositories and owners that weren't asked for in a day. */
  const askGithub = async (projects: readonly Project[]) => {
    const all = new Map(
      projects.flatMap((project) => {
        const repo = repoOf(project);
        return repo === null ? [] : [[repoKey(repo), repo] as const];
      }),
    );
    const repos = [...all]
      .filter(([key]) => isDue(REPO + key) || store.projectRead(ARCHIVED + key) === null)
      .map(([, repo]) => repo);
    const owners = new Set([...all.values()].map(ownerOf).filter((owner) => isDue(OWNER + owner)));
    if (repos.length === 0 && owners.size === 0) return;
    const runner = await deps.gh();
    if (runner === null) return;
    const gh = stopOnRateLimit(runner);
    for (let at = 0; at === 0 || at < repos.length; at += REPOS_PER_QUESTION) {
      const some = repos.slice(at, at + REPOS_PER_QUESTION);
      const theirs = at === 0 ? [...owners] : [];
      const { raw, aborted, stderr } = await githubGraphql(gh, pictureQuestion(some, theirs));
      if (aborted || signal.aborted) return;
      const answer = readPictureAnswer(raw, some, theirs);
      if (answer === null) {
        // Those stay due, and the round of the next hour asks again.
        bb.log.warn(`project pictures: GitHub didn't answer: ${stderr.trim().slice(0, 200)}`);
        return;
      }
      const now = Date.now();
      for (const [key, url] of answer.repos) {
        store.writeProject(REPO + key, url, now);
        store.writeProject(ARCHIVED + key, answer.archived.has(key) ? "yes" : null, now);
      }
      for (const [owner, url] of answer.owners) store.writeProject(OWNER + owner, url, now);
    }
  };

  const unloaded = new Map<string, number>();
  /**
   * Loads a picture from the web on the bb server's own machine. `later` is one that
   * may load in the next round: GitHub is slow with those nobody asked for lately.
   */
  const load = async (
    owner: string,
    url: string,
    use: CopyUse,
    hostId: string | null,
  ): Promise<"loaded" | "later" | "no"> => {
    if (store.tiles([owner]).get(owner)?.source === url) return "loaded";
    if (hostId === null) return "later";
    const ask = () =>
      deps.host.call("copyPicture", { url, use }, { hostId, timeoutMs: COPY_TIMEOUT_MS, signal });
    const first = await ask();
    const result = first.state === "gone" ? await ask() : first;
    if (result.state === "no") return "no";
    if (result.state === "gone") {
      const rounds = (unloaded.get(url) ?? 0) + 1;
      unloaded.set(url, rounds % MOST_ROUNDS);
      return rounds < MOST_ROUNDS ? "later" : "no";
    }
    unloaded.delete(url);
    const from = use === "icon" ? "icon" : "social";
    await store.replaceTile(owner, { source: url, from, at: Date.now() }, result.copy);
    isUntold = true;
    return "loaded";
  };

  /** Looks for the project's own picture, and leaves it for later if its machine is away. */
  const readProject = async (
    project: Project,
    connected: ReadonlySet<string>,
    ownHost: string | null,
  ): Promise<void> => {
    const name = TILE + project.id;
    const repo = repoOf(project);
    const social = repo === null ? null : known(REPO + repoKey(repo));
    const loaded = social ? await load(name, social, "tile", ownHost) : "no";
    // Until its own one loads it has the next best, and stays due.
    const finish = (key: string | null) =>
      store.writeProject(name, key, Date.now() - (loaded === "later" ? DAY_MS : 0));
    const has = store.tiles([name]).has(name);
    if (loaded === "loaded" || (loaded === "later" && has)) return finish(null);

    const source = project.sources.find(({ isDefault }) => isDefault) ?? project.sources[0];
    // What there was stays until its machine is back.
    if (source !== undefined && !connected.has(source.hostId)) return;
    const { key, isNew, picture } =
      source === undefined
        ? { key: null, isNew: true, picture: null }
        : await deps.host.call(
            "readmePicture",
            { cwd: source.path, known: store.projectRead(name)?.key ?? null },
            { hostId: source.hostId, timeoutMs: README_TIMEOUT_MS, signal },
          );
    if (picture !== null) {
      const { source: from, copy } = picture;
      await store.replaceTile(name, { source: from, from: "readme", at: Date.now() }, copy);
      isUntold = true;
    } else if (isNew && has) {
      store.dropPictures(name);
      isUntold = true;
    }
    finish(key);
  };

  const failures = new Map<string, number>();
  /** One after the other; those that failed before come last, and are tried each hour. */
  const inTurn = async (names: Iterable<string>, run: (name: string) => Promise<unknown>) => {
    const failed = (name: string) => failures.get(name) ?? 0;
    let failedNow = 0;
    for (const name of [...names].sort((one, other) => failed(one) - failed(other))) {
      if (signal.aborted || failedNow === MOST_FAILURES) return;
      try {
        await run(name);
        failures.delete(name);
      } catch (error) {
        if (signal.aborted) return;
        failedNow += 1;
        failures.set(name, failed(name) + 1);
        bb.log.warn(`project pictures: ${name} could not be read: ${String(error)}`);
      }
      tell();
      await pause();
    }
  };

  /** Whether it's time to look, or GitHub was asked about it since. */
  const isToRead = (project: Project) => {
    const [name, repo] = [TILE + project.id, repoOf(project)];
    const askedAt = repo === null ? 0 : (store.projectRead(REPO + repoKey(repo))?.readAt ?? 0);
    return isDue(name) || askedAt > store.projectRead(name)!.readAt;
  };

  const readAll = async () => {
    const projects = await listProjects();
    if (signal.aborted) return;
    await askGithub(projects);
    const [{ primaryHostId }, hosts] = await Promise.all([
      bb.sdk.system.config(),
      bb.sdk.hosts.list(),
    ]);
    const connected = new Set(
      hosts.filter(({ status }) => status === "connected").map(({ id }) => id),
    );
    const ownHost = connected.has(primaryHostId ?? "") ? primaryHostId! : null;

    const byName = new Map(projects.map((project) => [TILE + project.id, project]));
    const toRead = [...byName].filter(([, project]) => isToRead(project)).map(([name]) => name);
    await inTurn(toRead, (name) => readProject(byName.get(name)!, connected, ownHost));

    const tiles = store.tiles([...byName.keys()]);
    const icons = new Map(
      projects.flatMap((project) => {
        const repo = repoOf(project);
        if (repo === null || tiles.has(TILE + project.id)) return [];
        const url = known(OWNER + ownerOf(repo));
        return url ? [[ICON + ownerOf(repo), url] as const] : [];
      }),
    );
    await inTurn(icons.keys(), (name) => load(name, icons.get(name)!, "icon", ownHost));
    if (signal.aborted) return;

    const repos = projects.flatMap((project) => repoOf(project) ?? []);
    store.keepOwners(TILE, new Set(byName.keys()));
    store.keepOwners(ICON, new Set(icons.keys()));
    store.keepOwners(REPO, new Set(repos.map((repo) => REPO + repoKey(repo))));
    store.keepOwners(ARCHIVED, new Set(repos.map((repo) => ARCHIVED + repoKey(repo))));
    store.keepOwners(OWNER, new Set(repos.map((repo) => OWNER + ownerOf(repo))));
  };

  let working: Promise<void> | null = null;
  let startedAt = 0;
  const work = (): Promise<void> => {
    if (signal.aborted) return Promise.resolve();
    startedAt = Date.now();
    if (working === null) toldAt = startedAt;
    working ??= readAll()
      .catch((error: unknown) => {
        if (!signal.aborted) bb.log.warn(`project pictures: reading failed: ${String(error)}`);
      })
      .finally(() => {
        working = null;
        if (!signal.aborted) tell(true);
      });
    return working;
  };
  bb.background.schedule("project-pictures", "23 * * * *", work);
  const first = setTimeout(() => void work(), FIRST_READ_MS);
  first.unref();
  signal.addEventListener("abort", () => clearTimeout(first), { once: true });

  const handlers = {
    async listProjectPictures() {
      const projects = await listProjects();
      const names = projects.map(({ id }) => TILE + id);
      const owners = projects.flatMap((project) => repoOf(project) ?? []).map(ownerOf);
      const tiles = store.tiles([...names, ...new Set(owners.map((owner) => ICON + owner))]);
      const isNew = names.some((name) => store.projectRead(name) === null);
      if (isNew && Date.now() - startedAt > ROUND_MS && startedAt > 0) void work();
      return {
        picturePath: `/api/v1/plugins/${bb.pluginId}/http/${COVER_PICTURE_PATH}?hash=`,
        projects: projects.flatMap((project): ProjectPicture[] => {
          const repo = repoOf(project);
          const own = tiles.get(TILE + project.id);
          const tile = own ?? (repo === null ? undefined : tiles.get(ICON + ownerOf(repo)));
          if (tile === undefined) return [];
          const { hash, width, height } = tile;
          const kind = own === undefined ? "icon" : "picture";
          return [{ projectId: project.id, hash, width, height, kind }];
        }),
      };
    },
  };

  /** Whether each project's repository was archived when GitHub was last asked. */
  const archived = async (): Promise<Map<string, boolean>> =>
    new Map(
      (await listProjects()).map((project) => {
        const repo = repoOf(project);
        return [project.id, repo !== null && known(ARCHIVED + repoKey(repo)) === "yes"];
      }),
    );

  return { handlers, archived };
}
