// Which projects a coordinator looks after, and their roll-up into one row.
//
// The list lives in the coordinator's thread metadata beside its on/off
// override: bb project ids, and owner/name for repositories named directly. A
// thread without a list covers the project it lives in.
import { z } from "zod";
import { githubRepoFromRemote, type CoordinatorMetrics } from "./decisions.ts";
import {
  combineMetrics,
  type ProjectWorkers,
  type Reading,
  type RepoMeasurement,
} from "./repo-metrics.ts";

/** Thread metadata: the projects this coordinator looks after, instead of its own. */
export const COORDINATOR_PROJECTS_KEY = "coordinatorProjects";
const MAX_PROJECTS = 50;
/** A repository that has not answered for this long no longer counts. */
const STALE_LIMIT_MS = 86_400_000;

export const storedProjectsSchema = z.array(z.string().min(1)).min(1).max(MAX_PROJECTS);

export type ProjectsById = ReadonlyMap<string, { name: string; remote: string | null }>;

const REPO_SLUG = /^[a-z\d](?:[a-z\d-]*[a-z\d])?\/[\w.-]+$/i;

function resolveEntry(entry: string, projects: ProjectsById): { id: string } | { error: string } {
  if (projects.has(entry)) return { id: entry };
  const named = [...projects].filter(([, { name }]) => name.toLowerCase() === entry.toLowerCase());
  const exact = named.filter(([, { name }]) => name === entry);
  const matches = exact.length > 0 ? exact : named;
  if (matches.length === 1) return { id: matches[0]![0] };
  if (matches.length > 1) {
    const ids = matches.map(([id]) => id).join(", ");
    return { error: `More than one project is called "${entry}". Use its id: ${ids}.` };
  }
  if (REPO_SLUG.test(entry)) return { id: entry };
  return {
    error: `Unknown project "${entry}". Use a bb project id, a project name, or a GitHub owner/repo.`,
  };
}

/** Read a comma-separated list; any entry that names nothing rejects the whole list. */
export function parseProjectList(
  text: string,
  projects: ProjectsById,
): { ok: true; entries: string[] } | { ok: false; error: string } {
  const parts = text
    .split(",")
    .map((part) => part.trim())
    .filter((part) => part !== "");
  if (parts.length === 0) {
    return { ok: false, error: "Name at least one project, or pass auto to clear the list." };
  }
  if (parts.length > MAX_PROJECTS) {
    return { ok: false, error: `A coordinator can look after ${MAX_PROJECTS} projects at most.` };
  }
  const resolved = parts.map((part) => resolveEntry(part, projects));
  const errors = resolved.flatMap((entry) => ("error" in entry ? [entry.error] : []));
  if (errors.length > 0) return { ok: false, error: errors.join("\n") };
  const entries = resolved.flatMap((entry) => ("id" in entry ? [entry.id] : []));
  return { ok: true, entries: [...new Set(entries)] };
}

type Readings<T> = ReadonlyMap<string, Reading<T>>;

/** Listed projects that share a repository are one group, so it counts once. */
export interface ProjectGroup {
  label: string;
  /** Every spelling this group was listed under; more than one after a rename. */
  repos: string[];
  projectIds: string[];
  /** The list names a bb project that no longer exists. */
  gone: boolean;
}

export const repoKey = (repo: string) => repo.toLowerCase();

export function groupProjects(
  entries: readonly string[],
  projects: ProjectsById,
  measured: Readings<RepoMeasurement>,
): ProjectGroup[] {
  const canonical = (repo: string) => repoKey(measured.get(repoKey(repo))?.value?.repo ?? repo);
  const remotes = [...projects].flatMap(([id, project]) => {
    const repo = githubRepoFromRemote(project.remote);
    return repo === null ? [] : [{ id, key: canonical(repo) }];
  });
  const groups = new Map<string, ProjectGroup & { names: string[] }>();
  for (const entry of entries) {
    const project = projects.get(entry);
    const repo = entry.includes("/") ? entry : githubRepoFromRemote(project?.remote);
    const key = repo === null ? `project:${entry}` : canonical(repo);
    const group = groups.get(key) ?? {
      label: entry,
      names: [],
      repos: [],
      projectIds: [],
      gone: repo === null && project === undefined,
    };
    if (project !== undefined) group.names.push(project.name);
    if (repo !== null && !group.repos.some((known) => repoKey(known) === repoKey(repo))) {
      group.repos.push(repo);
    }
    // A repository named directly brings the worker threads of its bb projects.
    const ids =
      project === undefined ? remotes.filter((r) => r.key === key).map((r) => r.id) : [entry];
    group.projectIds = [...new Set([...group.projectIds, ...ids])];
    groups.set(key, group);
  }
  return [...groups.values()].map(({ names, label, repos, projectIds, gone }) => ({
    label: names.join(" + ") || label,
    repos,
    projectIds,
    gone,
  }));
}

/**
 * Every bb project each list covers: those on it, and those that share a
 * repository with one of them, such as a second checkout.
 */
export function coveredProjects(
  lists: ReadonlyMap<string, readonly string[]>,
  projects: ProjectsById,
  measured: Readings<RepoMeasurement>,
): Map<string, string[]> {
  const canonical = (repo: string) => repoKey(measured.get(repoKey(repo))?.value?.repo ?? repo);
  const byRepo = new Map<string, string[]>();
  const repos = new Map<string, string>();
  for (const [id, { remote }] of projects) {
    const repo = githubRepoFromRemote(remote);
    if (repo === null) continue;
    const key = canonical(repo);
    repos.set(id, key);
    byRepo.set(key, [...(byRepo.get(key) ?? []), id]);
  }
  return new Map(
    [...lists].map(([owner, entries]) => {
      const ids = entries.flatMap((entry) => {
        const key = entry.includes("/") ? canonical(entry) : repos.get(entry);
        return [
          ...(projects.has(entry) ? [entry] : []),
          ...(key === undefined ? [] : (byRepo.get(key) ?? [])),
        ];
      });
      return [owner, [...new Set(ids)]];
    }),
  );
}

