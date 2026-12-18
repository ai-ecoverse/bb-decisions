import { useMemo } from "react";
import { experimental_useRpcQuery as useRpcQuery } from "@get-bb/plugin-sdk/app";
import { gtdSidebarRpcContract } from "../lib/rpc-contract";
import type { CoordinatorRow } from "../lib/decisions-contract";

const NO_INPUT = {};
const NO_IDS: ReadonlySet<string> = new Set();

/** Every coordinator row, keyed by thread id. One cached read for the whole list. */
export function useCoordinatorRows(): ReadonlyMap<string, CoordinatorRow> {
  const { data } = useRpcQuery({
    contract: gtdSidebarRpcContract,
    method: "listCoordinators",
    input: NO_INPUT,
  });
  return useMemo(
    () => new Map((data?.coordinators ?? []).map((row) => [row.threadId, row])),
    [data],
  );
}

/** Coordinator thread ids, with a Set identity that only changes with membership. */
export function useCoordinatorIds(): ReadonlySet<string> {
  const rows = useCoordinatorRows();
  const joined = [...rows.keys()].sort().join(",");
  return useMemo(() => (joined === "" ? NO_IDS : new Set(joined.split(","))), [joined]);
}

export function useCoordinatorRow(threadId: string): CoordinatorRow | undefined {
  return useCoordinatorRows().get(threadId);
}
