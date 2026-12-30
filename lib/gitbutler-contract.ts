import { defineRpcContract } from "@get-bb/plugin-sdk";
import { z } from "zod";
import { cardMediaHostContractEntries } from "./card-media.ts";
import { coversHostContractEntries } from "./covers-contract.ts";
import { sinceReadHostContractEntries } from "./since-read-contract.ts";
import { topicsHostContractEntries } from "./topics-contract.ts";

export const gitButlerHostContract = defineRpcContract({
  ...cardMediaHostContractEntries,
  ...coversHostContractEntries,
  ...topicsHostContractEntries,
  ...sinceReadHostContractEntries,
  branchSummary: {
    experimental_retryable: true,
    input: z.object({ cwd: z.string().trim().min(1) }),
    output: z.object({
      label: z.string().nullable(),
      branchNames: z.array(z.string().trim().min(1)).max(16).default([]),
    }),
  },
  githubRepoContext: {
    input: z.object({ cwd: z.string().trim().min(1) }).strict(),
    output: z
      .object({
        owner: z.string().nullable(),
        repo: z.string().nullable(),
      })
      .strict(),
  },
});
