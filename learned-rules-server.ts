// What was learned from the user's decisions, in its own part of the global instructions. A
// thread suggests a new text, the user says yes or no on a card, and only then it's written.
import { randomUUID } from "node:crypto";
import { posix, win32 } from "node:path";
import { cliCommand, PluginCliError, type BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";
import type { CardItem, LearnedChange } from "./lib/decisions.ts";
import {
  changesBetween,
  fingerprint,
  gapAfter,
  lengthOf,
  MAX_INSTRUCTIONS,
  problemWith,
  readLearned,
  roomFor,
  rulesText,
  withFormer,
  withLearned,
  type LearnedPart,
} from "./lib/learned-rules.ts";
import type { InstructionFiles } from "./vendor/instructions/src/instructions.ts";

const INSTRUCTIONS_PLUGIN = "custom-instructions";
const INSTRUCTIONS_SETTING = "instructions";
const STATE_KEY = "learned-rules:v1";
const LONGEST_FILE = 64 * 1024;
const LONGEST_REASON = 600;

export const LEARNED_QUESTION = "Use these learned rules for all agents?";
/** Only this answer, to the letter, lets the rules be written. */
export const USE_IT = "Use it";
export const LEAVE_IT = "Leave it as it is";

const stateSchema = z.object({
  suggestion: z
    .object({
      id: z.string(),
      threadId: z.string(),
      at: z.number(),
      /** As it was shown, and as it is written. */
      text: z.string(),
      /** The instructions it was made from. */
      base: z.object({ own: z.string(), learned: z.string() }),
      answer: z.object({ text: z.string(), at: z.number() }).nullable(),
      writtenAt: z.number().nullable(),
    })
    .nullable(),
  /** What the last change took the place of. */
  former: z.object({ inner: z.string().nullable(), gap: z.string(), at: z.number() }).nullable(),
});
type State = z.output<typeof stateSchema>;

export interface LearnedRulesDeps {
  signal: AbortSignal;
  text: Pick<InstructionFiles, "read">;
  limit(): Promise<number>;
  /** Puts the question on the thread's card, next to what else is open there. */
  ask(threadId: string, question: Omit<CardItem, "id" | "kind" | "state">): Promise<void>;
  /** Takes the question of this suggestion off the thread's card. */
  withdraw(threadId: string, suggestionId: string): Promise<void>;
  isAsked(threadId: string, suggestionId: string): Promise<boolean>;
}

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));
const refuse = (code: string, message: string) => new PluginCliError(message, { code });
const iso = (time: number) => new Date(time).toISOString();
const minute = (time: number) => `${iso(time).slice(0, 16).replace("T", " ")} UTC`;

