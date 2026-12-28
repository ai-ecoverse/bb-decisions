// Finds pull requests and issues by the words in their title, or by number,
// over the repositories of bb's projects. What people search for may be
// private, so no query is ever logged. Server only.
import { z } from "zod";
import type { WorkItem, WorkSearch } from "./decisions-contract.ts";
import { githubGraphql, isRateLimited, type GhRunner } from "./gh-cli.ts";
import { isGraphqlRateLimited } from "./pr-watch.ts";

export type FoundItem = Omit<WorkItem, "threadId">;

/**
 * GitHub's 30 searches a minute are for its REST API: GraphQL searches don't
 * count there, but cost a point of 5,000 an hour each. The last few are kept for
 * the repositories in use.
 */
export const SEARCHES_PER_MINUTE = 60;
const SEARCHES_FOR_ALL = 45;
export const SEARCH_TIMEOUT_MS = 6_000;
/** How long the repositories in use wait for the others. */
export const SEARCH_AIM_MS = 2_000;
const MINUTE_MS = 60_000;
const ANSWER_FRESH_MS = MINUTE_MS;
const MAX_ANSWERS = 50;
const MAX_REMEMBERED = 2_000;
/** GitHub takes its time for each result rather than for each repository. */
const RESULTS_PER_SEARCH = 10;
const REPOS_PER_SEARCH = 50;
/** Nearly every repository has a low number, and each is a result. */
const REPOS_PER_NUMBER_SEARCH = 10;
/** The repositories that are asked first, and the only ones for a number. */
export const REPOS_IN_USE = 50;

export const SEARCH_FAILURES = {
  noGh: "The GitHub command line tool isn't set up on the machine bb runs on.",
  often: "GitHub was asked too often. Try again in a minute.",
  slow: "GitHub didn't answer in time.",
  unreachable: "GitHub couldn't be reached.",
  refused: "GitHub refused a part of the search.",
} as const;

const partly = (reason: string) => `Not all repositories were searched. ${reason}`;
export const NUMBER_ONLY_IN_USE =
  "A number is only looked for in the repositories with open threads.";

/** Repositories by how likely the person means them. */
export interface RankedRepos {
  /** Those with open threads, the latest first. */
  inUse: string[];
  others: string[];
}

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
  isInMergeQueue: z.boolean().optional(),
  stateReason: z.string().nullish(),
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
    inMergeQueue: state === "open" && node.isInMergeQueue === true,
    reason:
      node.__typename !== "Issue" || node.state !== "CLOSED"
        ? null
        : node.stateReason === "NOT_PLANNED" || node.stateReason === "DUPLICATE"
          ? "not_planned"
          : "completed",
    checks: checksOf(node.commits?.nodes[0]?.commit.statusCheckRollup?.state),
    url: node.url,
    updatedAt: Date.parse(node.updatedAt),
  };
}

const FIELDS = `__typename
  ... on PullRequest { number title url state updatedAt isDraft isInMergeQueue repository { nameWithOwner }
    commits(last: 1) { nodes { commit { statusCheckRollup { state } } } } }
  ... on Issue { number title url state stateReason updatedAt repository { nameWithOwner } }`;

function inBatches<T>(items: readonly T[], size: number): T[][] {
  return Array.from({ length: Math.ceil(items.length / size) }, (_, index) =>
    items.slice(index * size, (index + 1) * size),
  );
}

/**
 * One search of some repositories. GitHub looks for a number everywhere but in the
 * title, and has the pull request or issue of that number first.
 */
export function searchDocument(
  repos: readonly string[],
  words: readonly string[],
  number: number | null,
): string {
  const query = [
    ...(number === null ? [...words, "in:title", "sort:updated-desc"] : [String(number)]),
    ...repos.map((repo) => `repo:${repo}`),
  ].join(" ");
  return `query { found: search(type: ISSUE, first: ${RESULTS_PER_SEARCH}, query: ${JSON.stringify(query)}) {
    issueCount nodes { ${FIELDS} } } }`;
}

const answerSchema = z.object({
  data: z.object({ found: z.object({ issueCount: z.number(), nodes: z.array(z.unknown()) }) }),
});

/** Null when GitHub gave no search result at all, as for a query it refused. */
export function parseSearch(raw: unknown): { items: FoundItem[]; total: number } | null {
  const answer = answerSchema.safeParse(raw);
  if (!answer.success) return null;
  const { issueCount, nodes } = answer.data.data.found;
  return {
    items: nodes.map(parseFound).filter((item) => item !== null),
    total: issueCount,
  };
}

function wasRefused(errors: unknown): boolean {
  return (
    Array.isArray(errors) &&
    errors.some(
      (error) => (error as { type?: unknown } | null)?.type === "RESOURCE_LIMITS_EXCEEDED",
    )
  );
}

type Asked = { items: FoundItem[]; total: number; failure: string | null };

/**
 * Asks GitHub for the repositories in use and for the others at the same time, and
 * answers without the others if they take longer than `SEARCH_AIM_MS`. Their
 * answer is there for the next one who asks. Without any answer it still finds
 * what it has seen before.
 */
