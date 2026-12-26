// Whether people did anything in a repository since a time. Server only.
import { z } from "zod";
import { githubGraphql, type GhRunner } from "./gh-cli.ts";

const BOTS = new Set(["renovate", "dependabot", "github-actions", "semantic-release-bot"]);
/** What a release job commits, under whoever's name it has. */
const RELEASE = /^chore\(release\)/;
const PAGE = 50;

const actor = z.object({ login: z.string(), kind: z.string() }).nullable();

const newsSchema = z.object({
  defaultBranchRef: z
    .object({
      target: z.object({
        history: z.object({
          nodes: z.array(
            z.object({
              messageHeadline: z.string(),
              author: z
                .object({
                  name: z.string().nullable(),
                  user: z.object({ login: z.string() }).nullable(),
                })
                .nullable(),
            }),
          ),
        }),
      }),
    })
    .nullable(),
  issues: z.object({ nodes: z.array(z.object({ updatedAt: z.string(), author: actor })) }),
  pullRequests: z.object({ nodes: z.array(z.object({ updatedAt: z.string(), author: actor })) }),
});

const isBotName = (name: string | null | undefined): boolean =>
  name != null && (name.endsWith("[bot]") || BOTS.has(name));

/**
 * Commits on the default branch and issues or pull requests that changed since
 * then, leaving out bots, their dashboards and release commits. Null when
 * GitHub does not answer: that is not the same as a quiet repository.
 */
export async function hasRepoNews(
  gh: GhRunner,
  repo: string,
  since: number,
): Promise<boolean | null> {
  const [owner, name] = repo.split("/");
  const from = JSON.stringify(new Date(since).toISOString());
  const newest = `first: ${PAGE}, orderBy: { field: UPDATED_AT, direction: DESC }`;
  const person = "updatedAt author { login kind: __typename }";
  const response = await githubGraphql(
    gh,
    `query { repository(owner: ${JSON.stringify(owner)}, name: ${JSON.stringify(name)}) {
      defaultBranchRef { target { ... on Commit { history(first: ${PAGE}, since: ${from}) {
        nodes { messageHeadline author { name user { login } } } } } } }
      issues(${newest}, filterBy: { since: ${from} }) { nodes { ${person} } }
      pullRequests(${newest}) { nodes { ${person} } }
    } }`,
  );
  const parsed = newsSchema.safeParse(
    (response.raw as { data?: { repository?: unknown } } | null)?.data?.repository,
  );
  if (response.aborted || !parsed.success) return null;
  const { defaultBranchRef, issues, pullRequests } = parsed.data;
  const commits = defaultBranchRef?.target.history.nodes ?? [];
  return (
    commits.some(
      ({ messageHeadline, author }) =>
        !RELEASE.test(messageHeadline) &&
        !isBotName(author?.user?.login) &&
        !isBotName(author?.name),
    ) ||
    [...issues.nodes, ...pullRequests.nodes].some(
      ({ updatedAt, author }) =>
        Date.parse(updatedAt) > since && author?.kind !== "Bot" && !isBotName(author?.login),
    )
  );
}
