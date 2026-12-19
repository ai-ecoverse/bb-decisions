import { useCallback, useMemo } from "react";
import {
  experimental_useRpcMutation as useRpcMutation,
  experimental_useRpcQuery as useRpcQuery,
} from "@get-bb/plugin-sdk/app";
import { toast } from "sonner";
import { coordinatorDifficulty } from "../lib/decisions";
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

const NO_RANK: ReadonlyMap<string, number> = new Map();

/**
 * Each coordinator's difficulty (lib/decisions `coordinatorDifficulty`),
 * rounded so a small metric change does not reshuffle the shelf, with an
 * identity that only changes when an order would.
 */
export function useCoordinatorRank(): ReadonlyMap<string, number> {
  const rows = useCoordinatorRows();
  const joined = useMemo(
    () =>
      [...rows.values()]
        .filter((row) => row.metrics !== null || row.threadStats?.resolved || row.openThreads > 0)
        .map((row) => `${row.threadId}:${Math.round(coordinatorDifficulty(row) * 10)}`)
        .sort()
        .join(","),
    [rows],
  );
  return useMemo(() => {
    if (joined === "") return NO_RANK;
    return new Map(
      joined.split(",").map((entry) => {
        const [id, rank] = entry.split(":");
        return [id!, Number(rank)] as const;
      }),
    );
  }, [joined]);
}

/** Make a thread a coordinator, or take it off the shelf, through its override. */
export function useSetCoordinator(): (threadId: string, makeCoordinator: boolean) => void {
  const mutation = useRpcMutation({ contract: gtdSidebarRpcContract, method: "setCoordinator" });
  const { mutate } = mutation;
  return useCallback(
    (threadId, makeCoordinator) => {
      void mutate({ threadId, value: makeCoordinator ? "on" : "off" })
        .then((result) => {
          if (!result.ok) toast.error(result.reason ?? "Could not change the coordinator setting");
        })
        .catch((error: unknown) =>
          toast.error(`Could not change the coordinator setting: ${String(error)}`),
        );
    },
    [mutate],
  );
}
