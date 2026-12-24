// Finds pull requests and issues by the words in their title, or by number,
// over the repositories of bb's projects. What people search for may be
// private, so no query is ever logged. Server only.
import { z } from "zod";
import type { WorkItem, WorkSearch } from "./decisions-contract.ts";
import { githubGraphql, isRateLimited, type GhRunner } from "./gh-cli.ts";
import { isGraphqlRateLimited } from "./pr-watch.ts";

export type FoundItem = Omit<WorkItem, "threadId">;

/** GitHub allows 30 searches a minute; the rest is for whoever else asks. */
export const SEARCHES_PER_MINUTE = 20;
export const SEARCH_TIMEOUT_MS = 6_000;
const MINUTE_MS = 60_000;
const ANSWER_FRESH_MS = MINUTE_MS;
const MAX_ANSWERS = 50;
const MAX_REMEMBERED = 2_000;
const REPOS_PER_SEARCH = 50;

export const SEARCH_FAILURES = {
  noGh: "The GitHub command line tool isn't set up on the machine bb runs on.",
  often: "GitHub was asked too often. Try again in a minute.",
  slow: "GitHub didn't answer in time.",
  unreachable: "GitHub couldn't be reached.",
} as const;

const OPERATORS = new Set(["and", "or", "not"]);

/**
 * The words of a query. Whatever GitHub reads as an operator or a qualifier goes,
 * so that `repo:` can't lead out of the person's own repositories.
 */
export function searchWords(query: string): string[] {
  return query
    .split(/[^\p{L}\p{M}\p{N}_.-]+/u)
    .map((word) => word.replace(/^[-.]+|[-.]+$/gu, ""))
    .filter((word) => word.length > 0 && !OPERATORS.has(word.toLowerCase()));
}

export function searchNumber(query: string): number | null {
  const match = /^#?([1-9]\d{0,8})$/.exec(query.trim());
  return match === null ? null : Number(match[1]);
}

const plain = (text: string) =>
  text
    .normalize("NFD")
    .replace(/\p{M}+/gu, "")
    .toLowerCase();

export function matchesWords(item: FoundItem, words: readonly string[], number: number | null) {
  if (number !== null && item.number === number) return true;
  const title = plain(item.title);
  return words.length > 0 && words.every((word) => title.includes(plain(word)));
}

const nodeSchema = z.object({
  __typename: z.enum(["PullRequest", "Issue"]),
  number: z.number(),
  title: z.string(),
  url: z.string(),
  state: z.enum(["OPEN", "CLOSED", "MERGED"]),
  updatedAt: z.string(),
  isDraft: z.boolean().optional(),
  repository: z.object({ nameWithOwner: z.string() }),
  commits: z
    .object({
      nodes: z.array(
        z.object({
          commit: z.object({ statusCheckRollup: z.object({ state: z.string() }).nullable() }),
        }),
      ),
    })
    .optional(),
});

function checksOf(rollup: string | undefined): WorkItem["checks"] {
  if (rollup === "SUCCESS") return "passing";
  if (rollup === "FAILURE" || rollup === "ERROR") return "failing";
  return rollup === "PENDING" || rollup === "EXPECTED" ? "pending" : null;
}

export function parseFound(raw: unknown): FoundItem | null {
  const parsed = nodeSchema.safeParse(raw);
  if (!parsed.success) return null;
  const node = parsed.data;
  const state = node.state === "OPEN" && node.isDraft ? "draft" : node.state.toLowerCase();
  return {
    kind: node.__typename === "Issue" ? "issue" : "pull",
    repo: node.repository.nameWithOwner,
    number: node.number,
    title: node.title,
    state: state as WorkItem["state"],
    checks: checksOf(node.commits?.nodes[0]?.commit.statusCheckRollup?.state),
    url: node.url,
    updatedAt: Date.parse(node.updatedAt),
  };
}

const FIELDS = `__typename
  ... on PullRequest { number title url state updatedAt isDraft repository { nameWithOwner }
    commits(last: 1) { nodes { commit { statusCheckRollup { state } } } } }
  ... on Issue { number title url state updatedAt repository { nameWithOwner } }`;

function inBatches<T>(items: readonly T[], size: number): T[][] {
  return Array.from({ length: Math.ceil(items.length / size) }, (_, index) =>
    items.slice(index * size, (index + 1) * size),
  );
}

/** One request for all of it: a search for the words, and each repository's own number. */
export function searchDocument(
  repos: readonly string[],
  words: readonly string[],
  number: number | null,
  limit: number,
): string {
  const searches = inBatches(repos, REPOS_PER_SEARCH).map((batch, index) => {
    const query = [
      ...words,
      "in:title",
      "sort:updated-desc",
      ...batch.map((repo) => `repo:${repo}`),
    ].join(" ");
    return `s${index}: search(type: ISSUE, first: ${limit}, query: ${JSON.stringify(query)}) {
      issueCount nodes { ${FIELDS} } }`;
  });
  const numbers =
    number === null
      ? []
      : repos.map((repo, index) => {
          const [owner, name] = repo.split("/");
          return `n${index}: repository(owner: ${JSON.stringify(owner)}, name: ${JSON.stringify(name)}) {
            issueOrPullRequest(number: ${number}) { ${FIELDS} } }`;
        });
  return `query { ${[...searches, ...numbers].join("\n")} }`;
}

