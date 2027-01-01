import { createHash } from "node:crypto";
import { mediaKindOf, type MediaKind } from "./card-media.ts";
import type {
  AnswerPictures,
  AnswerQueueInput,
  QueueEntry,
  QueueKind,
} from "./decisions-contract.ts";
import type { StoredCard } from "./decisions.ts";
import { describeLearned } from "./learned-rules.ts";

export const SHORT_MAX = 32;

const ORDER: Readonly<Record<QueueKind, number>> = {
  stuck: 1,
  failed: 1,
  question: 2,
  secret: 2,
  approval: 2,
  plan: 2,
  ready: 3,
  loose: 4,
};

export function compareEntries(a: QueueItem["entry"], b: QueueItem["entry"]): number {
  return (
    ORDER[a.kind] - ORDER[b.kind] ||
    b.waiting - a.waiting ||
    a.since - b.since ||
    (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
  );
}

export const holdsUpWorkers = (kind: QueueKind): boolean => ORDER[kind] < ORDER.ready;

export function shortText(...candidates: ReadonlyArray<string | null | undefined>): string | null {
  for (const candidate of candidates) {
    const text = candidate?.trim() ?? "";
    if (text.length > 0 && text.length <= SHORT_MAX && !text.includes("\n")) return text;
  }
  return null;
}

export function planTitle(plan: string): string {
  const lines = plan.split("\n").map((line) => line.trim());
  const heading = lines.find((line) => /^#{1,6}\s+\S/.test(line));
  const first = heading ?? lines.find((line) => line.length > 0) ?? "";
  return first
    .replace(/^#{1,6}\s+|\s+#+$/g, "")
    .replace(/[*_`]+/g, "")
    .trim();
}

export type QueueQuestion = NonNullable<QueueEntry["questions"]>[number];
export type ApprovalDecision = "allow_once" | "allow_for_session" | "deny";
export type Grant = {
  network: { enabled: boolean | null } | null;
  fileSystem: { read: string[]; write: string[] } | null;
};

export type EntryBase = Pick<
  QueueEntry,
  "threadId" | "projectId" | "projectName" | "title" | "coordinator"
>;

export interface QueueItem {
  /** The list adds the quote. */
  entry: Omit<QueueEntry, "quote">;
  questions: QueueQuestion[];
  grants?: { once: Grant | null; session: Grant | null };
  /** When the user wants to see it again, as they last said. */
  laterUntil?: number;
}

export interface PendingLike {
  id: string;
  createdAt: number;
  origin?: { kind: string; pluginId?: string; rendererId?: string } | undefined;
  payload: unknown;
}

const blank = {
  links: [],
  short: null,
  detail: null,
  detailLinks: [],
  contextImages: [],
  options: [],
  recommended: null,
  multiSelect: false,
  allowsText: false,
  waiting: 0,
  devices: [],
  questions: null,
} satisfies Partial<QueueEntry>;

const RECOMMENDED = /\s*\((?:recommended|empfohlen)\)\s*$/i;

function questionFields(questions: readonly QueueQuestion[]) {
  const [first] = questions;
  if (questions.length !== 1) return { questions: [...questions] };
  return {
    options: first!.options.map((option) => ({
      value: option.value,
      label: option.label.replace(RECOMMENDED, ""),
      description: option.description ?? null,
      image: null,
    })),
    recommended: first!.options.find((option) => RECOMMENDED.test(option.label))?.value ?? null,
    multiSelect: first!.multiSelect,
    allowsText: first!.allowFreeText,
  };
}

function asyncQuestions(payload: Record<string, any>): QueueQuestion[] {
  const questions: unknown = payload.data?.questions;
  if (!Array.isArray(questions)) return [];
  return questions.map((question, index) => ({
    id: `question-${index + 1}`,
    prompt: String(question?.title ?? ""),
    multiSelect: false,
    allowFreeText: true,
    options: (Array.isArray(question?.options) ? question.options : []).map(
      (label: unknown, option: number) => ({ value: `option-${option + 1}`, label: String(label) }),
    ),
  }));
}

function secretItem(shared: SharedFields, payload: Record<string, any>): QueueItem {
  const fields: Array<{ name?: string; description?: string }> = Array.isArray(payload.data?.fields)
    ? payload.data.fields
    : [];
  const lines = fields.map((field) =>
    [field.name, field.description].filter((part) => part).join(": "),
  );
  return {
    questions: [],
    entry: {
      ...shared,
      kind: "secret",
      text: String(payload.data?.purpose || payload.title),
      short: fields.length === 1 ? shortText(fields[0]!.name) : null,
      detail: lines.join("\n") || null,
    },
  };
}

type SharedFields = EntryBase & typeof blank & Pick<QueueEntry, "id" | "since" | "source">;

const DECISIONS: ReadonlyArray<{
  decision: ApprovalDecision;
  value: "allow" | "allowAlways" | "deny";
  label: string;
  planLabel: string;
}> = [
  { decision: "allow_once", value: "allow", label: "Allow once", planLabel: "Start" },
  {
    decision: "allow_for_session",
    value: "allowAlways",
    label: "Always allow in this thread",
    planLabel: "Start and always allow",
  },
  { decision: "deny", value: "deny", label: "Don't allow", planLabel: "Keep planning" },
];

const grantOf = (permissions: Record<string, any>): Grant => ({
  network: permissions.network?.enabled === true ? { enabled: true } : null,
  fileSystem: permissions.fileSystem
    ? { read: permissions.fileSystem.read, write: permissions.fileSystem.write }
    : null,
});

function permissionLines(permissions: Record<string, any>): string[] {
  const grant = grantOf(permissions);
  return [
    ...(grant.network ? ["Network access"] : []),
    ...(grant.fileSystem?.read ?? []).map((path) => `Read ${path}`),
    ...(grant.fileSystem?.write ?? []).map((path) => `Write ${path}`),
  ];
}

const FILE_CHANGES: Readonly<Record<string, string>> = { add: "Create", delete: "Delete" };

export function changedFiles(item: unknown): string | null {
  const changes = (item as { changes?: Array<{ path?: string; kind?: string }> } | null)?.changes;
  if (!Array.isArray(changes)) return null;
  const lines = changes.flatMap(({ path, kind }) =>
    path ? [`${FILE_CHANGES[kind ?? ""] ?? "Change"} ${path}`] : [],
  );
  return lines.join("\n") || null;
}

function approvalWords(
  subject: Record<string, any>,
  files: string | null,
): { text: string; detail: string | null } {
  switch (subject.kind) {
    case "command":
      return { text: "Run this command?", detail: subject.command || null };
    case "file_change":
      return { text: "Change these files?", detail: files ?? (subject.writeScope || null) };
    case "permission_grant": {
      const lines = permissionLines(subject.permissions ?? {});
      return {
        text: subject.toolName ? `Give ${subject.toolName} more access?` : "Give more access?",
        detail: lines.join("\n") || null,
      };
    }
    case "tool_use": {
      const presentation = subject.presentation ?? {};
      return {
        text: presentation.title || presentation.label?.pending || `Use ${subject.tool}?`,
        detail: presentation.detail || null,
      };
    }
    default:
      return { text: "Allow this?", detail: null };
  }
}

function approvalItem(
  shared: SharedFields,
  payload: Record<string, any>,
  files: string | null,
): QueueItem {
  const subject: Record<string, any> = payload.subject ?? {};
  const isPlan = subject.kind === "plan";
  const accepts: unknown[] = Array.isArray(payload.availableDecisions)
    ? payload.availableDecisions
    : [];
  const options = DECISIONS.filter(({ decision }) => accepts.includes(decision)).map(
    ({ value, label, planLabel }) => ({
      value,
      label: isPlan ? planLabel : label,
      description: null,
      image: null,
    }),
  );
  const words = approvalWords(subject, files);
  const permissions =
    subject.kind === "permission_grant" ? grantOf(subject.permissions ?? {}) : null;
  const grants = {
    once: permissions,
    session: permissions ?? (subject.sessionGrant as Grant | undefined) ?? null,
  };
  if (isPlan) {
    const text = planTitle(String(subject.plan)) || "A plan to read";
    return {
      questions: [],
      grants,
      entry: {
        ...shared,
        kind: "plan",
        text,
        short: shortText(text),
        detail: String(subject.plan),
        options,
        allowsText: accepts.includes("deny"),
      },
    };
  }
  const detail = [words.detail, payload.reason].filter((part) => part).join("\n\n") || null;
  return {
    questions: [],
    grants,
    entry: {
      ...shared,
      kind: "approval",
      text: words.text,
      short: shortText(words.detail),
      detail,
      options,
    },
  };
}

export function interactionItem(
  base: EntryBase,
  interaction: PendingLike,
  parsed: { via: "resolve" | "respond"; questions: QueueQuestion[] } | null,
  files: string | null = null,
): QueueItem {
  const payload = (interaction.payload ?? {}) as Record<string, any>;
  const { origin } = interaction;
  const isPlugin = payload.kind === "plugin";
  const shared: SharedFields = {
    ...base,
    ...blank,
    id: `ask:${base.threadId}:${interaction.id}`,
    since: interaction.createdAt,
    source: {
      type: "interaction",
      interactionId: interaction.id,
      via: parsed?.via ?? (isPlugin ? "respond" : "resolve"),
    },
  };
  if (origin?.pluginId === "secrets") return secretItem(shared, payload);
  if (payload.kind === "approval") return approvalItem(shared, payload, files);
  const isAsync = origin?.pluginId === "provider-codex" && origin.rendererId === "async-question";
  const questions = isAsync ? asyncQuestions(payload) : (parsed?.questions ?? []);
  if (questions.length > 0) {
    const raw: unknown = isPlugin ? payload.data?.questions : payload.questions;
    const label = Array.isArray(raw) && raw.length === 1 ? raw[0]?.shortLabel : payload.title;
    return {
      questions,
      entry: {
        ...shared,
        ...questionFields(questions),
        kind: "question",
        text: questions[0]!.prompt,
        short: shortText(label, questions.length === 1 ? questions[0]!.prompt : null),
      },
    };
  }
  const title = String(payload.title || "Needs an answer in the thread");
  const message: unknown = payload.data?.message ?? payload.data?.reason;
  return {
    questions: [],
    entry: {
      ...shared,
      kind: "approval",
      text: title,
      short: shortText(title),
      detail: typeof message === "string" ? message : null,
    },
  };
}

const CARD_KINDS = { question: "question", next: "ready", loose: "loose" } as const;

const keyOf = (kind: string, text: string): string =>
  createHash("sha256").update(`${kind}\n${text}`).digest("hex").slice(0, 16);

/** Says what a film, a model or a recording is; an image goes without, as before there were others. */
const kindOf = (ref: string): { kind?: MediaKind } => {
  const kind = mediaKindOf(ref);
  return kind === "image" ? {} : { kind };
};

export function cardItems(base: EntryBase, card: StoredCard): QueueItem[] {
  const seen = new Map<string, number>();
  return card.items.flatMap((item): QueueItem[] => {
    // Each suggestion of learned rules asks in the same words, and a yes is for one of them.
    const key = keyOf(item.kind, item.learned ? item.id : (item.postedText ?? item.text));
    const repeat = (seen.get(key) ?? 0) + 1;
    seen.set(key, repeat);
    if (item.state !== "open") return [];
    return [
      {
        questions: [],
        ...(item.laterUntil === undefined ? {} : { laterUntil: item.laterUntil }),
        entry: {
          ...base,
          ...blank,
          id: `card:${base.threadId}:${key}${repeat === 1 ? "" : `-${repeat}`}`,
          kind: CARD_KINDS[item.kind],
          since: card.postedAt,
          text: item.text,
          links: item.links ?? [],
          short: shortText(item.text),
          // The rules have to be readable where only the queue is shown.
          detail: item.learned ? describeLearned(item.learned) : card.summary || null,
          detailLinks: item.learned ? [] : (card.summaryLinks ?? []),
          contextImages: (item.contextImages ?? []).map((shown) =>
            Object.assign({}, shown, kindOf(shown.image)),
          ),
          options: (item.options ?? []).map((option, index) => {
            const image = item.images?.[index] ?? null;
            return Object.assign(
              { value: option, label: option, description: null, image },
              image === null ? {} : kindOf(image),
              item.recordings?.[index] ? { ...item.recordings[index], size: null } : {},
            );
          }),
          recommended: item.recommended ?? null,
          allowsText: item.kind !== "loose",
          devices: item.devices ?? [],
          source: { type: "card", itemId: item.id },
        },
      },
    ];
  });
}

export function threadItem(
  base: EntryBase,
  kind: "failed" | "stuck",
  since: number,
  text: string,
  detail: string | null,
): QueueItem {
  return {
    questions: [],
    entry: {
      ...base,
      ...blank,
      id: `${kind}:${base.threadId}:${since}`,
      kind,
      since,
      text,
      short: shortText(text),
      detail,
      allowsText: true,
      source: { type: "thread" },
    },
  };
}

type Answers = Record<string, { selected: string[]; freeText?: string }>;

export type Delivery =
  | { do: "answers"; interactionId: string; via: "resolve" | "respond"; answers: Answers }
  | {
      do: "decide";
      interactionId: string;
      resolution:
        | { decision: "allow_once" | "allow_for_session"; grantedPermissions: Grant | null }
        | { decision: "deny" };
      say: string | null;
    }
  | { do: "cancel"; interactionId: string }
  | {
      do: "card";
      itemId: string;
      action: "answer" | "run" | "done" | "handBack" | "notNow" | "later" | "now";
      answer?: string;
      pictures?: AnswerPictures;
      until?: number;
    }
  | { do: "retry" | "continue" | "dismiss" }
  | { do: "say"; text: string };

export type Planned =
  | { ok: true; label: string; delivery: Delivery }
  | { ok: false; reason: string };

const refuse = (reason: string): Planned => ({ ok: false, reason });
const CANNOT = refuse("This entry can't take that answer.");

function planAnswers(item: QueueItem, input: AnswerQueueInput): Planned {
  const { source } = item.entry;
  if (source.type !== "interaction") return CANNOT;
  const [only] = item.questions;
  const answers: Answers | undefined =
    input.answers !== undefined || item.questions.length !== 1
      ? (input.answers as Answers | undefined)
      : {
          [only!.id]: {
            selected: input.values ?? [],
            ...(input.text === undefined ? {} : { freeText: input.text }),
          },
        };
  if (answers === undefined) return refuse("Each question needs its own answer.");
  const labels: string[] = [];
  for (const question of item.questions) {
    const answer = answers[question.id];
    if (answer === undefined || (answer.selected.length === 0 && !answer.freeText)) {
      return refuse(`No answer to: ${question.prompt}`);
    }
    if (answer.freeText && !question.allowFreeText) return refuse("Only the options are allowed.");
    if (answer.selected.length > 1 && !question.multiSelect) return refuse("Pick only one option.");
    for (const value of answer.selected) {
      const option = question.options.find((candidate) => candidate.value === value);
      if (option === undefined) return refuse("That option isn't offered any more.");
      labels.push(option.label.replace(RECOMMENDED, ""));
    }
    if (answer.freeText) labels.push(answer.freeText);
  }
  if (Object.keys(answers).some((id) => !item.questions.some((question) => question.id === id))) {
    return refuse("That question isn't asked any more.");
  }
  return {
    ok: true,
    label: item.questions.length === 1 ? labels.join(", ") : `${item.questions.length} answers`,
    delivery: {
      do: "answers",
      interactionId: source.interactionId,
      via: source.via,
      answers,
    },
  };
}

function planDecision(item: QueueItem, input: AnswerQueueInput): Planned {
  const { entry } = item;
  if (entry.source.type !== "interaction") return CANNOT;
  const value =
    entry.kind === "plan" && input.action === "run"
      ? "allow"
      : entry.kind === "plan" && input.action === "answer" && input.text
        ? "deny"
        : input.action;
  const option = entry.options.find((candidate) => candidate.value === value);
  const known = DECISIONS.find((candidate) => candidate.value === value);
  if (option === undefined || known === undefined) return CANNOT;
  const { decision } = known;
  return {
    ok: true,
    label: option.label,
    delivery: {
      do: "decide",
      interactionId: entry.source.interactionId,
      resolution:
        decision === "deny"
          ? { decision }
          : {
              decision,
              grantedPermissions:
                (decision === "allow_once" ? item.grants?.once : item.grants?.session) ?? null,
            },
      say: input.text ?? null,
    },
  };
}

const CARD_ACTS = {
  "ready run": { action: "run", label: "Run" },
  "ready handBack": { action: "notNow", label: "Not now" },
  "loose done": { action: "done", label: "Done" },
  "loose handBack": { action: "handBack", label: "Hand back" },
} as const;

const picturesOf = ({ pictures }: AnswerQueueInput) => (pictures === undefined ? {} : { pictures });

function planCard(item: QueueItem, input: AnswerQueueInput): Planned {
  const { entry } = item;
  if (entry.source.type !== "card") return CANNOT;
  const { itemId } = entry.source;
  if (input.action === "later") {
    const { until } = input;
    if (until === undefined) return refuse("Say until when.");
    return { ok: true, label: "Later", delivery: { do: "card", itemId, action: "later", until } };
  }
  if (input.action === "now" && item.laterUntil !== undefined) {
    return { ok: true, label: "Now", delivery: { do: "card", itemId, action: "now" } };
  }
  if (entry.kind === "question" && input.action === "answer") {
    return planCardAnswer(entry, itemId, input);
  }
  if (entry.kind === "ready" && input.action === "ask") {
    const answer = input.text;
    if (!answer) return refuse("Write what to ask.");
    return {
      ok: true,
      label: answer,
      delivery: { do: "card", itemId, action: "answer", answer, ...picturesOf(input) },
    };
  }
  const act = CARD_ACTS[`${entry.kind} ${input.action}` as keyof typeof CARD_ACTS];
  if (act === undefined) return CANNOT;
  const words = entry.kind === "loose" && input.text ? { answer: input.text } : {};
  return {
    ok: true,
    label: act.label,
    delivery: { do: "card", itemId, action: act.action, ...words },
  };
}

function planCardAnswer(
  entry: QueueItem["entry"],
  itemId: string,
  input: AnswerQueueInput,
): Planned {
  const values = input.values ?? [];
  if (values.length > 1) return refuse("Pick only one option.");
  if (values.some((value) => !entry.options.some((option) => option.value === value))) {
    return refuse("That option isn't offered any more.");
  }
  const answer = [...values, ...(input.text ? [input.text] : [])].join(": ");
  if (answer === "") return refuse("Empty answer.");
  return {
    ok: true,
    label: answer,
    delivery: { do: "card", itemId, action: "answer", answer, ...picturesOf(input) },
  };
}

export const takesPictures = ({ source, kind }: QueueItem["entry"], { action }: AnswerQueueInput) =>
  source.type === "card" &&
  ((kind === "question" && action === "answer") || (kind === "ready" && action === "ask"));

export function planAnswer(item: QueueItem, input: AnswerQueueInput): Planned {
  const { entry } = item;
  if (input.action === "ask" && ["stuck", "failed"].includes(entry.kind)) {
    if (input.text === undefined) return refuse("Write what to ask.");
    return { ok: true, label: input.text, delivery: { do: "say", text: input.text } };
  }
  if (input.action === "decline" && entry.source.type === "interaction") {
    if (entry.source.via !== "respond") return CANNOT;
    return {
      ok: true,
      label: "Go on without it",
      delivery: { do: "cancel", interactionId: entry.source.interactionId },
    };
  }
  if (entry.kind === "secret") return refuse("Keys and passwords don't go through the queue.");
  if (entry.kind === "approval" || entry.kind === "plan") return planDecision(item, input);
  if (entry.source.type === "card") return planCard(item, input);
  if (entry.kind === "question") {
    return input.action === "answer" ? planAnswers(item, input) : CANNOT;
  }
  if (input.action === "done") {
    return { ok: true, label: "Leave it", delivery: { do: "dismiss" } };
  }
  if (entry.kind === "failed" && input.action === "retry") {
    return { ok: true, label: "Try again", delivery: { do: "retry" } };
  }
  if (entry.kind === "stuck" && input.action === "continue") {
    return { ok: true, label: "Go on", delivery: { do: "continue" } };
  }
  return CANNOT;
}
