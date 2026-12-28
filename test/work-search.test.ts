import { expect, test } from "bun:test";
import type { GhRunner } from "../lib/gh-cli";
import {
  createWorkSearch,
  NUMBER_ONLY_IN_USE,
  parseFound,
  SEARCH_FAILURES,
  SEARCH_TIMEOUT_MS,
  searchDocument,
  SEARCHES_PER_MINUTE,
  searchNumber,
  searchWords,
  type FoundItem,
} from "../lib/work-search";

const node = (number: number, title: string, extra: Record<string, unknown> = {}) => ({
  __typename: "PullRequest",
  number,
  title,
  url: `https://github.com/example/shop/pull/${number}`,
  state: "OPEN",
  updatedAt: new Date(number * 1000).toISOString(),
  isDraft: false,
  repository: { nameWithOwner: "example/shop" },
  commits: { nodes: [{ commit: { statusCheckRollup: { state: "FAILURE" } } }] },
  ...extra,
});
const known: FoundItem = {
  kind: "pull",
  repo: "example/shop",
  number: 7,
  title: "Darker cart",
  state: "merged",
  inMergeQueue: false,
  reason: null,
  checks: null,
  url: "https://github.com/example/shop/pull/7",
  updatedAt: null,
};

type Reply = { raw: unknown; stderr?: string; takes?: number };

/** `later` holds back the answers whose document has it until `release`. */
function searching(
  options: { inUse?: string[]; others?: string[]; known?: FoundItem[]; hasGh?: boolean } = {},
) {
  const clock = { now: 1_000_000 };
  const documents: string[] = [];
  const answers: { reply: (document: string) => Reply; later?: string } = {
    reply: () => found([node(5, "Dark theme")]),
  };
  let release = () => {};
  const released = new Promise<void>((resolve) => (release = resolve));
  const gh: GhRunner = {
    async run(args) {
      const document = args.at(-1)!;
      documents.push(document);
      const { raw, stderr = "", takes = 0 } = answers.reply(document);
      if (answers.later !== undefined && document.includes(answers.later)) await released;
      clock.now += takes;
      const stdout = raw === null ? "" : JSON.stringify(raw);
      return { stdout, stderr, exitCode: raw ? 0 : 1, aborted: false };
    },
  };
  const search = createWorkSearch({
    gh: async () => (options.hasGh === false ? null : gh),
    repos: async () => ({
      inUse: options.inUse ?? ["example/shop"],
      others: options.others ?? [],
    }),
    known: () => options.known ?? [],
    threadIds: async () => new Map([["https://github.com/example/shop/pull/5", "thr_dark"]]),
    now: () => clock.now,
    wait: () => Promise.resolve(),
  });
  const find = (query: string, limit = 10) => search({ query, limit });
  return { clock, documents, answers, release, find };
}

const found = (nodes: unknown[], issueCount = nodes.length): Reply => ({
  raw: { data: { found: { issueCount, nodes } } },
});
const numbers = (answer: { results: { number: number }[] }) =>
  answer.results.map(({ number }) => number);
const repos = (count: number, name = "r") =>
  Array.from({ length: count }, (_, index) => `example/${name}${index}`);

test("keeps what GitHub would read as a qualifier or an operator out of a query", () => {
  expect(searchWords('dark repo:other/place -draft "OR" cart')).toEqual([
    "dark",
    "repo",
    "other",
    "place",
    "draft",
    "cart",
  ]);
  expect(searchDocument(["a/b"], searchWords("x is:open user:me"), null)).toContain(
    '"x is open user me in:title sort:updated-desc repo:a/b"',
  );
  expect([searchNumber("#233"), searchNumber("233"), searchNumber("v233")]).toEqual([
    233,
    233,
    null,
  ]);
});

test("reads states and checks", () => {
  const states = [
    node(1, "a"),
    node(1, "a", { isDraft: true, commits: { nodes: [] } }),
    node(1, "a", { state: "MERGED", isDraft: true }),
    node(1, "a", { __typename: "Issue", state: "CLOSED", commits: undefined }),
  ].map((raw) => {
    const found = parseFound(raw)!;
    return [found.kind, found.state, found.checks];
  });
  expect(states).toEqual([
    ["pull", "open", "failing"],
    ["pull", "draft", null],
    ["pull", "merged", "failing"],
    ["issue", "closed", null],
  ]);
  expect(parseFound({})).toBeNull();
});

test("tells what waits in the merge queue, and why an issue was closed", () => {
  const queued = (extra: Record<string, unknown>) => parseFound(node(1, "a", extra))!.inMergeQueue;
  expect(queued({ isInMergeQueue: true })).toBe(true);
  expect([queued({}), queued({ isInMergeQueue: false })]).toEqual([false, false]);
  expect(queued({ state: "MERGED", isInMergeQueue: true })).toBe(false);
  const reason = (extra: Record<string, unknown>) =>
    parseFound(node(1, "a", { __typename: "Issue", state: "CLOSED", ...extra }))!.reason;
  expect(
    ["COMPLETED", "NOT_PLANNED", "DUPLICATE", null].map((stateReason) => reason({ stateReason })),
  ).toEqual(["completed", "not_planned", "not_planned", "completed"]);
  expect(reason({ state: "OPEN", stateReason: "REOPENED" })).toBeNull();
  expect(parseFound(node(1, "a", { state: "CLOSED" }))!.reason).toBeNull();
});

