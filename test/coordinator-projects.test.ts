import { describe, expect, test } from "bun:test";
import {
  describeProjects,
  groupProjects,
  parseProjectList,
  repoKey,
  rollUp,
} from "../lib/coordinator-projects";
import { backlogEstimate, median, mttrSeries, workerConcurrency } from "../lib/decisions";
import { combineMetrics, type RepoMeasurement } from "../lib/repo-metrics";
import { stopOnRateLimit } from "../lib/repo-readings";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const now = Date.UTC(2026, 11, 18, 15);

const projects = new Map([
  ["proj_a", { name: "Alpha", remote: "https://github.com/example-org/alpha.git" }],
  ["proj_docs", { name: "Alpha docs", remote: "git@github.com:Example-Org/Alpha.git" }],
  ["proj_b", { name: "Beta", remote: "https://github.com/example-org/beta" }],
  ["proj_twin1", { name: "Twin", remote: null }],
  ["proj_twin2", { name: "twin", remote: null }],
  ["proj_twin3", { name: "TWIN", remote: null }],
  ["proj_local", { name: "Notes", remote: null }],
]);

const resolved = (hours: number, daysAgo = 0): [number, number] => {
  const at = now - daysAgo * DAY - 60_000;
  return [at - hours * HOUR, at];
};

const measured = (repo: string, overrides: Partial<RepoMeasurement> = {}): RepoMeasurement => ({
  repo,
  prOpen: 2,
  prDraft: 1,
  prFailing: 1,
  prDraftFailing: 1,
  prPassing: 1,
  prMergedLastDay: 2,
  issuesOpen: 10,
  issuesClosed: 14,
  resolutions: [resolved(1)],
  computedAt: now,
  ...overrides,
});

const alpha = measured("example-org/alpha", {
  resolutions: [resolved(1), resolved(1), resolved(2)],
});
const beta = measured("example-org/beta", {
  prOpen: 3,
  prDraft: 0,
  prFailing: 0,
  issuesOpen: 50,
  issuesClosed: 7,
  resolutions: [resolved(90), resolved(5, 3)],
});
const repos = new Map([alpha, beta].map((value) => [repoKey(value.repo), { value }] as const));
const workersA = { spans: [resolved(3), [now - 7 * DAY, null] as [number, null]], computedAt: now };
const workersB = { spans: [resolved(8, 3)], computedAt: now };
const workers = new Map([
  ["proj_a", { value: workersA }],
  ["proj_b", { value: workersB }],
]);
const roll = (entries: string[], readings: Parameters<typeof rollUp>[1] = repos) =>
  rollUp(groupProjects(entries, projects, readings), readings, workers, now);

describe("a coordinator's project list", () => {
  test("takes project ids, project names and owner/repo, each once", () => {
    expect(parseProjectList("proj_a, beta ,example-org/gamma, Alpha,", projects)).toEqual({
      ok: true,
      entries: ["proj_a", "proj_b", "example-org/gamma"],
    });
  });

  test("prefers the exact spelling of a name and refuses to guess between equals", () => {
    expect(parseProjectList("twin", projects)).toEqual({ ok: true, entries: ["proj_twin2"] });
    const result = parseProjectList("tWiN", projects);
    expect(result).toEqual({
      ok: false,
      error:
        'More than one project is called "tWiN". Use its id: proj_twin1, proj_twin2, proj_twin3.',
    });
  });

  test("rejects the whole list for an unknown entry, naming each", () => {
    const result = parseProjectList("Alpha,nope,a/b/c", projects);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error).toContain('Unknown project "nope"');
    expect(result.error).toContain('Unknown project "a/b/c"');
    expect(result.error).toContain("GitHub owner/repo");
    expect(parseProjectList(" , ", projects).ok).toBe(false);
    expect(parseProjectList(Array(51).fill("Alpha").join(), projects).ok).toBe(false);
  });
});

