// Renovate keeps one issue open in every repository: its Dependency Dashboard.
// Nobody can resolve it, so coordinator rows leave it out of every number.

/** GraphQL's `createdBy` filter wants the bot suffix that `author.login` leaves off. */
export const RENOVATE_CREATOR = "renovate[bot]";

const RENOVATE_LOGINS = new Set(["renovate", "renovate[bot]", "app/renovate"]);

/**
 * What Renovate writes into every dashboard: its introduction, or the comments
 * behind the checkboxes. A repository can replace the introduction (and the
 * title), and an idle one can lack every checkbox.
 */
const DASHBOARD_CONTENT = [
  "This issue lists Renovate updates and detected dependencies",
  "This repository currently has no open or pending branches.",
  /<!-- (?:manual job|create-config-migration-pr|[a-z]+(?:-[a-z]+)*-branch=[^>]+|(?:approve|create|rebase)-all-[a-z-]+) -->/,
];

export const isByRenovate = ({ author }: { author?: { login: string } | null | undefined }) =>
  author != null && RENOVATE_LOGINS.has(author.login);

/**
 * Whether an issue is Renovate's dashboard. Neither the author nor the title
 * decides it: Renovate also reports configuration errors, which someone has to
 * fix, and repositories can rename the dashboard.
 */
export function isRenovateDashboard(issue: {
  author: { login: string } | null;
  body: string;
}): boolean {
  if (!isByRenovate(issue)) return false;
  return DASHBOARD_CONTENT.some((content) =>
    typeof content === "string" ? issue.body.includes(content) : content.test(issue.body),
  );
}