test("adds what was known to what GitHub found, and asks once for the same words", async () => {
  const elsewhere = { ...known, repo: "other/place", url: "https://github.com/other/place/pull/7" };
  const app = searching({ known: [known, elsewhere, { ...known, title: "Cart", url: "x" }] });
  const [answer] = await Promise.all([app.find("dark"), app.find("dark")]);
  expect(answer.results.map(({ number, threadId }) => [number, threadId])).toEqual([
    [5, "thr_dark"],
    [7, null],
  ]);
  expect([answer.capped, answer.failure]).toEqual([false, null]);
  await app.find("dark");
  expect(app.documents).toHaveLength(1);
  app.clock.now += 61_000;
  await app.find("dark");
  expect(app.documents).toHaveLength(2);
});

test("says when there's more than it lists", async () => {
  const app = searching({ known: [known] });
  expect((await app.find("dark", 1)).capped).toBe(true);
  app.answers.reply = () => found([node(5, "Dark theme")], 40);
  expect((await app.find("theme")).capped).toBe(true);
});

test("asks for the repositories in use apart from the others, a few at a time", async () => {
  const app = searching({ inUse: repos(60), others: repos(70, "s") });
  await app.find("dark");
  const counts = app.documents.map((document) => document.match(/repo:/g)!.length);
  expect(counts).toEqual([50, 50, 30]);
  expect(app.documents[0]).toContain("repo:example/r49 ");
  expect(app.documents[0]).not.toContain("repo:example/r50");
});

test("doesn't wait long for the others, and has their answer the next time", async () => {
  const app = searching({ others: repos(3, "s") });
  app.answers.later = "example/s0";
  app.answers.reply = (document) =>
    found([node(document.includes("example/s0") ? 8 : 5, "Dark theme")]);
  const early = await app.find("dark");
  expect(numbers(early)).toEqual([5]);
  expect(early.failure).toBe(`Not all repositories were searched. ${SEARCH_FAILURES.slow}`);
  app.release();
  const whole = await app.find("dark");
  expect([numbers(whole), whole.failure]).toEqual([[8, 5], null]);
  expect(app.documents).toHaveLength(2);
});

test("lists the rest and says so when GitHub refuses a part", async () => {
  const app = searching({ others: repos(3, "s") });
  app.answers.reply = (document) =>
    document.includes("example/s0")
      ? { raw: { data: { found: null }, errors: [{ type: "RESOURCE_LIMITS_EXCEEDED" }] } }
      : found([node(5, "Dark theme")]);
  const answer = await app.find("dark");
  expect(numbers(answer)).toEqual([5]);
  expect(answer.failure).toBe(`Not all repositories were searched. ${SEARCH_FAILURES.refused}`);
});

test("looks for a number in the repositories in use, the likeliest first", async () => {
  const other = (repo: string, number: number, title: string) => ({
    ...node(number, title),
    url: `https://github.com/${repo}/pull/${number}`,
    repository: { nameWithOwner: repo },
  });
  const inUse = repos(12);
  const app = searching({ inUse, others: ["example/s"], known: [{ ...known, repo: "example/s" }] });
  app.answers.reply = (document) =>
    document.includes("example/r11")
      ? found([other("example/r11", 7, "Late"), other("example/r11", 900, "Mentions it")], 80)
      : found([other("example/r3", 7, "Early"), other("example/r3", 31, "Add 7 colors")]);
  const answer = await app.find("#7");
  expect(answer.results.map(({ repo, number }) => [repo, number])).toEqual([
    ["example/r3", 7],
    ["example/r11", 7],
    ["example/s", 7],
    ["example/r3", 31],
  ]);
  expect([answer.capped, answer.failure]).toEqual([false, null]);
  expect(app.documents).toHaveLength(2);
  expect(app.documents.join()).not.toContain("in:title");
  app.answers.reply = () => found([]);
  expect((await app.find("#8")).failure).toBe(NUMBER_ONLY_IN_USE);
});

test("without an answer from GitHub, finds what it has seen and says why", async () => {
  const app = searching();
  await app.find("dark theme");
  app.answers.reply = () => ({ raw: null, takes: SEARCH_TIMEOUT_MS });
  const slow = await app.find("dar");
  expect([slow.results.length, slow.failure]).toEqual([1, SEARCH_FAILURES.slow]);
  app.answers.reply = () => ({ raw: null });
  expect((await app.find("dar")).failure).toBe(SEARCH_FAILURES.unreachable);
  expect((await searching({ hasGh: false }).find("dark")).failure).toBe(SEARCH_FAILURES.noGh);
  expect(await searching({ inUse: [] }).find("dark")).toEqual({
    results: [],
    capped: false,
    failure: null,
  });
});

test("counts searches, and keeps the last ones for the repositories in use", async () => {
  const app = searching({ others: repos(150, "s") });
  for (let index = 0; index < 11; index++) await app.find(`dark ${index}x`);
  expect(app.documents).toHaveLength(44);
  const short = await app.find("dark last");
  expect(short.failure).toBe(`Not all repositories were searched. ${SEARCH_FAILURES.often}`);
  expect(app.documents).toHaveLength(45);
  for (let index = 0; index < 15; index++) await app.find(`theme ${index}x`);
  expect(app.documents).toHaveLength(SEARCHES_PER_MINUTE);
  expect((await app.find("one more")).failure).toBe(SEARCH_FAILURES.often);
});

test("doesn't ask at all for a minute after a refusal", async () => {
  const app = searching();
  app.answers.reply = () => ({ raw: { data: null, errors: [{ type: "RATE_LIMITED" }] } });
  expect((await app.find("dark")).failure).toBe(SEARCH_FAILURES.often);
  app.answers.reply = () => found([]);
  expect((await app.find("dark")).failure).toBe(SEARCH_FAILURES.often);
  expect(app.documents).toHaveLength(1);
  app.clock.now += 61_000;
  expect((await app.find("dark")).failure).toBeNull();
});
