import { describe, expect, it } from "bun:test";
import { isRenovateDashboard } from "../lib/renovate-dashboard";

const INTRO = "This issue lists Renovate updates and detected dependencies. Read the docs.";
const issue = (login: string | null, title: string, body: string) => ({
  author: login === null ? null : { login },
  title,
  body,
});

describe("isRenovateDashboard", () => {
  it("knows the dashboard under each of Renovate's logins", () => {
    for (const login of ["renovate", "renovate[bot]", "app/renovate"]) {
      expect(isRenovateDashboard(issue(login, "Dependency Dashboard", INTRO))).toBe(true);
    }
  });

  it("knows a renamed dashboard with its own introduction by any marker", () => {
    for (const marker of [
      "<!-- manual job -->",
      "<!-- rebase-all-open-prs -->",
      "<!-- approve-all-pending-prs -->",
      "<!-- create-all-rate-limited-prs -->",
      "<!-- create-config-migration-pr -->",
      "<!-- unpend-branch=renovate/left-pad-2.x -->",
      "This repository currently has no open or pending branches.",
    ]) {
      const body = `Updates for acme/widgets\n\n - [ ] ${marker}`;
      expect(isRenovateDashboard(issue("renovate", "Widget updates", body))).toBe(true);
    }
  });

  it("counts issues of people, whatever they are called or quote", () => {
    for (const login of ["wile-e", null]) {
      expect(isRenovateDashboard(issue(login, "Dependency Dashboard", INTRO))).toBe(false);
    }
  });

  it("counts Renovate's configuration errors", () => {
    const body =
      "There is an error with this repository's Renovate configuration that needs to be fixed. As a precaution, Renovate will stop PRs until it is resolved.\n\nError type: Invalid JSON";
    const title = "Action Required: Fix Renovate Configuration";
    expect(isRenovateDashboard(issue("renovate", title, body))).toBe(false);
    expect(isRenovateDashboard(issue("renovate", "Dependency Dashboard", ""))).toBe(false);
  });

  it("counts issues of other bots", () => {
    for (const login of ["dependabot", "github-actions"]) {
      expect(isRenovateDashboard(issue(login, "Dependency Dashboard", INTRO))).toBe(false);
    }
  });
});
