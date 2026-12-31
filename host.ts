import { experimental_execHostFile as execFileAsync } from "@get-bb/plugin-sdk/process";
import { experimental_defineHostEntry } from "@get-bb/plugin-sdk/host";
import { parseGitButlerBranchSummary } from "./lib/gitbutler.ts";
import { parseGithubRemote } from "./lib/github-repo.ts";
import { filmStill, readMediaPart, recordingSeconds } from "./lib/card-media-host.ts";
import { copyFrom, projectPictures, readmePicture } from "./lib/cover-host.ts";
import { gitButlerHostContract } from "./lib/gitbutler-contract.ts";
import { projectLanguages } from "./lib/languages-host.ts";
import { workSince } from "./lib/since-read-host.ts";
import { breather } from "./lib/topic-groups.ts";
import { findTopics } from "./lib/topics.ts";

export default experimental_defineHostEntry({
  contract: gitButlerHostContract,
  handlers: {
    readMediaPart: (input) => readMediaPart(input),
    filmStill: ({ path }, context) => filmStill(path, context.signal),
    recordingSeconds: ({ path }, context) => recordingSeconds(path, context.signal),
    copyPicture: (input, context) =>
      copyFrom(input, { tempDir: context.experimental_paths.tempDir, signal: context.signal }),
    projectPictures: (input, context) =>
      projectPictures(input, {
        tempDir: context.experimental_paths.tempDir,
        signal: context.signal,
      }),
    projectLanguages: (input, context) => projectLanguages(input, context.signal),
    readmePicture: (input, context) =>
      readmePicture(input, {
        tempDir: context.experimental_paths.tempDir,
        signal: context.signal,
      }),
    findTopics: (input, context) => findTopics(input, breather(context.signal)),
    workSince: (input, context) => workSince(input, context.signal),
    async branchSummary({ cwd }, context) {
      try {
        const { stdout } = await execFileAsync("but", ["status", "--json"], {
          cwd,
          encoding: "utf8",
          maxBuffer: 4 * 1024 * 1024,
          signal: context.signal,
          timeout: 5_000,
        });
        const summary = parseGitButlerBranchSummary(stdout);
        return {
          label: summary?.label ?? null,
          branchNames: summary?.branchNames ?? [],
        };
      } catch {
        // A regular repository, a host without `but`, and a stopped GitButler
        // project all keep bb's own branch label. This probe is an enhancement.
        return { label: null, branchNames: [] };
      }
    },
    async githubRepoContext({ cwd }, context) {
      try {
        const { stdout } = await execFileAsync("git", ["remote", "get-url", "origin"], {
          cwd,
          encoding: "utf8",
          maxBuffer: 64 * 1024,
          signal: context.signal,
          timeout: 5_000,
        });
        const parsed = parseGithubRemote(stdout.trim());
        return { owner: parsed?.owner ?? null, repo: parsed?.repo ?? null };
      } catch {
        return { owner: null, repo: null };
      }
    },
  },
});
