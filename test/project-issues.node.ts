import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createIssueReader, parseIssues } from "../lib/project-issues.ts";

const issue = (repo: string, number: number) => ({
  __typename: "Issue",
  number,
  title: `Issue ${number}`,
  url: `https://github.com/${repo}/issues/${number}`,
  state: "OPEN",
  stateReason: null,
  updatedAt: new Date(number * 1000).toISOString(),
  repository: { nameWithOwner: repo },
});
const repository = (name: string, hasIssuesEnabled: boolean, numbers: number[]) => ({
  nameWithOwner: name,
  hasIssuesEnabled,
  issues: { nodes: numbers.map((number) => issue(name, number)) },
});
const answer = (own: object, parent: object | null = null) => ({
  data: { repository: { ...own, parent } },
});

describe("a project's open issues", () => {
  it("has the parent's for a fork without its own", () => {
    const parent = repository("up/garden", true, [9, 4]);
    const fork = parseIssues(answer(repository("me/garden", false, []), parent));
    assert.equal(fork?.repo, "up/garden");
    assert.equal(fork?.isUpstream, true);
    assert.deepEqual(
      fork?.items.map(({ number }) => number),
      [9, 4],
    );
    const own = parseIssues(answer(repository("me/garden", true, [1]), parent));
    assert.equal(own?.isUpstream, false);
    assert.deepEqual(
      own?.items.map(({ number }) => number),
      [1],
    );
  });

  it("asks once a minute, and again after a failure", async () => {
    let [asks, time, stdout] = [0, 0, ""];
    const read = createIssueReader({
      now: () => time,
      gh: async () => ({
        run: async () => {
          asks += 1;
          return { stdout, stderr: "", exitCode: 0, aborted: false };
        },
      }),
    });
    assert.notEqual((await read("me/garden")).failure, null);
    stdout = JSON.stringify(answer(repository("me/garden", true, [1])));
    assert.equal((await read("me/garden")).failure, null);
    await read("Me/Garden");
    assert.equal(asks, 2);
    time = 60_000;
    await read("me/garden");
    assert.equal(asks, 3);
  });
});
