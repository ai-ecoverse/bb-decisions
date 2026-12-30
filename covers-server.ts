// Covers: each thread's pictures and colour, for the apps to draw at once. Reads what
// threads show in the background, one thread at a time, and keeps small copies, since
// many originals lie in temporary folders and are soon gone.
import {
  experimental_BbHttpError as BbHttpError,
  cliCommand,
  PluginCliError,
  type BbPluginApi,
  type ExperimentalHostClient,
} from "@get-bb/plugin-sdk";
import { z } from "zod";
import { listOpenThreads } from "./lib/coordinator-threads.ts";
import {
  COVER_PICTURE_PATH,
  COVER_TAG,
  COVER_TILES,
  type CopyResult,
  type Cover,
  type PictureOrigin,
} from "./lib/covers-contract.ts";
import {
  addTurns,
  attachmentSource,
  hueOfName,
  hueWithin,
  isNewer,
  isPoor,
  ORIGIN_ORDER,
  readAttachment,
  requestPictures,
  pickTiles,
  timelinePictures,
  type Colour,
  type CoverPicture,
  type FoundPicture,
} from "./lib/covers.ts";
import { createCoverStore, type CoverRow } from "./lib/cover-store.ts";
import { DECISION_TAGS } from "./lib/decisions-contract.ts";
import {
  addChanges,
  languageCountsSchema,
  languagesOf,
  type LanguageCounts,
} from "./lib/languages.ts";
import type { gitButlerHostContract } from "./lib/gitbutler-contract.ts";

type Thread = Awaited<ReturnType<BbPluginApi["sdk"]["threads"]["list"]>>[number];
/** What a thread's colour is worked out from. */
type Named = Pick<Thread, "id" | "projectId" | "title" | "titleFallback" | "archivedAt">;
type Host = ExperimentalHostClient<typeof gitButlerHostContract>;

export interface CoverDeps {
  host: Host;
  database: ReturnType<BbPluginApi["storage"]["database"]>;
  /** Which of all open threads are coordinators. */
  coordinatorIds(open: readonly Thread[]): Promise<ReadonlySet<string>>;
  signal: AbortSignal;
}

/** Between two reads, so that bb has time for others. */
const PAUSE_MS = 150;
const REQUEST_PAGES = 100;
const TIMELINE = { pages: 10, turns: 20 } as const;
/** How many pictures of one origin a read of a thread may try. */
const TRIES_PER_READ = 16;
/** Before a copy that failed is tried again; the machine may be busy. */
const RETRY_MS = 2_000;
/** After so many reads a picture that fails each time is left out for good. */
const MOST_FAILURES = 10;
const MOST_IN_A_READ = 3;
/** Apps read all covers again when told of a change, so they aren't told of each one. */
const TELL_MS = 10_000;
/** `readAt` of a thread that was read, but for a picture that has to be tried again. */
const INCOMPLETE = 0;
const COPY_TIMEOUT_MS = 45_000;
const PROJECT_TIMEOUT_MS = 180_000;
const PROJECT_AGE_MS = 6 * 3_600_000;
const LANGUAGES_AGE_MS = 24 * 3_600_000;
const LANGUAGES_TIMEOUT_MS = 60_000;
/** What the store calls a project's languages, apart from its pictures. */
const LANGUAGES = "languages:";
const MAX_ATTACHMENT_BYTES = 20 * 1_048_576;

