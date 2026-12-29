// What GitHub is asked for projects' pictures: one question for many repositories and
// each of their owners once, and what its answer says. Pure.
import { z } from "zod";
import { repoKey } from "./coordinator-projects.ts";

/** As many in one question; it costs one point of the 5,000 an hour. */
export const REPOS_PER_QUESTION = 100;
/** Large enough for a small copy, whatever the picture was before. */
const ICON_SIDE = 400;

export const ownerOf = (repo: string) => repoKey(repo).split("/")[0]!;

export function pictureQuestion(repos: readonly string[], owners: readonly string[]): string {
  const icon = `avatarUrl(size: ${ICON_SIDE})`;
  return `query ProjectPictures {
${repos
  .map((repo, index) => {
    const [owner, name] = repo.split("/");
    return `r${index}: repository(owner: ${JSON.stringify(owner)}, name: ${JSON.stringify(name)}) { isArchived usesCustomOpenGraphImage openGraphImageUrl owner { ${icon} } }`;
  })
  .join("\n")}
${owners.map((owner, index) => `o${index}: repositoryOwner(login: ${JSON.stringify(owner)}) { ${icon} }`).join("\n")}
}`;
}

const answerSchema = z.object({
  data: z.record(z.string(), z.unknown()),
  errors: z
    .array(
      z.object({
        type: z.string().optional(),
        path: z.array(z.union([z.string(), z.number()])).optional(),
      }),
    )
    .optional(),
});
const ownerSchema = z.object({ avatarUrl: z.string() });
const repositorySchema = z.object({
  isArchived: z.boolean(),
  usesCustomOpenGraphImage: z.boolean(),
  openGraphImageUrl: z.string(),
  owner: ownerSchema,
});
/** Then there is an answer: that it's gone, or not for this account. */
const REFUSALS = new Set(["NOT_FOUND", "FORBIDDEN"]);

export interface PictureAnswer {
  /** By `repoKey`: the picture its owner chose, or null. What GitHub left open is missing. */
  repos: Map<string, string | null>;
  /** By `repoKey`: those that are archived. */
  archived: Set<string>;
  /** By login: the icon's address, or null. */
  owners: Map<string, string | null>;
}

/** What GitHub answered, or null if it didn't. */
export function readPictureAnswer(
  raw: unknown,
  repos: readonly string[],
  owners: readonly string[],
): PictureAnswer | null {
  const answer = answerSchema.safeParse(raw).data;
  if (answer === undefined) return null;
  const refused = new Set(
    (answer.errors ?? [])
      .filter(({ type }) => type !== undefined && REFUSALS.has(type))
      .map(({ path }) => String(path?.[0])),
  );
  const failed = new Set((answer.errors ?? []).map(({ path }) => String(path?.[0])));
  const isOpen = (alias: string) =>
    answer.data[alias] === undefined || (failed.has(alias) && !refused.has(alias));

  const found: PictureAnswer = { repos: new Map(), archived: new Set(), owners: new Map() };
  const icons = new Map<string, string>();
  for (const [index, repo] of repos.entries()) {
    if (isOpen(`r${index}`)) continue;
    const read = repositorySchema.safeParse(answer.data[`r${index}`]).data;
    found.repos.set(repoKey(repo), read?.usesCustomOpenGraphImage ? read.openGraphImageUrl : null);
    if (read?.isArchived) found.archived.add(repoKey(repo));
    if (read !== undefined) icons.set(ownerOf(repo), read.owner.avatarUrl);
  }
  for (const [index, owner] of owners.entries()) {
    if (isOpen(`o${index}`)) continue;
    // One that was renamed is only found by its repositories.
    const icon = ownerSchema.safeParse(answer.data[`o${index}`]).data?.avatarUrl;
    found.owners.set(owner, icon ?? icons.get(owner) ?? null);
  }
  return found;
}
