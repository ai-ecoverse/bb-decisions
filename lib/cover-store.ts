// Keeps covers: what each thread and project shows in the plugin's database, and the
// small copies as files beside it, named by what is in them. Server only.
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import type { PictureCopy, PictureOrigin } from "./covers-contract.ts";
import { changesSchema, type Changes } from "./languages.ts";
import { turnsSchema, type Colour, type CoverPicture, type Turns } from "./covers.ts";

type Database = ReturnType<BbPluginApi["storage"]["database"]>;

export const coverMigrations = [
  `CREATE TABLE IF NOT EXISTS covers (
     thread_id    TEXT PRIMARY KEY,
     read_seq     INTEGER NOT NULL DEFAULT 0,
     read_at      INTEGER,
     turns        TEXT,
     source       TEXT,
     hue          INTEGER,
     hue_from     TEXT,
     hand_hue     INTEGER,
     pinned_hue   INTEGER,
     is_whole     INTEGER NOT NULL DEFAULT 1,
     settled_at   INTEGER
   )`,
  `CREATE TABLE IF NOT EXISTS cover_projects (
     project_id   TEXT PRIMARY KEY,
     key          TEXT,
     read_at      INTEGER NOT NULL
   )`,
  // Of a thread or of a project. Without a hash it was looked at and is no picture
  // for a cover, or its copy made room for better ones.
  `CREATE TABLE IF NOT EXISTS cover_pictures (
     owner        TEXT NOT NULL,
     source       TEXT NOT NULL,
     origin       TEXT NOT NULL,
     at           INTEGER NOT NULL,
     hash         TEXT,
     width        INTEGER,
     height       INTEGER,
     hue          INTEGER,
     is_flat      INTEGER,
     bytes        INTEGER,
     PRIMARY KEY (owner, source)
   )`,
  `CREATE INDEX IF NOT EXISTS cover_pictures_hash ON cover_pictures (hash)`,
];

/**
 * What an agent showed used to be left without a copy where the user had sent enough,
 * however old. Open threads are read once more for it; until then they keep what they have.
 */
export const newestCoversMigrations = [
  `DELETE FROM cover_pictures WHERE hash IS NULL AND origin IN ('user', 'shown')
     AND owner IN (SELECT thread_id FROM covers WHERE settled_at IS NULL)`,
  `UPDATE covers SET read_seq = 0, read_at = 0, turns = NULL
     WHERE settled_at IS NULL AND read_at IS NOT NULL`,
];

/** A pinned coordinator used to have a colour of its own only while pinned. It stays now. */
export const lastingColourMigrations = [
  `UPDATE covers SET hue = pinned_hue, hue_from = 'pinned', pinned_hue = NULL
     WHERE pinned_hue IS NOT NULL`,
];

/** Open threads are read once more, for what they changed so far. */
export const languageMigrations = [
  `ALTER TABLE covers ADD COLUMN changes TEXT`,
  `UPDATE covers SET read_at = 0 WHERE settled_at IS NULL AND read_at IS NOT NULL`,
];

export const COVER_LIMITS = {
  /** All copies together. */
  bytes: 150 * 1_048_576,
  /** How long a settled thread keeps its pictures. */
  settledMs: 90 * 86_400_000,
  /** How many of a thread's pictures are remembered. */
  sources: 2_000,
} as const;

export interface CoverRow {
  threadId: string;
  readSeq: number;
  /** The thread's last news when it was read; null before the first time. */
  readAt: number | null;
  turns: Turns | null;
  /** The files it changed, by language; null before the first time. */
  changes: Changes | null;
  /** Given once, and never again; null for a thread that nobody listed yet. */
  colour: Colour | null;
  /** The user's choice, which goes before it. */
  handHue: number | null;
  isWhole: boolean;
  settledAt: number | null;
}

/** Whose own small picture it is: a project's, or a repository owner's icon. */
export interface TileCopy {
  source: string;
  hash: string;
  width: number;
  height: number;
}