export function registerLearnedRules(bb: BbPluginApi, deps: LearnedRulesDeps) {
  const readState = async (): Promise<State> =>
    stateSchema.safeParse(await bb.storage.kv.get(STATE_KEY)).data ?? {
      suggestion: null,
      former: null,
    };

  /** One at a time, so that two can't write what they read before the other. */
  const createTurns = () => {
    let last: Promise<unknown> = Promise.resolve();
    return <T>(work: () => Promise<T>): Promise<T> => {
      const next = last.then(work, work);
      last = next.catch(() => undefined);
      return next;
    };
  };
  const inTurn = createTurns();
  // Apart from the commands: one that changes a card waits for that card, and an answer to
  // the card changes the state.
  const inStateTurn = createTurns();
  const changeState = (change: (state: State) => State): Promise<void> =>
    inStateTurn(async () => {
      await bb.storage.kv.set(STATE_KEY, change(await readState()));
    });

  const readInstructions = async (): Promise<string> => {
    const { values } = await bb.sdk.plugins.getSettings({ pluginId: INSTRUCTIONS_PLUGIN });
    const value = values[INSTRUCTIONS_SETTING] ?? "";
    if (typeof value !== "string") throw new Error("bb's custom instructions are no text.");
    return value;
  };

  /** Writes them and reads them again: what is there then has to be this, to the letter. */
  const writeInstructions = async (instructions: string) => {
    await bb.sdk.plugins.updateSettings({
      pluginId: INSTRUCTIONS_PLUGIN,
      values: { [INSTRUCTIONS_SETTING]: instructions },
    });
    if ((await readInstructions()) !== instructions) {
      throw refuse(
        "not_as_written",
        "bb's instructions are not what was written. Something else may have changed them at the same time. Compare them with `bb instructions get`; `bb decisions learned restore` brings the former rules back.",
      );
    }
  };

  const partOf = (instructions: string): LearnedPart => {
    const read = readLearned(instructions);
    if (read.ok) return read.part;
    throw refuse(
      "unclear_marks",
      `Nothing was written. ${read.problem} The user has to put this right in bb's custom instructions.`,
    );
  };

  /** Changes the learned part, and keeps what it was. If bb refuses, all stays as it was. */
  const write = async (part: LearnedPart, instructions: string, writtenAt: number | null) => {
    const before = await readState();
    const set = (former: State["former"], at: number | null) =>
      changeState((state) => ({
        former,
        suggestion: state.suggestion && { ...state.suggestion, writtenAt: at },
      }));
    const former = {
      inner: part.inner,
      gap: part.inner === null ? gapAfter(part) : (before.former?.gap ?? ""),
      at: Date.now(),
    };
    // First, so that the former text is safe before it's gone from the instructions.
    await set(former, writtenAt);
    try {
      await writeInstructions(instructions);
    } catch (error) {
      if (!(error instanceof PluginCliError)) {
        await set(before.former, before.suggestion?.writtenAt ?? null);
      }
      throw error;
    }
  };

  // ── Suggesting ────────────────────────────────────────────────────────────
  const readFile = async (threadId: string, path: string, cwd: string | undefined) => {
    const { isAbsolute, join } = /^[a-z]:[\\/]/iu.test(cwd ?? path) ? win32 : posix;
    if (!isAbsolute(path) && cwd === undefined) {
      throw refuse("unreadable_file", "--file needs the whole path of the file.");
    }
    const whole = isAbsolute(path) ? path : join(cwd!, path);
    const [thread] = await bb.sdk.threads.list({
      threadIds: [threadId],
      archived: false,
      includeHidden: true,
      limit: 1,
    });
    if (thread === undefined) throw refuse("no_thread", `No open thread ${threadId}.`);
    const hostId = thread.environmentHostId;
    let file: Awaited<ReturnType<typeof bb.sdk.files.read>>;
    try {
      file = await bb.sdk.files.read({ path: whole, ...(hostId ? { hostId } : {}) });
    } catch (error) {
      throw refuse("unreadable_file", `${whole} could not be read: ${messageOf(error)}`);
    }
    if (file.content.length > LONGEST_FILE) {
      throw refuse("unreadable_file", `${whole} is too large to be the learned rules.`);
    }
    return file.contentEncoding === "base64"
      ? Buffer.from(file.content, "base64").toString("utf8")
      : file.content;
  };

  const suggest = async (threadId: string, source: string, why: string) => {
    const part = partOf(await readInstructions());
    const problem = problemWith(source, part, await deps.limit());
    if (problem !== null) throw refuse("unusable_text", `Nothing was suggested. ${problem}`);
    const text = rulesText(source, part.eol);
    const id = randomUUID();
    const learned: LearnedChange = {
      id,
      why,
      ...changesBetween(part.inner ?? "", text),
      text,
    };
    const last = (await readState()).suggestion;
    const suggestion = {
      id,
      threadId,
      at: Date.now(),
      text,
      base: fingerprint(part),
      answer: null,
      writtenAt: null,
    };
    await changeState((state) => ({ ...state, suggestion }));
    if (last !== null && last.threadId !== threadId) {
      // The user must not be asked about two texts of which only one can be written.
      await deps
        .withdraw(last.threadId, last.id)
        .catch((error: unknown) =>
          bb.log.warn(`learned rules: ${last.threadId} still asks: ${messageOf(error)}`),
        );
    }
    try {
      await deps.ask(threadId, {
        text: LEARNED_QUESTION,
        options: [USE_IT, LEAVE_IT],
        recommended: USE_IT,
        learned,
      });
    } catch (error) {
      await changeState((state) => ({ ...state, suggestion: null }));
      throw error;
    }
    return learned;
  };

  // ── Writing ───────────────────────────────────────────────────────────────
  /** The suggestion, if the user said yes to exactly this one and it isn't written yet. */
  const approved = async (threadId: string | undefined) => {
    const { suggestion } = await readState();
    const no = (code: string, reason: string) => refuse(code, `Nothing was written: ${reason}`);
    if (suggestion === null) throw no("no_suggestion", "there is no suggestion.");
    const { answer, writtenAt } = suggestion;
    if (threadId !== undefined && threadId !== suggestion.threadId) {
      throw no(
        "replaced",
        `the last suggestion is that of ${suggestion.threadId}, and only the last one counts.`,
      );
    }
    if (writtenAt !== null) {
      throw no("already_written", `this suggestion was used already, on ${minute(writtenAt)}.`);
    }
    if (answer === null) {
      throw no(
        "no_answer",
        `the user has not answered “${LEARNED_QUESTION}” on the card yet. Words in the chat don't count.`,
      );
    }
    if (answer.text === LEAVE_IT) {
      throw no("no_yes", "the user wants to leave the rules as they are.");
    }
    if (answer.text !== USE_IT) {
      throw no(
        "no_yes",
        `only the answer “${USE_IT}” counts as a yes, and the user said: ${answer.text}\nIf that is a correction, put it into the text and suggest it again.`,
      );
    }
    return suggestion;
  };

  const apply = async (threadId: string | undefined): Promise<string> => {
    const suggestion = await approved(threadId);
    const part = partOf(await readInstructions());
    const now = fingerprint(part);
    if (now.own !== suggestion.base.own || now.learned !== suggestion.base.learned) {
      const what =
        now.own === suggestion.base.own ? "the learned rules" : "what the user wrote around them";
      throw refuse(
        "changed",
        `Nothing was written: in bb's instructions, ${what} changed after this was suggested. Read them again, and suggest a text that fits them.`,
      );
    }
    const problem = problemWith(suggestion.text, part, await deps.limit());
    if (problem !== null) throw refuse("unusable_text", `Nothing was written. ${problem}`);
    await write(part, withLearned(part, suggestion.text), Date.now());
    return `Written: the learned rules have ${lengthOf(suggestion.text, part)} characters now, and everything else in the instructions is as it was. New threads get them. \`bb decisions learned restore\` brings the former ones back.`;
  };

  const restore = async (): Promise<string> => {
    const { former, suggestion } = await readState();
    if (former === null) {
      throw refuse("no_former", "Nothing was written: no former rules are kept.");
    }
    const part = partOf(await readInstructions());
    if (part.inner === former.inner) return "Nothing to do: the former rules are there already.";
    const next = withFormer(part, former);
    if (next.length > MAX_INSTRUCTIONS) {
      throw refuse(
        "no_room",
        `Nothing was written: with the former rules the instructions have ${next.length} characters, and bb takes ${MAX_INSTRUCTIONS}.`,
      );
    }
    await write(part, next, suggestion?.writtenAt ?? null);
    const back = former.inner === null ? "There are no learned rules, as before." : "";
    return `${back || "The former rules are back."} What was there is kept instead: the same command brings that back.`;
  };

  // ── Showing ───────────────────────────────────────────────────────────────
  const show = async () => {
    const [instructions, limit, { suggestion, former }] = await Promise.all([
      readInstructions(),
      deps.limit(),
      readState(),
    ]);
    const read = readLearned(instructions);
    const part = read.ok ? read.part : null;
    const text = part?.inner == null ? null : rulesText(part.inner, part.eol);
    return {
      problem: read.ok ? null : read.problem,
      text,
      length: part === null || text === null ? null : lengthOf(text, part),
      /** How long a new text may be. */
      room: part === null ? null : roomFor(part, limit),
      limit,
      former: former && {
        text: former.inner === null ? null : rulesText(former.inner),
        keptAt: iso(former.at),
      },
      suggestion: suggestion && {
        threadId: suggestion.threadId,
        at: iso(suggestion.at),
        text: suggestion.text,
        answer: suggestion.answer?.text ?? null,
        writtenAt: suggestion.writtenAt && iso(suggestion.writtenAt),
      },
    };
  };

  type Shown = Awaited<ReturnType<typeof show>>;

  const describeRoom = ({ problem, length, room, limit }: Shown): string => {
    if (problem !== null) return `Nothing can be written there now. ${problem}`;
    const why = room! < limit ? "all that the rest of the instructions leaves" : "the limit";
    return length === null
      ? `There are no learned rules yet. They may have ${room} characters, ${why}.`
      : `The learned rules have ${length} characters. A new text may have ${room}, ${why}.`;
  };

  const describeSuggestion = ({
    at,
    threadId,
    answer,
    writtenAt,
  }: NonNullable<Shown["suggestion"]>) =>
    `Last suggestion: ${at}, in ${threadId}. ${
      answer === null ? "The user has not answered it." : `The user said: “${answer}”.`
    } ${writtenAt === null ? "It was not written; --json has its text." : "It was written."}`;

  const describe = (shown: Shown): string => {
    const { text, former, suggestion } = shown;
    const lines = [
      describeRoom(shown),
      ...(suggestion === null ? [] : [describeSuggestion(suggestion)]),
      ...(former === null
        ? []
        : [`The rules from before ${former.keptAt} are kept: \`bb decisions learned restore\`.`]),
      ...(text === null ? [] : ["", text]),
    ];
    return `${lines.join("\n")}\n`;
  };

  const commands = {
    "learned show": cliCommand({
      summary: "Show the rules learned from your decisions, and how long they may be.",
      options: {
        text: { type: "boolean", description: "Print only the rules, to edit them in a file." },
        json: { type: "boolean", description: "Print it as JSON." },
      },
      constraints: [{ kind: "at-most-one", options: ["text", "json"] }],
      async run({ options }) {
        const shown = await show();
        if (options.json) return { exitCode: 0, stdout: `${JSON.stringify(shown, null, 2)}\n` };
        if (!options.text) return { exitCode: 0, stdout: describe(shown) };
        if (shown.problem !== null) throw refuse("unclear_marks", shown.problem);
        return { exitCode: 0, stdout: shown.text === null ? "" : `${shown.text}\n` };
      },
    }),
    "learned suggest": cliCommand({
      summary:
        "Ask the user on a decision card whether to use a new text for the learned rules. Only a yes there lets it be written.",
      options: {
        file: {
          type: "string",
          required: true,
          description: "The whole new text, in a file. It begins with the heading.",
        },
        why: {
          type: "string",
          description: `What speaks for it, for the user, in at most ${LONGEST_REASON} characters.`,
        },
      },
      async run({ options }, { threadId, cwd }) {
        if (threadId === undefined) {
          throw new PluginCliError("Run this from the thread that is to ask the user.", {
            code: "missing_thread",
            exitCode: 2,
          });
        }
        const why = options.why?.trim() ?? "";
        if (why.length > LONGEST_REASON) {
          throw refuse(
            "long_reason",
            `Nothing was suggested. --why has ${why.length} characters, and ${LONGEST_REASON} fit.`,
          );
        }
        const source = await readFile(threadId, options.file, cwd);
        const { added, changed, dropped } = await inTurn(() => suggest(threadId, source, why));
        const reply = deps.text.read("learned-suggested", {
          question: LEARNED_QUESTION,
          yes: USE_IT,
          no: LEAVE_IT,
          added: added.length,
          changed: changed.length,
          dropped: dropped.length,
        });
        return { exitCode: 0, stdout: `${reply}\n` };
      },
    }),
    "learned apply": cliCommand({
      summary: "Write the suggested rules into bb's instructions, if the user said yes to them.",
      options: {},
      async run(_input, { threadId }) {
        return { exitCode: 0, stdout: `${await inTurn(() => apply(threadId))}\n` };
      },
    }),
    "learned restore": cliCommand({
      summary: "Bring back the learned rules from before the last change.",
      options: {},
      async run() {
        return { exitCode: 0, stdout: `${await inTurn(restore)}\n` };
      },
    }),
  };

  return {
    commands,
    /** The user answered the question of this suggestion. Null takes that back. */
    answered: (suggestionId: string, answer: string | null) =>
      changeState((state) => {
        const { suggestion } = state;
        if (suggestion?.id !== suggestionId || suggestion.writtenAt !== null) return state;
        const said = answer === null ? null : { text: answer, at: Date.now() };
        return { ...state, suggestion: { ...suggestion, answer: said } };
      }),
    /** Whether the last suggestion is still on the card of its thread. */
    isWaiting: async (): Promise<boolean> => {
      const { suggestion } = await readState();
      if (suggestion === null || suggestion.answer !== null) return false;
      return deps.isAsked(suggestion.threadId, suggestion.id);
    },
  };
}
