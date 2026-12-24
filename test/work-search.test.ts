import { expect, test } from "bun:test";
import type { GhRunner } from "../lib/gh-cli";
import {
  createWorkSearch,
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
  checks: null,
  url: "https://github.com/example/shop/pull/7",
  updatedAt: null,
};

function searching(options: { repos?: string[]; known?: FoundItem[]; hasGh?: boolean } = {}) {
  const clock = { now: 1_000_000 };
  const documents: string[] = [];
  const reply = {
    raw: { data: { s0: { issueCount: 1, nodes: [node(5, "Dark theme")] } } } as unknown,
    stderr: "",
    takes: 0,
  };
  const gh: GhRunner = {
    async run(args) {
      documents.push(args.at(-1)!);
      clock.now += reply.takes;
      const stdout = reply.raw === null ? "" : JSON.stringify(reply.raw);
      return { stdout, stderr: reply.stderr, exitCode: reply.raw ? 0 : 1, aborted: false };
    },
  };
  const search = createWorkSearch({
    gh: async () => (options.hasGh === false ? null : gh),
    repos: async () => options.repos ?? ["example/shop"],
    known: () => options.known ?? [],
    threadIds: async () => new Map([["https://github.com/example/shop/pull/5", "thr_dark"]]),
    now: () => clock.now,
  });
  return { clock, documents, reply, find: (query: string, limit = 10) => search({ query, limit }) };
}

test("keeps what GitHub would read as a qualifier or an operator out of a query", () => {
  expect(searchWords('dark repo:other/place -draft "OR" cart')).toEqual([
    "dark",
    "repo",
    "other",
    "place",
    "draft",
    "cart",
  ]);
  expect(searchDocument(["a/b"], searchWords("x is:open user:me"), null, 5)).toContain(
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
  app.reply.raw = { data: { s0: { issueCount: 40, nodes: [node(5, "Dark theme")] } } };
  expect((await app.find("theme")).capped).toBe(true);
});

test("finds a number in every repository, even where some don't have it", async () => {
  const app = searching({ repos: ["example/shop", "example/site"] });
  app.reply.raw = {
    data: {
      s0: { issueCount: 1, nodes: [node(900, "Add 5 colors")] },
      n0: { issueOrPullRequest: node(5, "Dark theme") },
      n1: null,
    },
    errors: [{ type: "NOT_FOUND" }],
  };
  expect((await app.find("#5")).results.map(({ number }) => number)).toEqual([5, 900]);
  expect(app.documents[0]).toContain('n1: repository(owner: "example", name: "site")');
});

test("without an answer from GitHub, finds what it has seen and says why", async () => {
  const app = searching();
  await app.find("dark theme");
  app.reply.raw = null;
  app.reply.takes = SEARCH_TIMEOUT_MS;
  const slow = await app.find("dar");
  expect([slow.results.length, slow.failure]).toEqual([1, SEARCH_FAILURES.slow]);
  app.reply.takes = 0;
  expect((await app.find("dar")).failure).toBe(SEARCH_FAILURES.unreachable);
  expect((await searching({ hasGh: false }).find("dark")).failure).toBe(SEARCH_FAILURES.noGh);
  expect(await searching({ repos: [] }).find("dark")).toEqual({
    results: [],
    capped: false,
    failure: null,
  });
});

test("asks GitHub only so often, and not at all for a minute after a refusal", async () => {
  const app = searching();
  for (let index = 0; index < SEARCHES_PER_MINUTE; index++) await app.find(`dark ${index}x`);
  expect((await app.find("one more")).failure).toBe(SEARCH_FAILURES.often);
  expect(app.documents).toHaveLength(SEARCHES_PER_MINUTE);
  app.clock.now += 61_000;
  app.reply.raw = { data: null, errors: [{ type: "RATE_LIMITED" }] };
  expect((await app.find("one more")).failure).toBe(SEARCH_FAILURES.often);
  app.reply.raw = { data: { s0: { issueCount: 0, nodes: [] } } };
  expect((await app.find("one more")).failure).toBe(SEARCH_FAILURES.often);
  expect(app.documents).toHaveLength(SEARCHES_PER_MINUTE + 1);
  app.clock.now += 61_000;
  expect((await app.find("one more")).failure).toBeNull();
});