interface DbCover {
  thread_id: string;
  read_seq: number;
  read_at: number | null;
  turns: string | null;
  changes: string | null;
  hue: number | null;
  hue_from: string | null;
  hand_hue: number | null;
  is_whole: number;
  settled_at: number | null;
}
interface DbPicture {
  owner: string;
  source: string;
  origin: PictureOrigin;
  at: number;
  hash: string;
  width: number;
  height: number;
  hue: number | null;
  is_flat: number;
}

const emptyRow = (threadId: string): CoverRow => ({
  threadId,
  readSeq: 0,
  readAt: null,
  turns: null,
  changes: null,
  colour: null,
  handHue: null,
  isWhole: true,
  settledAt: null,
});

const toRow = (row: DbCover): CoverRow => ({
  threadId: row.thread_id,
  readSeq: row.read_seq,
  readAt: row.read_at,
  turns: row.turns === null ? null : (turnsSchema.safeParse(JSON.parse(row.turns)).data ?? null),
  changes:
    row.changes === null ? null : (changesSchema.safeParse(JSON.parse(row.changes)).data ?? null),
  colour:
    row.hue === null || row.hue_from === null
      ? null
      : { hue: row.hue, from: row.hue_from as Colour["from"] },
  handHue: row.hand_hue,
  isWhole: row.is_whole === 1,
  settledAt: row.settled_at,
});

const toPicture = (row: DbPicture): CoverPicture => ({
  source: row.source,
  from: row.origin,
  at: row.at,
  hash: row.hash,
  width: row.width,
  height: row.height,
  hue: row.hue,
  isFlat: row.is_flat === 1,
});

const HASH = /^[0-9a-f]{24}$/u;

