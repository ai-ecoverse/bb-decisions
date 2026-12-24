import { randomUUID } from "node:crypto";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { answerQueueInputSchema, type AnswerQueueInput, type Queue } from "./decisions-contract.ts";

type Database = ReturnType<BbPluginApi["storage"]["database"]>;
type HeldRow = {
  answer_id: string;
  entry_id: string;
  thread_id: string;
  label: string;
  sends_at: number;
  input: string;
};
export type Outcome = { ok: boolean; reason?: string };

export const heldAnswersMigration = `CREATE TABLE IF NOT EXISTS held_answers (
     answer_id  TEXT PRIMARY KEY,
     entry_id   TEXT NOT NULL UNIQUE,
     thread_id  TEXT NOT NULL,
     label      TEXT NOT NULL,
     input      TEXT NOT NULL,
     sends_at   INTEGER NOT NULL,
     state      TEXT NOT NULL
   )`;

export const ALREADY_ANSWERED = "Somebody already answered this.";
export const ALREADY_OUT = "This answer is already out.";

export function createHeldAnswers(
  db: Database,
  {
    send,
    changed,
    warn,
    signal,
  }: {
    send(input: AnswerQueueInput): Promise<Outcome>;
    changed(): void;
    warn(message: string): void;
    signal: AbortSignal;
  },
) {
  const timers = new Map<string, ReturnType<typeof setTimeout>>();
  signal.addEventListener(
    "abort",
    () => {
      for (const timer of timers.values()) clearTimeout(timer);
      timers.clear();
    },
    { once: true },
  );

  const list = (): Queue["held"] =>
    (db.prepare(`SELECT * FROM held_answers ORDER BY sends_at, answer_id`).all() as HeldRow[]).map(
      (row) => ({
        answerId: row.answer_id,
        entryId: row.entry_id,
        threadId: row.thread_id,
        label: row.label,
        sendsAt: row.sends_at,
      }),
    );

  const release = async (answerId: string): Promise<Outcome> => {
    timers.delete(answerId);
    if (signal.aborted) return { ok: false, reason: "The plugin is stopping." };
    const claimed = db
      .prepare(
        `UPDATE held_answers SET state = 'sending' WHERE answer_id = ? AND state = 'held' RETURNING *`,
      )
      .get(answerId) as HeldRow | undefined;
    if (claimed === undefined) return { ok: false, reason: ALREADY_OUT };
    let outcome: Outcome;
    try {
      outcome = await send(answerQueueInputSchema.parse(JSON.parse(claimed.input)));
    } catch (error) {
      outcome = { ok: false, reason: error instanceof Error ? error.message : String(error) };
    }
    if (signal.aborted) return outcome;
    db.prepare(`DELETE FROM held_answers WHERE answer_id = ?`).run(answerId);
    if (!outcome.ok) warn(`queue: answer to ${claimed.entry_id} was dropped: ${outcome.reason}`);
    changed();
    return outcome;
  };

  const schedule = (answerId: string, sendsAt: number) => {
    if (signal.aborted || timers.has(answerId)) return;
    const timer = setTimeout(
      () => {
        void release(answerId).catch((error: unknown) =>
          warn(`queue: answer ${answerId} failed: ${String(error)}`),
        );
      },
      Math.max(0, sendsAt - Date.now()),
    );
    timers.set(answerId, timer);
  };

  return {
    list,
    async hold(
      input: AnswerQueueInput,
      threadId: string,
      label: string,
    ): Promise<Outcome & { answerId?: string; sendsAt?: number }> {
      const answerId = randomUUID();
      const sendsAt = Date.now() + Math.round(input.holdSeconds * 1000);
      const { changes } = db
        .prepare(
          `INSERT INTO held_answers (answer_id, entry_id, thread_id, label, input, sends_at, state)
           VALUES (?, ?, ?, ?, ?, ?, 'held') ON CONFLICT DO NOTHING`,
        )
        .run(answerId, input.entryId, threadId, label, JSON.stringify(input), sendsAt);
      if (changes === 0) return { ok: false, reason: ALREADY_ANSWERED };
      if (input.holdSeconds === 0) {
        const outcome = await release(answerId);
        return outcome.ok ? { ok: true, answerId, sendsAt } : outcome;
      }
      schedule(answerId, sendsAt);
      changed();
      return { ok: true, answerId, sendsAt };
    },
    undo(answerId: string): Outcome {
      const { changes } = db
        .prepare(`DELETE FROM held_answers WHERE answer_id = ? AND state = 'held'`)
        .run(answerId);
      if (changes === 0) return { ok: false, reason: ALREADY_OUT };
      clearTimeout(timers.get(answerId));
      timers.delete(answerId);
      changed();
      return { ok: true };
    },
    resume() {
      const dropped = db.prepare(`DELETE FROM held_answers WHERE state = 'sending'`).run().changes;
      if (dropped > 0) {
        warn(`queue: dropped ${dropped} answers that were going out when the plugin stopped`);
      }
      for (const { answerId, sendsAt } of list()) schedule(answerId, sendsAt);
      if (dropped > 0) changed();
    },
  };
}