export function registerCovers(bb: BbPluginApi, deps: CoverDeps) {
  const store = createCoverStore(deps.database, () => bb.storage.experimental_directory());
  const pause = () => new Promise((resolve) => setTimeout(resolve, PAUSE_MS));

  let toldAt = 0;
  let telling: ReturnType<typeof setTimeout> | null = null;
  let concernsCoordinators = false;
  const tell = () => {
    if (telling !== null) clearTimeout(telling);
    telling = null;
    toldAt = Date.now();
    bb.rpc.experimental_invalidate(
      concernsCoordinators ? [COVER_TAG, DECISION_TAGS.coordinators] : [COVER_TAG],
    );
    concernsCoordinators = false;
  };
  /** Tells the apps of a change, at once if a person made it. */
  const changed = (ofCoordinator: boolean, isByHand = false) => {
    concernsCoordinators ||= ofCoordinator;
    const wait = toldAt + TELL_MS - Date.now();
    if (isByHand || wait <= 0) return tell();
    if (telling !== null || deps.signal.aborted) return;
    telling = setTimeout(tell, wait);
    telling.unref();
  };

  type Project = Awaited<ReturnType<BbPluginApi["sdk"]["projects"]["list"]>>[number];
  let projectCache: { at: number; byId: Map<string, Project> } | null = null;
  const projects = async (needed: readonly string[] = []) => {
    const cache = projectCache;
    if (cache && Date.now() - cache.at < 300_000 && needed.every((id) => cache.byId.has(id))) {
      return cache.byId;
    }
    const list = await bb.sdk.projects.list({ includePersonal: true });
    projectCache = { at: Date.now(), byId: new Map(list.map((project) => [project.id, project])) };
    return projectCache.byId;
  };

  /** Whose name gives a thread its colour: its project's, or its own in Personal. */
  const nameOf = (thread: Named, project: Project | undefined): string =>
    project === undefined || project.kind === "personal"
      ? (thread.title ?? thread.titleFallback ?? thread.id)
      : project.name;

  let coordinators: ReadonlySet<string> | null = null;
  /** All open threads, with what is known of their coordinators brought up to date. */
  const listOpen = async () => {
    const open = await listOpenThreads(bb, deps.signal);
    coordinators = await deps.coordinatorIds(open);
    return open;
  };
  const isCoordinator = (thread: { id: string }) => coordinators?.has(thread.id) ?? false;

  /** Never empty for want of having looked, as a colour given without them would stay wrong. */
  const knownCoordinators = async (): Promise<ReadonlySet<string>> => {
    if (coordinators === null) await listOpen();
    return coordinators ?? new Set();
  };

  /** The covers of all coordinators there are. */
  const coversOfCoordinators = (threads: readonly Thread[]) => {
    coordinators = new Set(threads.map((thread) => thread.id));
    return coversOf(threads);
  };

  const nameHue = (
    thread: Named,
    project: Project | undefined,
    leads: ReadonlySet<string>,
  ): number => {
    const hue = hueOfName(nameOf(thread, project));
    const isAlone = leads.has(thread.id) || project === undefined || project.kind === "personal";
    return isAlone ? hue : hueWithin(hue, thread.id);
  };

  // ── Records ───────────────────────────────────────────────────────────────
  /**
   * A thread's record. The first look at it gives the thread its colour for good; from
   * then on neither a picture, a new name nor pinning changes it. `leads` are the
   * coordinators, from `knownCoordinators`.
   */
  const recordOf = (
    thread: Named,
    project: Project | undefined,
    leads: ReadonlySet<string>,
    row: CoverRow = store.row(thread.id),
  ): CoverRow & { colour: Colour } => {
    if (row.colour !== null) return { ...row, colour: row.colour };
    const colour = { hue: nameHue(thread, project, leads), from: "name" } as const;
    const coloured = { ...row, colour, settledAt: thread.archivedAt };
    store.write(coloured);
    return coloured;
  };

  const hueOf = (row: CoverRow & { colour: Colour }) => row.handHue ?? row.colour.hue;

  /** Each thread's colour alone. */
  const huesOf = async (threads: readonly Thread[]): Promise<ReadonlyMap<string, number>> => {
    const byProject = await projects([...new Set(threads.map((thread) => thread.projectId))]);
    const leads = await knownCoordinators();
    const rows = store.rows(threads.map((thread) => thread.id));
    return new Map(
      threads.map((thread) => {
        const project = byProject.get(thread.projectId);
        return [thread.id, hueOf(recordOf(thread, project, leads, rows.get(thread.id)))];
      }),
    );
  };

  const coversOf = async (threads: readonly Thread[]): Promise<Map<string, Cover>> => {
    const byProject = await projects([...new Set(threads.map((thread) => thread.projectId))]);
    const leads = await knownCoordinators();
    const rows = store.rows(threads.map((thread) => thread.id));
    const pictures = store.pictures([
      ...new Set(threads.flatMap((thread) => [thread.id, thread.projectId])),
    ]);
    const totals = store.totals(threads.map((thread) => thread.id));
    const written = new Map(
      [...new Set(threads.map(({ projectId }) => projectId))].map((id) => [id, countsOf(id)]),
    );
    return new Map(
      threads.map((thread) => {
        const row = recordOf(thread, byProject.get(thread.projectId), leads, rows.get(thread.id));
        const tiles = pickTiles(
          pictures.get(thread.id) ?? [],
          pictures.get(thread.projectId) ?? [],
        );
        return [
          thread.id,
          {
            threadId: thread.id,
            hue: hueOf(row),
            hueFrom: row.handHue === null ? row.colour.from : "hand",
            // Until its own are looked at, a project's would only make place for them.
            pictures: row.readAt === null ? [] : tiles.map(toTile),
            total:
              row.isWhole && row.readAt !== null && row.readAt !== INCOMPLETE
                ? (totals.get(thread.id) ?? 0)
                : null,
            turns: row.turns,
            createdAt: thread.createdAt,
            languages: languagesOf(row.changes, written.get(thread.projectId) ?? {}),
          },
        ];
      }),
    );
  };
  const toTile = ({ hash, width, height, from }: CoverPicture) => ({ hash, width, height, from });

  /** Lets go of the copies of a thread that don't show. */
  const keepTiles = (thread: Thread) => {
    const pictures = store.pictures([thread.id, thread.projectId]);
    const own = pictures.get(thread.id) ?? [];
    const pick = (of: readonly CoverPicture[]) =>
      pickTiles(of, pictures.get(thread.projectId) ?? []);
    // What shows without the chosen picture stays too, for when it is taken back.
    const without = pick(own.filter(({ from }) => from !== "hand"));
    store.keepOnly(thread.id, new Set([...pick(own), ...without].map(({ source }) => source)));
  };

  // ── Reading ───────────────────────────────────────────────────────────────
  /** A machine to read the thread's files on; null while it is away. */
  const hostOf = async (thread: Thread): Promise<string | null> => {
    const project = (await projects([thread.projectId])).get(thread.projectId);
    const source = project?.sources.find(({ isDefault }) => isDefault) ?? project?.sources[0];
    const connected = (await bb.sdk.hosts.list()).filter(({ status }) => status === "connected");
    const wanted = thread.environmentHostId ?? source?.hostId;
    if (wanted === undefined) return connected[0]?.id ?? null;
    return connected.some(({ id }) => id === wanted) ? wanted : null;
  };

  const copy = async (thread: Thread, source: string, hostId: string): Promise<CopyResult> => {
    const options = { hostId, timeoutMs: COPY_TIMEOUT_MS, signal: deps.signal };
    const attachment = readAttachment(source);
    if (attachment === null) return deps.host.call("copyPicture", { path: source }, options);
    const file = await bb.sdk.projects.attachments
      .read({ ...attachment, signal: deps.signal })
      .catch((error: unknown) => {
        if (error instanceof BbHttpError && error.status === 404) return null;
        throw error;
      });
    if (file === null) return { state: "gone" };
    if (file.sizeBytes > MAX_ATTACHMENT_BYTES) return { state: "no" };
    const data = Buffer.from(file.bytes).toString("base64");
    return deps.host.call("copyPicture", { data }, options);
  };

  /** What was asked of the thread since the last read, and with which pictures. */
  const readRequests = async (thread: Thread, row: CoverRow): Promise<FoundPicture[]> => {
    const found: FoundPicture[] = [];
    for (let page = 0; page < REQUEST_PAGES && !deps.signal.aborted; page++) {
      const events = await bb.sdk.threads.events.list({
        threadId: thread.id,
        types: ["client/turn/requested"],
        afterSeq: row.readSeq,
        order: "asc",
        limit: 100,
        signal: deps.signal,
      });
      row.turns = addTurns(
        row.turns,
        events.map(({ createdAt }) => createdAt),
      );
      for (const event of events) {
        found.push(...requestPictures(event.data, thread.projectId, event.createdAt));
      }
      row.readSeq = events.at(-1)?.seq ?? row.readSeq;
      if (events.length < 100) break;
      await pause();
    }
    return found;
  };

  const readAnswers = async (thread: Thread, row: CoverRow): Promise<FoundPicture[]> => {
    const found: FoundPicture[] = [];
    const seen: unknown[] = [];
    // All at once: the newest page comes first, and what was counted before is told by its place.
    const count = () => {
      row.changes = addChanges(row.changes, seen, thread.environmentPath);
    };
    const isFirst = row.readAt === null || row.readAt === INCOMPLETE;
    // Later reads end where the one before began.
    const from = isFirst ? 0 : (row.changes?.seq ?? 0);
    let before: { beforeAnchorSeq: number; beforeAnchorId: string } | undefined;
    for (let page = 0; page < TIMELINE.pages && !deps.signal.aborted; page++) {
      const { rows, timelinePage } = await bb.sdk.threads.timeline({
        threadId: thread.id,
        segmentLimit: TIMELINE.turns,
        deferContent: true,
        // Else finished turns come without what was done in them, unless the user has them open.
        includeNestedRows: true,
        ...before,
        signal: deps.signal,
      });
      found.push(...timelinePictures(rows));
      seen.push(...rows);
      const older = timelinePage.olderCursor;
      if (older === null || older.anchorSeq <= from) {
        count();
        return found;
      }
      before = { beforeAnchorSeq: older.anchorSeq, beforeAnchorId: older.anchorId };
      await pause();
    }
    if (isFirst) row.isWhole = false;
    count();
    return found;
  };

  /** Answers whether the project's pictures are others than before. */
  const readProject = async (project: Project | undefined): Promise<boolean> => {
    const source = project?.sources.find(({ isDefault }) => isDefault) ?? project?.sources[0];
    if (!project || !source || project.kind === "personal") return false;
    const known = store.projectRead(project.id);
    const now = Date.now();
    if (known !== null && now - known.readAt < PROJECT_AGE_MS) return false;
    // Written first, so that one that fails isn't asked again at once.
    store.writeProject(project.id, known?.key ?? null, now);
    const { key, pictures } = await deps.host.call(
      "projectPictures",
      { cwd: source.path, known: known?.key ?? null },
      { hostId: source.hostId, timeoutMs: PROJECT_TIMEOUT_MS, signal: deps.signal },
    );
    const before = store.pictures([project.id]).size;
    if (pictures !== null) {
      store.dropPictures(project.id);
      for (const [index, picture] of pictures.entries()) {
        await store.keep(project.id, { ...picture, at: index }, picture.copy);
      }
    }
    store.writeProject(project.id, key, now);
    return pictures !== null && before + pictures.length > 0;
  };

  // ── What projects are written in ──────────────────────────────────────────
  const languageKeySchema = z.object({
    commit: z.string().nullable(),
    counts: languageCountsSchema,
  });
  const languagesRead = (projectId: string) => {
    const read = store.projectRead(LANGUAGES + projectId);
    if (read === null || read.key === null) return null;
    return languageKeySchema.safeParse(JSON.parse(read.key)).data ?? null;
  };
  const countsOf = (projectId: string): LanguageCounts => languagesRead(projectId)?.counts ?? {};

  /** Asks the project's machine, once a day. */
  const readLanguages = async (project: Project, connected: ReadonlySet<string>) => {
    const source = project.sources.find(({ isDefault }) => isDefault) ?? project.sources[0];
    if (!source || project.kind === "personal" || !connected.has(source.hostId)) return;
    const name = LANGUAGES + project.id;
    const now = Date.now();
    if (now - (store.projectRead(name)?.readAt ?? 0) < LANGUAGES_AGE_MS) return;
    const known = languagesRead(project.id);
    // Written first, so that one that fails isn't asked again at once.
    store.writeProject(name, known === null ? null : JSON.stringify(known), now);
    try {
      const { commit, counts } = await deps.host.call(
        "projectLanguages",
        { cwd: source.path, known: known?.commit ?? null },
        { hostId: source.hostId, timeoutMs: LANGUAGES_TIMEOUT_MS, signal: deps.signal },
      );
      if (counts === null) return;
      store.writeProject(name, JSON.stringify({ commit, counts }), now);
      // Coordinators' rows have their covers in them.
      changed(true);
    } catch (error) {
      if (deps.signal.aborted) return;
      bb.log.warn(`covers: languages of ${project.id} could not be read: ${String(error)}`);
    }
    await pause();
  };
  const connectedHosts = async () =>
    new Set(
      (await bb.sdk.hosts.list())
        .filter(({ status }) => status === "connected")
        .map(({ id }) => id),
    );
  const readAllLanguages = async () => {
    const all = await projects();
    const connected = await connectedHosts();
    for (const project of all.values()) {
      if (deps.signal.aborted) return;
      await readLanguages(project, connected);
    }
    store.keepOwners(LANGUAGES, new Set([...all.keys()].map((id) => LANGUAGES + id)));
  };

  const failures = new Map<string, number>();
  /** Null if it failed twice, which says nothing about the picture. */
  const tryCopy = async (
    thread: Thread,
    source: string,
    hostId: string,
  ): Promise<CopyResult | null> => {
    const id = `${thread.id} ${source}`;
    try {
      const result = await copy(thread, source, hostId).catch(async (error: unknown) => {
        if (deps.signal.aborted) throw error;
        await new Promise((resolve) => setTimeout(resolve, RETRY_MS));
        return copy(thread, source, hostId);
      });
      failures.delete(id);
      return result;
    } catch (error) {
      if (deps.signal.aborted) return null;
      const count = (failures.get(id) ?? 0) + 1;
      bb.log.warn(`covers: a picture of ${thread.id} could not be copied: ${String(error)}`);
      if (count < MOST_FAILURES) failures.set(id, count);
      else failures.delete(id);
      return count < MOST_FAILURES ? null : { state: "no" };
    }
  };

  /**
   * Copies a thread's new pictures: the best first, and no more than can show.
   * Answers whether all are dealt with.
   */
  const copyNew = async (thread: Thread, news: readonly FoundPicture[]): Promise<boolean> => {
    let failed = 0;
    const good = (store.pictures([thread.id]).get(thread.id) ?? []).filter((one) => !isPoor(one));
    let hostId: string | null = null;
    for (const place of [ORIGIN_ORDER.shown, ORIGIN_ORDER.agent]) {
      const better = good.filter((one) => ORIGIN_ORDER[one.from] < place).length;
      let made = 0;
      let tries = 0;
      for (const picture of news.filter((one) => ORIGIN_ORDER[one.from] === place)) {
        let result: CopyResult | null = { state: "no" };
        if (better + made < COVER_TILES && tries < TRIES_PER_READ) {
          hostId ??= await hostOf(thread);
          if (hostId === null) throw new Error("its machine is away");
          tries += 1;
          result = await tryCopy(thread, picture.source, hostId);
          if (deps.signal.aborted) return false;
          await pause();
          if (result === null) {
            failed += 1;
            // The next ones would each wait as long for a machine that doesn't answer.
            if (failed === MOST_IN_A_READ) return false;
            continue;
          }
        }
        const copied = result.state === "copied" ? result.copy : null;
        // One shown again whose file is gone by now stays as it was.
        if (copied === null && store.known(thread.id, picture.source) !== null) continue;
        await store.keep(thread.id, picture, copied);
        if (copied !== null) {
          made += 1;
          const kept = store.pictures([thread.id]).get(thread.id) ?? [];
          good.push(...kept.filter((one) => one.source === picture.source && !isPoor(one)));
        }
      }
    }
    return failed === 0;
  };

  /** Reads what's new in a thread. */
  const readThread = async (thread: Thread) => {
    const project = (await projects([thread.projectId])).get(thread.projectId);
    const row = recordOf(thread, project, await knownCoordinators());
    const { readSeq, turns, changes } = row;
    if (row.readAt === thread.latestAttentionAt) return;
    const found = [...(await readRequests(thread, row)), ...(await readAnswers(thread, row))];
    if (deps.signal.aborted) return;
    const bySource = new Map<string, FoundPicture>();
    for (const picture of found) {
      const known = bySource.get(picture.source) ?? store.known(thread.id, picture.source);
      if (known === null || isNewer(picture, known)) bySource.set(picture.source, picture);
    }
    const news = [...bySource.values()].sort((one, other) => other.at - one.at);
    const isDone = await copyNew(thread, news);
    const hasNewProject = await readProject(project).catch((error: unknown) => {
      if (!deps.signal.aborted) {
        bb.log.warn(`covers: pictures of ${thread.projectId} failed: ${String(error)}`);
      }
      return false;
    });
    if (deps.signal.aborted) return;
    if (isGone) {
      store.forgetThread(thread.id);
      return store.tidy(Date.now());
    }
    store.write({
      ...row,
      // What was chosen meanwhile stays.
      handHue: store.row(thread.id).handHue,
      readAt: thread.latestAttentionAt,
      settledAt: thread.archivedAt,
      // The next read, in an hour at the latest, finds all of it again.
      ...(!isDone && { readSeq, turns, changes, readAt: INCOMPLETE }),
    });
    keepTiles(thread);
    changed(hasNewProject || isCoordinator(thread));
  };

  const waiting = new Set<string>();
  let reading: string | null = null;
  /** Whether the thread was deleted while it was being read. */
  let isGone = false;
  let working: Promise<void> | null = null;
  const findThread = async (threadId: string): Promise<Thread | undefined> => {
    const find = (archived: boolean) =>
      bb.sdk.threads.list({ threadIds: [threadId], archived, includeHidden: true, limit: 1 });
    return (await find(false))[0] ?? (await find(true))[0];
  };
  const work = (): Promise<void> => {
    working ??= (async () => {
      try {
        for (const threadId of waiting) {
          if (deps.signal.aborted) return;
          waiting.delete(threadId);
          reading = threadId;
          isGone = false;
          try {
            const thread = await findThread(threadId);
            if (thread && thread.deletedAt === null) await readThread(thread);
          } catch (error) {
            if (deps.signal.aborted) return;
            bb.log.warn(`covers: ${threadId} could not be read: ${String(error)}`);
          }
          await pause();
        }
      } finally {
        reading = null;
        working = null;
      }
    })();
    return working;
  };
  const enqueue = (threadIds: Iterable<string>) => {
    for (const id of threadIds) waiting.add(id);
    return waiting.size > 0 && !deps.signal.aborted ? work() : Promise.resolve();
  };
  /** Gives threads their colour, and reads the open ones that have news since they were read. */
  const catchUp = async () => {
    const open = await listOpen();
    await coversOf(open);
    const rows = store.rows(open.map((thread) => thread.id));
    await Promise.all([
      readAllLanguages(),
      enqueue(
        open
          .filter((thread) => thread.visibility === "visible" && thread.deletedAt === null)
          .filter((thread) => rows.get(thread.id)?.readAt !== thread.latestAttentionAt)
          .sort((one, other) => other.latestAttentionAt - one.latestAttentionAt)
          .map((thread) => thread.id),
      ),
    ]);
  };

  bb.events.on("thread.created", async ({ thread }) => {
    try {
      const project = (await projects([thread.projectId])).get(thread.projectId);
      recordOf(thread, project, await knownCoordinators());
      changed(false);
      if (project !== undefined && store.projectRead(LANGUAGES + project.id) === null) {
        await readLanguages(project, await connectedHosts());
      }
    } catch (error) {
      // The next list gives it one.
      if (!deps.signal.aborted) {
        bb.log.warn(`covers: ${thread.id} has no colour yet: ${String(error)}`);
      }
    }
  });
  bb.events.on("thread.idle", ({ thread }) => {
    if (thread.visibility === "visible") void enqueue([thread.id]);
  });
  bb.events.on("thread.archived", ({ thread }) => store.markSettled(thread.id, Date.now()));
  bb.events.on("thread.unarchived", ({ thread }) => store.markSettled(thread.id, null));
  bb.events.on("thread.deleted", ({ thread }) => {
    waiting.delete(thread.id);
    if (reading === thread.id) isGone = true;
    if (!store.rows([thread.id]).has(thread.id)) return;
    store.forgetThread(thread.id);
    void store.tidy(Date.now());
    changed(isCoordinator(thread));
  });
  bb.background.schedule("covers", "41 * * * *", async () => {
    await catchUp();
    await store.tidy(Date.now());
  });
  const first = setTimeout(() => {
    void catchUp().catch((error: unknown) => {
      if (!deps.signal.aborted) bb.log.warn(`covers: first read failed: ${String(error)}`);
    });
  }, 20_000);
  first.unref();
  deps.signal.addEventListener(
    "abort",
    () => {
      clearTimeout(first);
      if (telling !== null) clearTimeout(telling);
    },
    { once: true },
  );

  bb.http.route("GET", `/${COVER_PICTURE_PATH}`, async (c) => {
    const bytes = await store.read(c.req.query("hash") ?? "");
    if (bytes === null) return c.text("Not found", 404);
    return new Response(new Uint8Array(bytes), {
      headers: {
        "content-type": "image/jpeg",
        "cache-control": "private, max-age=31536000, immutable",
        "x-content-type-options": "nosniff",
      },
    });
  });

  // ── Choosing ──────────────────────────────────────────────────────────────
  const setCover = async (input: {
    threadId: string;
    picture?: string | null | undefined;
    hue?: number | null | undefined;
  }): Promise<{ ok: boolean; reason?: string; cover?: Cover }> => {
    const thread = await findThread(input.threadId);
    if (!thread || thread.deletedAt !== null) return { ok: false, reason: "No such thread." };
    let chosen: { source: string; from: PictureOrigin; at: number } | null = null;
    let made: CopyResult | null = null;
    if (typeof input.picture === "string") {
      const shown = store.pictures([thread.id, thread.projectId]);
      const known = [...shown.values()].flat().find(({ hash }) => hash === input.picture);
      const path = /^(?:[/~]|[A-Za-z]:[\\/])/u.test(input.picture);
      const source =
        known?.source ?? (path ? input.picture : attachmentSource(thread.projectId, input.picture));
      if (known) {
        const bytes = await store.read(known.hash);
        if (bytes) {
          made = {
            state: "copied",
            copy: {
              jpeg: bytes.toString("base64"),
              width: known.width,
              height: known.height,
              fullWidth: known.width,
              fullHeight: known.height,
              hue: known.hue,
              isFlat: known.isFlat,
            },
          };
        }
      } else {
        const hostId = await hostOf(thread);
        made = hostId === null ? null : await copy(thread, source, hostId).catch(() => null);
      }
      if (made?.state !== "copied") {
        return {
          ok: false,
          reason:
            made?.state === "no"
              ? "That is no picture, or too small for a cover."
              : "That picture could not be read.",
        };
      }
      chosen = { source: `hand:${source}`, from: "hand", at: Date.now() };
    }
    await listOpen();
    const project = (await projects([thread.projectId])).get(thread.projectId);
    recordOf(thread, project, await knownCoordinators());
    if (input.picture !== undefined) {
      store.dropHand(thread.id);
      if (chosen && made?.state === "copied") await store.keep(thread.id, chosen, made.copy);
    }
    if (input.hue !== undefined) store.write({ ...store.row(thread.id), handHue: input.hue });
    keepTiles(thread);
    changed(isCoordinator(thread), true);
    return { ok: true, cover: (await coversOf([thread])).get(thread.id)! };
  };

  const handlers = {
    async listCovers({ threadIds }: { threadIds?: string[] | undefined }) {
      const open = await listOpen();
      const wanted = threadIds === undefined ? null : new Set(threadIds);
      const threads = open.filter((thread) =>
        wanted === null ? thread.visibility === "visible" : wanted.delete(thread.id),
      );
      if (wanted !== null && wanted.size > 0) {
        threads.push(
          ...(await bb.sdk.threads.list({
            threadIds: [...wanted],
            archived: true,
            includeHidden: true,
            limit: 500,
          })),
        );
      }
      const covers = await coversOf(threads);
      return {
        picturePath: `/api/v1/plugins/${bb.pluginId}/http/${COVER_PICTURE_PATH}?hash=`,
        covers: [...covers.values()],
      };
    },
    setCover,
  };

  const commands = {
    cover: cliCommand({
      summary:
        "Show a thread's cover, or choose it: --picture takes a file or the hash of one it shows, --hue a hue from 0 to 359, and auto goes back to what the thread had.",
      positionals: [
        { name: "threadId", description: "Defaults to the thread this command runs from." },
      ],
      options: {
        picture: {
          type: "string",
          description: "A file on the thread's machine, a hash, or auto.",
        },
        hue: { type: "string", description: "0 to 359 (OKLCH), or auto." },
        json: { type: "boolean", description: "Print the cover as JSON." },
      },
      async run({ positionals, options }, context) {
        const threadId = positionals.threadId ?? context.threadId;
        const fail = (message: string, code: string) =>
          new PluginCliError(message, { code, exitCode: 2 });
        if (threadId === undefined) {
          throw fail("Pass a thread id or run this command from a thread.", "missing_thread");
        }
        const hue =
          options.hue === undefined
            ? undefined
            : options.hue.trim() === "auto"
              ? null
              : Number(options.hue);
        if (typeof hue === "number" && !(Number.isInteger(hue) && hue >= 0 && hue <= 359)) {
          throw fail("--hue takes a whole number from 0 to 359, or auto.", "invalid_hue");
        }
        const picture = options.picture?.trim() === "auto" ? null : options.picture?.trim();
        let cover: Cover | undefined;
        if (hue === undefined && picture === undefined) {
          cover = (await handlers.listCovers({ threadIds: [threadId] })).covers[0];
          if (cover === undefined) throw fail("No such thread.", "missing_thread");
        } else {
          const result = await setCover({ threadId, picture, hue });
          if (!result.ok || !result.cover) {
            throw new PluginCliError(result.reason ?? "That didn't work.", { code: "not_set" });
          }
          cover = result.cover;
        }
        if (options.json) return { exitCode: 0, stdout: `${JSON.stringify(cover, null, 2)}\n` };
        return {
          exitCode: 0,
          stdout: `${[
            `Hue ${cover.hue} (${cover.hueFrom})`,
            ...(cover.languages.length === 0
              ? []
              : [
                  `Written in ${cover.languages
                    .map(({ name, share }) => `${name} ${Math.round(share * 100)} %`)
                    .join(", ")}`,
                ]),
            ...cover.pictures.map(
              ({ hash, width, height, from }) => `${hash}  ${width} x ${height}  ${from}`,
            ),
            ...(cover.pictures.length === 0 ? ["No pictures"] : []),
          ].join("\n")}\n`,
        };
      },
    }),
  };

  /** Each thread's colour, thumbnail and languages, for lists that name threads. */
  const looksOf = async (threads: readonly Thread[]) =>
    [...(await coversOf(threads)).values()].map(
      ({ threadId, hue, pictures, createdAt, languages }) => ({
        threadId,
        hue,
        createdAt,
        languages,
        // Its project's would be the same for all threads there.
        picture: pictures.find(({ from }) => from !== "readme" && from !== "repo")?.hash ?? null,
      }),
    );

  return { handlers, commands, coversOfCoordinators, looksOf, huesOf, store };
}