export const rolledUpProjectSchema = z.object({
  label: z.string(),
  repo: z.string().nullable(),
  /**
   * `counted` and `stale` (the latest read failed; these are the last numbers)
   * are in the total. `failed`, `pending` and `gone` are missing from it.
   * `local` has no GitHub repository, so only its worker threads count.
   */
  state: z.enum(["counted", "stale", "failed", "pending", "gone", "local"]),
  /** Its worker threads could not be read, so the sparkline and estimate lack them. */
  workersMissing: z.boolean(),
  readAt: z.number().nullable(),
  counts: z
    .object({
      issuesOpen: z.number(),
      issuesClosed: z.number(),
      prOpen: z.number(),
      prDraft: z.number(),
      prFailing: z.number(),
      prDraftFailing: z.number().nullable(),
      prPassing: z.number().nullable(),
      prMergedLastDay: z.number().nullable(),
    })
    .nullable(),
  /** What to say instead of the numbers, or beside them. */
  note: z.string().nullable(),
});
export type RolledUpProject = z.output<typeof rolledUpProjectSchema>;

/** Whether the total lacks this project. */
export const isMissing = ({ state }: Pick<RolledUpProject, "state">) =>
  state === "failed" || state === "pending" || state === "gone";

function repoState(
  group: ProjectGroup,
  reading: Reading<RepoMeasurement> | undefined,
  now: number,
): RolledUpProject["state"] {
  if (group.gone) return "gone";
  if (group.repos.length === 0) return "local";
  if (reading?.value === undefined) return reading?.failedAt === undefined ? "pending" : "failed";
  if (reading.failedAt === undefined) return "counted";
  return now - reading.value.computedAt > STALE_LIMIT_MS ? "failed" : "stale";
}

/** The best reading of a group: a success under any of its spellings beats a failure. */
function groupReading(group: ProjectGroup, repos: Readings<RepoMeasurement>) {
  const readings = group.repos.flatMap((repo) => repos.get(repoKey(repo)) ?? []);
  return (
    readings.find((reading) => reading.value && reading.failedAt === undefined) ??
    readings.find((reading) => reading.value) ??
    readings[0]
  );
}

/** One row for all the groups: the pooled metrics, and what each group adds to them. */
export function rollUp(
  groups: readonly ProjectGroup[],
  repos: Readings<RepoMeasurement>,
  workers: Readings<ProjectWorkers>,
  now: number,
): { metrics: CoordinatorMetrics | null; projects: RolledUpProject[] } {
  const measurements: RepoMeasurement[] = [];
  const pooled: ProjectWorkers[] = [];
  const projects = groups.map((group): RolledUpProject => {
    const reading = groupReading(group, repos);
    const state = repoState(group, reading, now);
    const value = state === "counted" || state === "stale" ? reading!.value! : null;
    if (value !== null) measurements.push(value);
    let workersMissing = false;
    // A project missing from the total is missing whole, threads included.
    if (value !== null || state === "local") {
      for (const id of group.projectIds) {
        const threads = workers.get(id)?.value;
        if (threads === undefined) workersMissing = true;
        else pooled.push(threads);
      }
    }
    const readAt = value?.computedAt ?? null;
    return {
      note: projectNote(state, readAt, workersMissing, now),
      label: group.label,
      repo: value?.repo ?? group.repos[0] ?? null,
      state,
      workersMissing,
      readAt,
      counts: value && {
        issuesOpen: value.issuesOpen,
        issuesClosed: value.issuesClosed,
        prOpen: value.prOpen,
        prDraft: value.prDraft,
        prFailing: value.prFailing,
        prDraftFailing: value.prDraftFailing,
        prPassing: value.prPassing,
        prMergedLastDay: value.prMergedLastDay,
      },
    };
  });
  const known = measurements.length > 0 || pooled.length > 0;
  const label = measurements.map((measurement) => measurement.repo).join(", ");
  return { metrics: known ? combineMetrics(label, measurements, pooled) : null, projects };
}

function projectNote(
  state: RolledUpProject["state"],
  readAt: number | null,
  workersMissing: boolean,
  now: number,
): string | null {
  const about = {
    counted: null,
    stale: `last read ${Math.max(1, Math.round((now - (readAt ?? now)) / 3_600_000))}h ago`,
    failed: "could not be read, not in the total",
    pending: "not read yet, not in the total",
    gone: "no longer in bb, not in the total",
    local: "no GitHub repo, threads only",
  }[state];
  const threads = workersMissing ? "threads not counted" : null;
  return [about, threads].filter((note) => note !== null).join("; ") || null;
}

/** The CLI's account of a coordinator's list. */
export function describeProjects(projects: readonly RolledUpProject[]): string[] {
  const plural = (count: number, noun: string) => `${count} ${noun}${count === 1 ? "" : "s"}`;
  return [
    `Looks after ${plural(projects.length, "project")}:`,
    ...projects.map((project) => {
      const { label, repo, counts } = project;
      const name = repo === null || repoKey(repo) === repoKey(label) ? label : `${label} (${repo})`;
      const numbers =
        counts &&
        `${plural(counts.issuesOpen, "open issue")}, ${plural(counts.prOpen, "open PR")}, ${counts.prDraft} draft, ${counts.prFailing} failing`;
      return `  ${name}: ${[numbers, project.note].filter(Boolean).join("; ")}`;
    }),
  ];
}
