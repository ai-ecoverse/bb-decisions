import type { BbPluginApi } from "@get-bb/plugin-sdk";

type Thread = Awaited<ReturnType<BbPluginApi["sdk"]["threads"]["list"]>>[number];

/**
 * Any live work on a thread. The parameter is optional because a host that
 * predates the field, and the SDK's own thread double, leave it off; a thread
 * with no counts to read is taken as quiet, the same as all-zero counts.
 */
export function hasLiveWork(activity: Thread["activity"] | undefined): boolean {
  return (
    (activity?.activeWorkflowCount ?? 0) > 0 ||
    (activity?.activeBackgroundAgentCount ?? 0) > 0 ||
    (activity?.activeBackgroundCommandCount ?? 0) > 0 ||
    (activity?.activePlanModeCount ?? 0) > 0
  );
}

export const isRunning = (thread: Thread): boolean =>
  (thread.status !== "idle" && thread.status !== "error") ||
  hasLiveWork(thread.activity as Thread["activity"] | undefined);

/** Whose each thread is: the coordinator it works for, or the only one of its project. */
export function coordinatorFinder(
  open: readonly Thread[],
  coordinators: readonly Thread[],
  projects: ReadonlyMap<string, { kind: string }>,
) {
  const { parentOf } = threadFamilies(open);
  const ids = new Set(coordinators.map((thread) => thread.id));
  const ofProject = (projectId: string): Thread | undefined => {
    if (projects.get(projectId)?.kind === "personal") return undefined;
    const own = coordinators.filter((candidate) => candidate.projectId === projectId);
    return own.length === 1 ? own[0] : undefined;
  };
  const ofThread = (thread: Thread): Thread | undefined => {
    const seen = new Set<string>();
    let current: Thread | undefined = thread;
    while (current !== undefined && !seen.has(current.id)) {
      if (ids.has(current.id)) return current;
      seen.add(current.id);
      current = parentOf(current);
    }
    return ofProject(thread.projectId);
  };
  return { ofThread, ofProject };
}

/** Who dispatched whom among the open threads. A fork is a family of its own. */
export function threadFamilies(open: readonly Thread[]) {
  const byId = new Map(open.map((thread) => [thread.id, thread]));
  const children = new Map<string, Thread[]>();
  const parentOf = (thread: Thread) =>
    thread.originKind === "fork" || thread.parentThreadId === null
      ? undefined
      : byId.get(thread.parentThreadId);
  for (const thread of open) {
    const parent = parentOf(thread);
    if (parent !== undefined) children.set(parent.id, [...(children.get(parent.id) ?? []), thread]);
  }
  /** The thread itself and all below it. */
  const familyOf = (root: Thread): Thread[] => {
    const family = [root];
    for (const member of family) {
      for (const child of children.get(member.id) ?? []) {
        if (!family.includes(child)) family.push(child);
      }
    }
    return family;
  };
  return {
    parentOf,
    familyOf,
    isFamilyRunning: (root: Thread): boolean => familyOf(root).some(isRunning),
  };
}
