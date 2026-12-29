// The open issues of one repository, those with the latest news first. Server only.
import { z } from "zod";
import type { FoundItem } from "./work-search.ts";
import { githubGraphql, type GhRunner } from "./gh-cli.ts";
import { parseFound, SEARCH_FAILURES, SEARCH_TIMEOUT_MS } from "./work-search.ts";

const FRESH_MS = 60_000;
export const MOST_ISSUES = 30;

const FIELDS = `nameWithOwner hasIssuesEnabled
  issues(first: ${MOST_ISSUES}, states: OPEN, orderBy: { field: UPDATED_AT, direction: DESC }) {
    nodes { __typename number title url state stateReason updatedAt repository { nameWithOwner } } }`;

export function issuesDocument(repo: string): string {
  const [owner, name] = repo.split("/");
  return `query { repository(owner: ${JSON.stringify(owner)}, name: ${JSON.stringify(name)}) {
    ${FIELDS} parent { ${FIELDS} } } }`;
}

const repoSchema = z.object({
  nameWithOwner: z.string(),
  hasIssuesEnabled: z.boolean(),
  issues: z.object({ nodes: z.array(z.unknown()) }),
});
const answerSchema = z.object({
  data: z.object({ repository: repoSchema.extend({ parent: repoSchema.nullable() }) }),
});

export interface RepoIssues {
  /** Where they are: a fork without issues of its own has those of its parent. */
  repo: string | null;
  isUpstream: boolean;
  items: FoundItem[];
  failure: string | null;
}

export function parseIssues(raw: unknown): RepoIssues | null {
  const answer = answerSchema.safeParse(raw);
  if (!answer.success) return null;
  const { parent, ...own } = answer.data.data.repository;
  const isUpstream = !own.hasIssuesEnabled && parent !== null && parent.hasIssuesEnabled;
  const source = isUpstream ? parent : own;
  return {
    repo: source.nameWithOwner,
    isUpstream,
    items: source.hasIssuesEnabled
      ? source.issues.nodes.map(parseFound).filter((item) => item !== null)
      : [],
    failure: null,
  };
}

/** Each repository is asked for once a minute at most. */
export function createIssueReader(deps: { gh(): Promise<GhRunner | null>; now?: () => number }) {
  const now = deps.now ?? Date.now;
  const answers = new Map<string, { at: number; asked: Promise<RepoIssues> }>();
  const failed = (failure: string): RepoIssues => ({
    repo: null,
    isUpstream: false,
    items: [],
    failure,
  });

  const ask = async (repo: string): Promise<RepoIssues> => {
    const gh = await deps.gh();
    if (gh === null) return failed(SEARCH_FAILURES.noGh);
    const { raw } = await githubGraphql(gh, issuesDocument(repo), SEARCH_TIMEOUT_MS);
    return parseIssues(raw) ?? failed(SEARCH_FAILURES.unreachable);
  };

  return (repo: string): Promise<RepoIssues> => {
    const key = repo.toLowerCase();
    const last = answers.get(key);
    if (last !== undefined && now() - last.at < FRESH_MS) return last.asked;
    const asked = ask(repo).catch(() => failed(SEARCH_FAILURES.unreachable));
    const next = { at: now(), asked };
    answers.set(key, next);
    void asked.then(({ failure }) => {
      if (failure !== null && answers.get(key) === next) answers.delete(key);
    });
    return asked;
  };
}
