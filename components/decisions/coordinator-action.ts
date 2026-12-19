// "Make coordinator" / "Not a coordinator" in bb's thread menus (the row
// menu, the touch sheet and the thread header's "…"), for root threads. It
// sets the same per-thread override as `bb decisions coordinator --set`.
import { useMemo } from "react";
import type { PluginThreadActionRegistration } from "@get-bb/plugin-sdk/app";
import { useCoordinatorIds, useSetCoordinator } from "../../hooks/use-coordinators";

interface CoordinatorActionData {
  ids: ReadonlySet<string>;
  set: (threadId: string, makeCoordinator: boolean) => void;
}

function useCoordinatorActionData(): CoordinatorActionData {
  const ids = useCoordinatorIds();
  const set = useSetCoordinator();
  return useMemo(() => ({ ids, set }), [ids, set]);
}

export const coordinatorThreadAction: PluginThreadActionRegistration<CoordinatorActionData> = {
  id: "toggle-coordinator",
  title: "Make coordinator",
  icon: "Workflow",
  group: "decisions",
  order: 10,
  useData: useCoordinatorActionData,
  item: ({ thread, data }) => {
    if (thread.parentThreadId !== null) return null;
    const isCoordinator = data.ids.has(thread.id);
    return {
      label: isCoordinator ? "Not a coordinator" : "Make coordinator",
      icon: "Workflow",
      run: () => data.set(thread.id, !isCoordinator),
    };
  },
};
