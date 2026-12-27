// Keeps what topics are found from, and what was found, in the plugin's database: of each
// thread its first message, what the user wrote to it and when it worked. Server only.
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";
import { findingsSchema, type StoredFindings } from "./topic-search.ts";

type Database = ReturnType<BbPluginApi["storage"]["database"]>;

export const topicMigrations = [
  `CREATE TABLE IF NOT EXISTS topic_threads (
     thread_id      TEXT PRIMARY KEY,
     read_seq       INTEGER NOT NULL,
     read_at        INTEGER NOT NULL,
     brief          TEXT NOT NULL,
     typed          TEXT NOT NULL,
     hours          TEXT NOT NULL,
     is_coordinator INTEGER NOT NULL
   )`,
  // One row: what was found the last time.
  `CREATE TABLE IF NOT EXISTS topic_findings (
     id             INTEGER PRIMARY KEY CHECK (id = 1),
     findings       TEXT NOT NULL
   )`,
  // Names that the small model gave, with the threads each was given for.
  `CREATE TABLE IF NOT EXISTS topic_names (
     thread_ids     TEXT PRIMARY KEY,
     name           TEXT NOT NULL,
     is_mixed       INTEGER NOT NULL,
     used_at        INTEGER NOT NULL
   )`,
];

export interface TopicThread {
  threadId: string;
  /** The last event that was read. */
  readSeq: number;
  /** The thread's last news when it was read. */
  readAt: number;
  brief: string;
  typed: Array<{ at: number; text: string }>;
  hours: number[];
  /** Once a coordinator, always one here: its thread is about everything. */
  isCoordinator: boolean;
}

export interface TopicName {
  threadIds: string[];
  name: string;
  isMixed: boolean;
}

interface DbThread {
  thread_id: string;
  read_seq: number;
  read_at: number;
  brief: string;
  typed: string;
  hours: string;
  is_coordinator: number;
}

const typedSchema = z.array(z.object({ at: z.number(), text: z.string() }));
const hoursSchema = z.array(z.number());
const idsSchema = z.array(z.string());

export function createTopicStore(db: Database) {
  return {
    threads(): Map<string, TopicThread> {
      const rows = db.prepare(`SELECT * FROM topic_threads`).all() as DbThread[];
      return new Map(
        rows.map((row) => [
          row.thread_id,
          {
            threadId: row.thread_id,
            readSeq: row.read_seq,
            readAt: row.read_at,
            brief: row.brief,
            typed: typedSchema.parse(JSON.parse(row.typed)),
            hours: hoursSchema.parse(JSON.parse(row.hours)),
            isCoordinator: row.is_coordinator === 1,
          },
        ]),
      );
    },
    writeThread(row: TopicThread) {
      db.prepare(
        `INSERT OR REPLACE INTO topic_threads
           (thread_id, read_seq, read_at, brief, typed, hours, is_coordinator)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        row.threadId,
        row.readSeq,
        row.readAt,
        row.brief,
        JSON.stringify(row.typed),
        JSON.stringify(row.hours),
        Number(row.isCoordinator),
      );
    },
    forgetThread(threadId: string) {
      db.prepare(`DELETE FROM topic_threads WHERE thread_id = ?`).run(threadId);
    },
    findings(): StoredFindings | null {
      const row = db.prepare(`SELECT findings FROM topic_findings`).get() as
        | { findings: string }
        | undefined;
      return row == null ? null : (findingsSchema.safeParse(JSON.parse(row.findings)).data ?? null);
    },
    writeFindings(findings: StoredFindings) {
      db.prepare(`INSERT OR REPLACE INTO topic_findings (id, findings) VALUES (1, ?)`).run(
        JSON.stringify(findings),
      );
    },
    /** The names of the small model, the last used first. */
    names(): TopicName[] {
      const rows = db.prepare(`SELECT * FROM topic_names ORDER BY used_at DESC`).all() as Array<{
        thread_ids: string;
        name: string;
        is_mixed: number;
      }>;
      return rows.map((row) => ({
        threadIds: idsSchema.parse(JSON.parse(row.thread_ids)),
        name: row.name,
        isMixed: row.is_mixed === 1,
      }));
    },
    /** Keeps these names, and lets go of those that weren't used since `oldest`. */
    keepNames(names: readonly TopicName[], now: number, oldest: number) {
      for (const { threadIds, name, isMixed } of names) {
        db.prepare(
          `INSERT OR REPLACE INTO topic_names (thread_ids, name, is_mixed, used_at)
           VALUES (?, ?, ?, ?)`,
        ).run(JSON.stringify(threadIds), name, Number(isMixed), now);
      }
      db.prepare(`DELETE FROM topic_names WHERE used_at < ?`).run(oldest);
    },
  };
}