export function createWorkSearch(deps: {
  gh(): Promise<GhRunner | null>;
  repos(): Promise<RankedRepos>;
  /** Pull requests known without asking GitHub. */
  known(): FoundItem[];
  threadIds(items: readonly FoundItem[]): Promise<ReadonlyMap<string, string>>;
  now?: () => number;
  wait?: (ms: number) => Promise<void>;
}) {
  const now = deps.now ?? Date.now;
  const wait = deps.wait ?? ((ms: number) => new Promise((resolve) => setTimeout(resolve, ms)));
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

  const ask = async (document: string, searches: number): Promise<Asked> => {
    const gh = await deps.gh();
    if (gh === null) return failed(SEARCH_FAILURES.noGh);
    const startedAt = now();
    asks = asks.filter((at) => startedAt - at < MINUTE_MS);
    if (startedAt < pausedUntil || asks.length >= searches) {
      return failed(SEARCH_FAILURES.often);
    }
    asks.push(startedAt);
    const response = await githubGraphql(gh, document, SEARCH_TIMEOUT_MS);
    const errors = (response.raw as { errors?: unknown } | null)?.errors;
    const found = parseSearch(response.raw);
    if (found !== null) {
      remember(found.items);
      return { ...found, failure: wasRefused(errors) ? SEARCH_FAILURES.refused : null };
    }
    if (wasRefused(errors)) return failed(SEARCH_FAILURES.refused);
    if (isRateLimited(response) || isGraphqlRateLimited(errors ?? null, response.stderr)) {
      pausedUntil = now() + MINUTE_MS;
      return failed(SEARCH_FAILURES.often);
    }
    const isSlow = now() - startedAt >= SEARCH_TIMEOUT_MS;
    return failed(isSlow ? SEARCH_FAILURES.slow : SEARCH_FAILURES.unreachable);
  };

  const askOnce = (document: string, searches: number): Promise<Asked> => {
    const last = answers.get(document);
    if (last !== undefined && now() - last.at < ANSWER_FRESH_MS) return last.asked;
    const asked = ask(document, searches);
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

  /** What there is once all have answered, or those in use have and it's time. */
  const gather = async (first: Promise<Asked>[], rest: Promise<Asked>[]): Promise<Asked[]> => {
    const late = failed(SEARCH_FAILURES.slow);
    const answered = [...first, ...rest].map(() => late);
    const settled = [...first, ...rest].map(async (asked, index) => {
      answered[index] = await asked.catch(() => failed(SEARCH_FAILURES.unreachable));
    });
    const inUse = Promise.all([...settled.slice(0, first.length), wait(SEARCH_AIM_MS)]);
    await Promise.race([Promise.all(settled), inUse]);
    return answered;
  };

  return async ({ query, limit }: { query: string; limit: number }): Promise<WorkSearch> => {
    const { inUse, others } = await deps.repos();
    const ranked = [...inUse, ...others];
    const words = searchWords(query);
    const number = searchNumber(query);
    if (ranked.length === 0 || words.length === 0) {
      return { results: [], capped: false, failure: null };
    }
    // The order within a search changes nothing, and the same search has one answer.
    const searches = (repos: readonly string[], size: number, allowed: number) =>
      inBatches(repos, size).map((batch) =>
        askOnce(searchDocument([...batch].sort(), words, number), allowed),
      );
    // Without open threads, the latest ones will do.
    const firstCount = Math.min(inUse.length || REPOS_IN_USE, REPOS_IN_USE);
    const first = searches(
      ranked.slice(0, firstCount),
      number === null ? REPOS_PER_SEARCH : REPOS_PER_NUMBER_SEARCH,
      SEARCHES_PER_MINUTE,
    );
    const rest =
      number === null ? searches(ranked.slice(firstCount), REPOS_PER_SEARCH, SEARCHES_FOR_ALL) : [];
    const parts = await gather(first, rest);

    const places = new Map(ranked.map((repo, index) => [repo.toLowerCase(), index]));
    const isMeant = (item: FoundItem) => number === null || matchesWords(item, words, number);
    const found = new Map(
      parts.flatMap((part) => part.items.filter(isMeant)).map((item) => [item.url, item]),
    );
    for (const item of [...seen.values(), ...deps.known()]) {
      if (found.has(item.url) || !places.has(item.repo.toLowerCase())) continue;
      if (matchesWords(item, words, number)) found.set(item.url, item);
    }
    const isNumber = (item: FoundItem) => (item.number === number ? 1 : 0);
    const placeOf = (item: FoundItem) =>
      number === null ? 0 : (places.get(item.repo.toLowerCase()) ?? ranked.length);
    const items = [...found.values()].sort(
      (a, b) =>
        isNumber(b) - isNumber(a) ||
        placeOf(a) - placeOf(b) ||
        (b.updatedAt ?? 0) - (a.updatedAt ?? 0),
    );
    const shown = items.slice(0, limit);
    const threadIds = await deps.threadIds(shown);
    const results = shown.map((item) =>
      Object.assign({}, item, { threadId: threadIds.get(item.url) ?? null }),
    );
    const failures = parts.flatMap(({ failure }) => (failure === null ? [] : [failure]));
    const isPartial = failures.length < parts.length || failures[0] === SEARCH_FAILURES.refused;
    const failure =
      failures.length > 0
        ? isPartial
          ? partly(failures[0]!)
          : failures[0]!
        : number !== null && results.length === 0 && ranked.length > firstCount
          ? NUMBER_ONLY_IN_USE
          : null;
    return {
      results,
      capped:
        items.length > limit ||
        (number === null && parts.some((part) => part.total > part.items.length)),
      failure,
    };
  };
}