const searchSchema = z.object({ issueCount: z.number(), nodes: z.array(z.unknown()) });

/** Null when GitHub gave no search result at all, as for a query it refused. */
export function parseSearch(raw: unknown): { items: FoundItem[]; total: number } | null {
  const data = (raw as { data?: Record<string, unknown> | null } | null)?.data;
  if (!data) return null;
  const items: FoundItem[] = [];
  let total = 0;
  let isAnswered = false;
  for (const [alias, value] of Object.entries(data)) {
    if (alias.startsWith("n")) {
      const found = parseFound(
        (value as { issueOrPullRequest?: unknown } | null)?.issueOrPullRequest,
      );
      if (found !== null) items.push(found);
      continue;
    }
    const search = searchSchema.safeParse(value);
    if (!search.success) continue;
    isAnswered = true;
    total += search.data.issueCount;
    for (const node of search.data.nodes) {
      const found = parseFound(node);
      if (found !== null) items.push(found);
    }
  }
  return isAnswered ? { items, total } : null;
}

type Asked = { items: FoundItem[]; total: number; failure: string | null };

/**
 * Asks GitHub at most `SEARCHES_PER_MINUTE` times a minute and for as long as
 * `SEARCH_TIMEOUT_MS`. Without an answer it still finds what it has seen before.
 */
export function createWorkSearch(deps: {
  gh(): Promise<GhRunner | null>;
  repos(): Promise<string[]>;
  /** Pull requests known without asking GitHub. */
  known(): FoundItem[];
  threadIds(items: readonly FoundItem[]): Promise<ReadonlyMap<string, string>>;
  now?: () => number;
}) {
  const now = deps.now ?? Date.now;
  const seen = new Map<string, FoundItem>();
  const answers = new Map<string, { at: number; asked: Promise<Asked> }>();
  let asks: number[] = [];
  let pausedUntil = 0;

  const remember = (items: readonly FoundItem[]) => {
    for (const item of items) {
      seen.delete(item.url);
      seen.set(item.url, item);
    }
    for (const url of seen.keys()) {
      if (seen.size <= MAX_REMEMBERED) break;
      seen.delete(url);
    }
  };

  const failed = (failure: string): Asked => ({ items: [], total: 0, failure });

  const ask = async (document: string): Promise<Asked> => {
    const gh = await deps.gh();
    if (gh === null) return failed(SEARCH_FAILURES.noGh);
    const startedAt = now();
    asks = asks.filter((at) => startedAt - at < MINUTE_MS);
    if (startedAt < pausedUntil || asks.length >= SEARCHES_PER_MINUTE) {
      return failed(SEARCH_FAILURES.often);
    }
    asks.push(startedAt);
    const response = await githubGraphql(gh, document, SEARCH_TIMEOUT_MS);
    // A number that one repository doesn't have is an error next to the rest.
    const found = parseSearch(response.raw);
    if (found !== null) {
      remember(found.items);
      return { ...found, failure: null };
    }
    const errors = (response.raw as { errors?: unknown } | null)?.errors;
    if (isRateLimited(response) || isGraphqlRateLimited(errors ?? null, response.stderr)) {
      pausedUntil = now() + MINUTE_MS;
      return failed(SEARCH_FAILURES.often);
    }
    const isSlow = now() - startedAt >= SEARCH_TIMEOUT_MS;
    return failed(isSlow ? SEARCH_FAILURES.slow : SEARCH_FAILURES.unreachable);
  };

  const askOnce = (document: string): Promise<Asked> => {
    const last = answers.get(document);
    if (last !== undefined && now() - last.at < ANSWER_FRESH_MS) return last.asked;
    const asked = ask(document);
    answers.delete(document);
    answers.set(document, { at: now(), asked });
    const forget = () => {
      if (answers.get(document)?.asked === asked) answers.delete(document);
    };
    void asked.then((answer) => {
      if (answer.failure !== null) forget();
    }, forget);
    if (answers.size > MAX_ANSWERS) answers.delete(answers.keys().next().value!);
    return asked;
  };

  return async ({ query, limit }: { query: string; limit: number }): Promise<WorkSearch> => {
    const repos = await deps.repos();
    const words = searchWords(query);
    const number = searchNumber(query);
    if (repos.length === 0 || words.length === 0) {
      return { results: [], capped: false, failure: null };
    }
    const asked = await askOnce(searchDocument(repos, words, number, limit));
    const inScope = new Set(repos.map((repo) => repo.toLowerCase()));
    const found = new Map(asked.items.map((item) => [item.url, item]));
    for (const item of [...seen.values(), ...deps.known()]) {
      if (found.has(item.url) || !inScope.has(item.repo.toLowerCase())) continue;
      if (matchesWords(item, words, number)) found.set(item.url, item);
    }
    const isNumber = (item: FoundItem) => (item.number === number ? 1 : 0);
    const items = [...found.values()].sort(
      (a, b) => isNumber(b) - isNumber(a) || (b.updatedAt ?? 0) - (a.updatedAt ?? 0),
    );
    const shown = items.slice(0, limit);
    const threadIds = await deps.threadIds(shown);
    const results = shown.map((item) =>
      Object.assign({}, item, { threadId: threadIds.get(item.url) ?? null }),
    );
    return {
      results,
      capped: items.length > limit || asked.total > asked.items.length,
      failure: asked.failure,
    };
  };
}