export function createCoverStore(db: Database, folder: () => string) {
  const fileOf = (hash: string) => join(folder(), "covers", `${hash}.jpg`);
  const inList = (count: number) => Array.from({ length: count }, () => "?").join(",");

  const all = <T>(sql: (marks: string) => string, ids: readonly string[]): T[] => {
    const rows: T[] = [];
    for (let index = 0; index < ids.length; index += 500) {
      const part = ids.slice(index, index + 500);
      rows.push(...(db.prepare(sql(inList(part.length))).all(...part) as T[]));
    }
    return rows;
  };

  let last: Promise<unknown> = Promise.resolve();
  /** Files are written and cleared one after the other. */
  const inTurn = <T>(run: () => Promise<T>): Promise<T> => {
    const next = last.then(run, run);
    last = next.catch(() => undefined);
    return next;
  };

  const store = {
    rows(threadIds: readonly string[]): Map<string, CoverRow> {
      const found = all<DbCover>(
        (marks) => `SELECT * FROM covers WHERE thread_id IN (${marks})`,
        threadIds,
      );
      return new Map(found.map((row) => [row.thread_id, toRow(row)]));
    },
    row(threadId: string): CoverRow {
      return store.rows([threadId]).get(threadId) ?? emptyRow(threadId);
    },
    write(row: CoverRow) {
      db.prepare(
        `INSERT OR REPLACE INTO covers
           (thread_id, read_seq, read_at, turns, changes, hue, hue_from, hand_hue, is_whole, settled_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        row.threadId,
        row.readSeq,
        row.readAt,
        row.turns === null ? null : JSON.stringify(row.turns),
        row.changes === null ? null : JSON.stringify(row.changes),
        row.colour?.hue ?? null,
        row.colour?.from ?? null,
        row.handHue,
        Number(row.isWhole),
        row.settledAt,
      );
    },
    /** The pictures with a copy, by the thread or project they are of. */
    pictures(owners: readonly string[]): Map<string, CoverPicture[]> {
      const byOwner = new Map<string, CoverPicture[]>();
      const found = all<DbPicture>(
        (marks) => `SELECT * FROM cover_pictures WHERE owner IN (${marks}) AND hash IS NOT NULL`,
        owners,
      );
      for (const row of found) {
        byOwner.set(row.owner, [...(byOwner.get(row.owner) ?? []), toPicture(row)]);
      }
      return byOwner;
    },
    /** How many pictures each thread is known to have, copied or not. */
    totals(threadIds: readonly string[]): Map<string, number> {
      const found = all<{ owner: string; total: number }>(
        (marks) =>
          `SELECT owner, COUNT(*) AS total FROM cover_pictures
           WHERE owner IN (${marks}) AND origin != 'hand' GROUP BY owner`,
        threadIds,
      );
      return new Map(found.map(({ owner, total }) => [owner, total]));
    },
    /** What is known of a picture, copied or not. */
    known(owner: string, source: string): Pick<CoverPicture, "from" | "at"> | null {
      const row = db
        .prepare(`SELECT origin, at FROM cover_pictures WHERE owner = ? AND source = ?`)
        .get(owner, source) as Pick<DbPicture, "origin" | "at"> | undefined;
      return row == null ? null : { from: row.origin, at: row.at };
    },
    /** Keeps a copy, or, without one, that there is none to be had. */
    keep(
      owner: string,
      { source, from, at }: { source: string; from: PictureOrigin | "social" | "icon"; at: number },
      copy: PictureCopy | null,
    ): Promise<string | null> {
      return inTurn(async () => {
        let hash: string | null = null;
        let size: number | null = null;
        if (copy !== null) {
          const bytes = Buffer.from(copy.jpeg, "base64");
          size = bytes.length;
          hash = createHash("sha256").update(bytes).digest("hex").slice(0, 24);
          const file = fileOf(hash);
          if (!existsSync(file)) {
            await mkdir(join(folder(), "covers"), { recursive: true, mode: 0o700 });
            await writeFile(`${file}.new`, bytes, { mode: 0o600 });
            await rename(`${file}.new`, file);
          }
        }
        db.prepare(
          `INSERT OR REPLACE INTO cover_pictures
           (owner, source, origin, at, hash, width, height, hue, is_flat, bytes)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        ).run(
          owner,
          source,
          from,
          at,
          hash,
          copy?.width ?? null,
          copy?.height ?? null,
          copy?.hue ?? null,
          copy === null ? null : Number(copy.isFlat),
          size,
        );
        return hash;
      });
    },
    /** Lets go of an owner's copies that no longer show; what they were is kept. */
    keepOnly(owner: string, sources: ReadonlySet<string>) {
      for (const { source } of store.pictures([owner]).get(owner) ?? []) {
        if (sources.has(source)) continue;
        db.prepare(`UPDATE cover_pictures SET hash = NULL WHERE owner = ? AND source = ?`).run(
          owner,
          source,
        );
      }
      db.prepare(
        `DELETE FROM cover_pictures WHERE owner = ? AND hash IS NULL AND source NOT IN (
           SELECT source FROM cover_pictures WHERE owner = ? ORDER BY at DESC LIMIT ?)`,
      ).run(owner, owner, COVER_LIMITS.sources);
    },
    dropHand(threadId: string) {
      db.prepare(`DELETE FROM cover_pictures WHERE owner = ? AND origin = 'hand'`).run(threadId);
    },
    projectRead(projectId: string): { key: string | null; readAt: number } | null {
      const row = db
        .prepare(`SELECT key, read_at FROM cover_projects WHERE project_id = ?`)
        .get(projectId) as { key: string | null; read_at: number } | undefined;
      return row == null ? null : { key: row.key, readAt: row.read_at };
    },
    writeProject(projectId: string, key: string | null, readAt: number) {
      db.prepare(
        `INSERT OR REPLACE INTO cover_projects (project_id, key, read_at) VALUES (?, ?, ?)`,
      ).run(projectId, key, readAt);
    },
    /** The one picture of each owner that has one. */
    tiles(owners: readonly string[]): Map<string, TileCopy> {
      const found = all<TileCopy & { owner: string }>(
        (marks) =>
          `SELECT owner, source, hash, width, height FROM cover_pictures
           WHERE owner IN (${marks}) AND hash IS NOT NULL ORDER BY at`,
        owners,
      );
      return new Map(found.map(({ owner, ...tile }) => [owner, tile]));
    },
    /** Keeps this one alone; the one before goes only once it's there. */
    async replaceTile(
      owner: string,
      picture: { source: string; from: "social" | "readme" | "icon"; at: number },
      copy: PictureCopy,
    ): Promise<string | null> {
      const hash = await store.keep(owner, picture, copy);
      db.prepare(`DELETE FROM cover_pictures WHERE owner = ? AND source != ?`).run(
        owner,
        picture.source,
      );
      return hash;
    },
    /** Forgets all whose name begins so, but for these. */
    keepOwners(prefix: string, owners: ReadonlySet<string>) {
      const begins = `substr(%, 1, ${prefix.length}) = ?`;
      const kept = db
        .prepare(
          `SELECT owner FROM cover_pictures WHERE ${begins.replace("%", "owner")}
           UNION SELECT project_id FROM cover_projects WHERE ${begins.replace("%", "project_id")}`,
        )
        .all(prefix, prefix) as Array<{ owner: string }>;
      for (const { owner } of kept) {
        if (owners.has(owner)) continue;
        store.dropPictures(owner);
        db.prepare(`DELETE FROM cover_projects WHERE project_id = ?`).run(owner);
      }
    },
    dropPictures(owner: string) {
      db.prepare(`DELETE FROM cover_pictures WHERE owner = ?`).run(owner);
    },
    forgetThread(threadId: string) {
      store.dropPictures(threadId);
      db.prepare(`DELETE FROM covers WHERE thread_id = ?`).run(threadId);
    },
    markSettled(threadId: string, at: number | null) {
      db.prepare(`UPDATE covers SET settled_at = ? WHERE thread_id = ?`).run(at, threadId);
    },
    async read(hash: string): Promise<Buffer | null> {
      if (!HASH.test(hash)) return null;
      const known = db.prepare(`SELECT 1 FROM cover_pictures WHERE hash = ? LIMIT 1`).get(hash);
      return known == null ? null : await readFile(fileOf(hash)).catch(() => null);
    },
    /**
     * Keeps within the limits: settled threads lose their pictures with age, and
     * the longest settled, then the longest quiet ones, when all take too much.
     * All keep their colour and what they're written in.
     */
    tidy(now: number, limits: { bytes: number; settledMs: number } = COVER_LIMITS): Promise<void> {
      return inTurn(async () => {
        const old = db
          .prepare(
            `SELECT thread_id FROM covers
             WHERE settled_at IS NOT NULL AND settled_at < ? AND read_at IS NOT NULL`,
          )
          .all(now - limits.settledMs) as Array<{ thread_id: string }>;
        for (const { thread_id } of old) {
          store.dropPictures(thread_id);
          const { colour, handHue, settledAt, changes } = store.row(thread_id);
          store.write({ ...emptyRow(thread_id), colour, handHue, settledAt, changes });
        }
        const held = () =>
          (
            db
              .prepare(
                `SELECT COALESCE(SUM(bytes), 0) AS bytes FROM
                 (SELECT hash, MAX(bytes) AS bytes FROM cover_pictures
                  WHERE hash IS NOT NULL GROUP BY hash)`,
              )
              .get() as { bytes: number }
          ).bytes;
        const quietest = db
          .prepare(`SELECT thread_id FROM covers ORDER BY settled_at IS NULL, settled_at, read_at`)
          .all() as Array<{ thread_id: string }>;
        for (const { thread_id } of quietest) {
          if (held() <= limits.bytes) break;
          db.prepare(`UPDATE cover_pictures SET hash = NULL WHERE owner = ?`).run(thread_id);
        }
        const shown = new Set(
          (
            db
              .prepare(`SELECT DISTINCT hash FROM cover_pictures WHERE hash IS NOT NULL`)
              .all() as Array<{ hash: string }>
          ).map(({ hash }) => `${hash}.jpg`),
        );
        const files = await readdir(join(folder(), "covers")).catch((): string[] => []);
        for (const file of files) {
          if (!shown.has(file)) await rm(join(folder(), "covers", file), { force: true });
        }
      });
    },
  };
  return store;
}
export type CoverStore = ReturnType<typeof createCoverStore>;