describe("rolling projects up", () => {
  test("sums the counts, and the lines per project add up to the total", () => {
    const { metrics, projects: rows } = roll(["proj_a", "proj_b"]);
    expect(metrics).toMatchObject({ prOpen: 5, prDraft: 1, prFailing: 1, issuesOpen: 60 });
    for (const key of ["issuesOpen", "prOpen", "prDraft", "prFailing"] as const) {
      expect(rows.reduce((sum, row) => sum + row.counts![key], 0)).toBe(metrics![key]);
    }
    expect(rows.map((row) => [row.label, row.state])).toEqual([
      ["Alpha", "counted"],
      ["Beta", "counted"],
    ]);
  });

  test("the sparkline is the median over all the work, not an average of the projects'", () => {
    const { metrics } = roll(["proj_a", "proj_b"]);
    const union = [...alpha.resolutions, ...beta.resolutions, resolved(3), resolved(8, 3)].map(
      ([openedAt, resolvedAt]) => ({ openedAt, resolvedAt }),
    );
    expect(metrics!.mttr).toEqual(mttrSeries(union, now));
    const own = [
      combineMetrics("a", [alpha], [workersA]).mttr[13]!,
      combineMetrics("b", [beta], [workersB]).mttr[13]!,
    ];
    expect(metrics!.mttr[13]).toBe(median([1, 1, 2, 3, 90]));
    expect(metrics!.mttr[13]).not.toBe((own[0]! + own[1]!) / 2);
  });

  test("the backlog estimate uses pooled issues, closes and worker time", () => {
    const { metrics } = roll(["proj_a", "proj_b"]);
    const spans = [...workersA.spans, ...workersB.spans].map(([startedAt, endedAt]) => ({
      startedAt: startedAt!,
      endedAt: endedAt!,
    }));
    const expected = backlogEstimate(60, 21, workerConcurrency(spans, now));
    expect(expected.threadsForWeek).toBeGreaterThan(0);
    expect(metrics).toMatchObject(expected);
    expect(metrics!.closedPerDay).toBe(1.5);
    expect(metrics!.drainDays).toBe(40);
  });

  test("a repository two listed projects share counts once, with both projects' threads", () => {
    const entries = ["proj_a", "proj_docs", "example-org/ALPHA"];
    const groups = groupProjects(entries, projects, repos);
    expect(groups).toHaveLength(1);
    expect(groups[0]).toMatchObject({
      label: "Alpha + Alpha docs",
      projectIds: ["proj_a", "proj_docs"],
    });
    expect(roll(entries).metrics).toMatchObject({ issuesOpen: 10, prOpen: 2 });
  });

  test("a renamed repository listed under both names counts once", () => {
    const readings = new Map([...repos, ["example-org/old-alpha", { value: alpha }]]);
    const { metrics, projects: rows } = roll(["example-org/old-alpha", "proj_a"], readings);
    expect(rows).toHaveLength(1);
    expect(metrics!.issuesOpen).toBe(10);
  });

  test("a repository named directly brings its bb project's threads; without one, GitHub only", () => {
    const [named] = groupProjects(["example-org/beta"], projects, repos);
    expect(named!.projectIds).toEqual(["proj_b"]);
    const gamma = measured("example-org/gamma");
    const readings = new Map([[repoKey(gamma.repo), { value: gamma }]]);
    const { metrics, projects: rows } = roll(["example-org/gamma"], readings);
    expect(rows[0]).toMatchObject({
      label: "example-org/gamma",
      workersMissing: false,
      note: null,
    });
    expect(metrics).toEqual(combineMetrics("example-org/gamma", [gamma], []));
  });

  test("a project missing from the total says so; the others still count", () => {
    const readings = new Map([
      ["example-org/alpha", { value: alpha }],
      ["example-org/beta", { failedAt: now }],
    ]);
    const { metrics, projects: rows } = roll(
      ["proj_a", "proj_b", "example-org/gamma", "proj_deleted", "proj_local"],
      readings,
    );
    expect(metrics!.issuesOpen).toBe(10);
    expect(rows.map((row) => [row.state, row.note])).toEqual([
      ["counted", null],
      ["failed", "could not be read, not in the total"],
      ["pending", "not read yet, not in the total"],
      ["gone", "no longer in bb, not in the total"],
      ["local", "no GitHub repo, threads only; threads not counted"],
    ]);
    const lines = describeProjects(rows);
    expect(lines[0]).toBe("Looks after 5 projects:");
    expect(lines[1]).toBe(
      "  Alpha (example-org/alpha): 10 open issues, 2 open PRs, 1 draft, 1 failing",
    );
    expect(lines[2]).toBe("  Beta (example-org/beta): could not be read, not in the total");
  });

  test("a failed read keeps the last numbers for a day, marked with their age", () => {
    const at = (hours: number) =>
      new Map([
        [
          "example-org/alpha",
          { value: { ...alpha, computedAt: now - hours * HOUR }, failedAt: now },
        ],
      ]);
    const recent = roll(["proj_a"], at(3));
    expect(recent.projects[0]).toMatchObject({ state: "stale", note: "last read 3h ago" });
    expect(recent.metrics!.issuesOpen).toBe(10);
    const old = roll(["proj_a"], at(25));
    expect(old.projects[0]!.state).toBe("failed");
    expect(old.metrics).toBeNull();
  });
});

test("a rate limit stops the refresh's remaining GitHub calls", async () => {
  let calls = 0;
  const gh = stopOnRateLimit({
    run: async () => {
      calls++;
      const stderr = calls === 1 ? "gh: Not Found (HTTP 404)" : "gh: API rate limit exceeded";
      return { stdout: "", stderr, exitCode: 1, aborted: false };
    },
  });
  for (let index = 0; index < 5; index++) await gh.run([]);
  expect(calls).toBe(2);
});
