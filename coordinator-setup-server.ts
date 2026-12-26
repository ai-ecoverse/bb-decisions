// Starting a coordinator: its brief, its place in the lists, and the hourly
// check that reminds it of its rounds while there is news in its projects.
//
// The check is an automation of its own for each coordinator, so it can be seen
// and paused in bb. Its script asks this plugin, which knows the projects, the
// workers and the snoozes.
import { cliCommand, PluginCliError, type BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";
import {
  checkMinute,
  decideReminder,
  REMINDER_SNOOZE_MINUTES,
  storedCheckSchema,
  type StoredCheck,
} from "./lib/coordinator-check.ts";
import type { ProjectGroup, ProjectsById } from "./lib/coordinator-projects.ts";
import { githubRepoFromRemote } from "./lib/decisions.ts";
import type { GhRunner } from "./lib/gh-cli.ts";
import { hasRepoNews } from "./lib/repo-news.ts";
import { listOpenThreads } from "./lib/coordinator-threads.ts";
import { threadFamilies } from "./lib/thread-families.ts";
import type { InstructionFiles, Vars } from "./vendor/instructions/src/instructions.ts";

const AUTOMATIONS_PLUGIN = "automations";
const CHECKS_PREFIX = "coordinator-check:v1:";
const SCRIPT_TIMEOUT_MS = 120_000;
/** A title that says what the thread is, and not only what it was asked to do. */
const ROLE_NAME = /\b(?:coordinator|orchestrator|project manager)\b/i;
const PLACEHOLDER = /{{\s*([a-zA-Z]+)\s*}}/g;

type Thread = Awaited<ReturnType<BbPluginApi["sdk"]["threads"]["list"]>>[number];

export interface CoordinatorSetupDeps {
  signal: AbortSignal;
  text: Pick<InstructionFiles, "read">;
  /** The user's own brief and reminder; empty for the ones that come along. */
  settings(): Promise<{ brief: string; reminder: string }>;
  gh(): Promise<GhRunner | null>;
  projects(needed: readonly string[]): Promise<ProjectsById>;
  /** Every bb project the open coordinators cover, by thread id. */
  coverage(): Promise<ReadonlyMap<string, readonly string[]>>;
  /** What one thread looks after, or its own project. */
  groups(threadId: string, projectId: string): Promise<ProjectGroup[]>;
  setCoordinator(threadId: string, value: "on" | "off"): Promise<unknown>;
  isTakenOff(threadId: string): Promise<boolean>;
  titleOf(thread: Thread): string;
  sendToThread(threadId: string, text: string): Promise<void>;
}

const automationSchema = z.object({ id: z.string() });
const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** The user's own text; a placeholder nobody knows stays as it is. */
const fillOwn = (text: string, vars: Vars) =>
  text.replace(PLACEHOLDER, (whole, key: string) =>
    Object.hasOwn(vars, key) ? String(vars[key]) : whole,
  );

export function registerCoordinatorSetup(bb: BbPluginApi, deps: CoordinatorSetupDeps) {
  const automations = <T>(method: string, input: Record<string, unknown>, output: z.ZodType<T>) =>
    bb.sdk.plugins.callRpc({
      pluginId: AUTOMATIONS_PLUGIN,
      method,
      input: input as never,
      outputSchema: output,
      signal: deps.signal,
    });

  const text = (own: string, name: string, vars: Vars) =>
    own.trim() === "" ? deps.text.read(name, vars) : fillOwn(own.trim(), vars);

  const projectCalled = async (projectId: string) => {
    const project = (await deps.projects([projectId])).get(projectId);
    if (project === undefined) throw new Error(`No project ${projectId}.`);
    return project;
  };

  const readCheck = async (threadId: string): Promise<StoredCheck | undefined> =>
    storedCheckSchema.safeParse(await bb.storage.kv.get(CHECKS_PREFIX + threadId)).data;

  const removeCheck = async (threadId: string): Promise<boolean> => {
    const check = await readCheck(threadId);
    if (check === undefined) return false;
    const { projectId, automationId } = check;
    if (await isScheduled(check)) {
      await automations("automations_delete", { projectId, automationId }, z.unknown());
    }
    await bb.storage.kv.delete(CHECKS_PREFIX + threadId);
    return true;
  };

  const isScheduled = async ({ projectId, automationId }: StoredCheck): Promise<boolean> =>
    (await automations("automations_list", { projectId }, z.array(automationSchema))).some(
      ({ id }) => id === automationId,
    );

  const createCheck = async (thread: Thread, title: string): Promise<void> => {
    const known = await readCheck(thread.id);
    if (known !== undefined && (await isScheduled(known))) return;
    const { id } = await automations(
      "automations_create",
      {
        projectId: thread.projectId,
        name: `${title}: hourly check`,
        enabled: true,
        trigger: {
          triggerType: "schedule",
          cron: `${checkMinute(thread.id)} * * * *`,
          timezone: "UTC",
        },
        execution: {
          mode: "script",
          script: `exec bb decisions coordinator-check ${thread.id}\n`,
          interpreter: "sh",
          timeoutMs: SCRIPT_TIMEOUT_MS,
          workingDirectory: { type: "automation-storage" },
        },
        origin: "app",
        createdByThreadId: thread.id,
      },
      automationSchema,
    );
    await bb.storage.kv.set(CHECKS_PREFIX + thread.id, {
      projectId: thread.projectId,
      automationId: id,
      remindedAt: known?.remindedAt ?? Date.now(),
    } satisfies StoredCheck);
  };

  /** What a coordinator of this project would start with, and who looks after it now. */
  const coordinatorSetup = async ({ projectId }: { projectId: string }) => {
    const project = await projectCalled(projectId);
    const [{ brief }, coverage] = await Promise.all([deps.settings(), deps.coverage()]);
    return {
      title: `${project.name} Coordinator`,
      brief: text(brief, "coordinator-brief", {
        project: project.name,
        projectId,
        repository: githubRepoFromRemote(project.remote) ?? "none on GitHub",
      }),
      coordinators: [...coverage].flatMap(([id, ids]) => (ids.includes(projectId) ? [id] : [])),
    };
  };

  const openThread = async (threadId: string): Promise<Thread | undefined> =>
    (
      await bb.sdk.threads.list({
        threadIds: [threadId],
        archived: false,
        includeHidden: true,
        limit: 1,
      })
    )[0];

  /** Safe to repeat: what is there already stays as it is. */
  const startCoordinator = async (threadId: string) => {
    const thread = await openThread(threadId);
    if (thread === undefined) throw new Error(`No open thread ${threadId}.`);
    if (thread.parentThreadId !== null) {
      throw new Error("A thread that another one dispatched can't be a coordinator.");
    }
    await deps.setCoordinator(threadId, "on");
    const project = await projectCalled(thread.projectId);
    const isNamed = ROLE_NAME.test(thread.title ?? "");
    const title = isNamed ? deps.titleOf(thread) : `${project.name} Coordinator`;
    if (!isNamed) await bb.sdk.threads.update({ threadId, title });
    try {
      await createCheck(thread, title);
      return { title, hasCheck: true };
    } catch (error) {
      bb.log.warn(`decisions: the check of ${threadId} failed: ${messageOf(error)}`);
      return {
        title,
        hasCheck: false,
        reason: `The hourly check could not be set up: ${messageOf(error)}`,
      };
    }
  };

  const reposOf = (groups: readonly ProjectGroup[]) =>
    groups.flatMap(({ repos }) => repos.slice(0, 1));

  const hasNews = async (repos: readonly string[], since: number): Promise<boolean | null> => {
    if (repos.length === 0) return false;
    const gh = await deps.gh();
    if (gh === null) return null;
    let isKnown = true;
    for (const repo of repos) {
      const news = await hasRepoNews(gh, repo, since);
      if (news === true) return true;
      if (news === null) isKnown = false;
    }
    return isKnown ? false : null;
  };

  /** One run of the check. What it returns is the automation's log. */
  const runCheck = async (threadId: string, isDry: boolean): Promise<string> => {
    const thread = await openThread(threadId);
    if (thread === undefined || (await deps.isTakenOff(threadId))) {
      if (isDry) return "Would end: no open coordinator.";
      return (await removeCheck(threadId))
        ? "Ended: no open coordinator."
        : "No open coordinator, and no check to end.";
    }
    const check = await readCheck(threadId);
    const [groups, open] = await Promise.all([
      deps.groups(threadId, thread.projectId),
      listOpenThreads(bb, deps.signal),
    ]);
    const { familyOf } = threadFamilies(open);
    const root = open.find(({ id }) => id === threadId);
    const remindedAt = check?.remindedAt ?? thread.createdAt;
    const { remind, reason } = await decideReminder({
      coordinator: thread,
      workers: root === undefined ? [] : familyOf(root).slice(1),
      remindedAt,
      now: Date.now(),
      hasNews: () => hasNews(reposOf(groups), remindedAt),
    });
    if (!remind) return `Skipped: ${reason}.`;
    if (isDry) return `Would remind: ${reason}.`;
    const { reminder } = await deps.settings();
    const sentAt = Date.now();
    await deps.sendToThread(
      threadId,
      text(reminder, "coordinator-reminder", {
        projects: groups.map(({ label, repos }) => repos[0] ?? label).join(", "),
        snoozeMinutes: REMINDER_SNOOZE_MINUTES,
      }),
    );
    // Only after it went out: a failed one is due again at the next run.
    if (check !== undefined) {
      await bb.storage.kv.set(CHECKS_PREFIX + threadId, { ...check, remindedAt: sentAt });
    }
    return `Reminded: ${reason}.`;
  };

  const missingThread = () =>
    new PluginCliError("Pass a thread id or run this command from a thread.", {
      code: "missing_thread",
      exitCode: 2,
    });

  const commands = {
    "coordinator-brief": cliCommand({
      summary: "Print the brief for a new coordinator of a project, by default the current one.",
      positionals: [
        { name: "projectId", description: "bb project id; defaults to the current project." },
      ],
      options: {},
      async run({ positionals }, context) {
        const projectId = positionals.projectId ?? context.projectId;
        if (projectId === undefined) {
          throw new PluginCliError("Pass a bb project id.", {
            code: "missing_project",
            exitCode: 2,
          });
        }
        const { brief, coordinators } = await coordinatorSetup({ projectId });
        const stderr =
          coordinators.length === 0 ? "" : `Looked after already by ${coordinators.join(", ")}.\n`;
        return { exitCode: 0, stdout: `${brief}\n`, stderr };
      },
    }),
    "coordinator-check": cliCommand({
      summary:
        "Remind a coordinator of its rounds if there is news in its projects. Its hourly automation runs this.",
      positionals: [
        {
          name: "threadId",
          description: "The coordinator; defaults to the thread this command runs from.",
        },
      ],
      options: {
        "dry-run": { type: "boolean", description: "Only say what it would do." },
      },
      async run({ positionals, options }, context) {
        const threadId = positionals.threadId ?? context.threadId;
        if (threadId === undefined) throw missingThread();
        return {
          exitCode: 0,
          stdout: `${await runCheck(threadId, options["dry-run"] === true)}\n`,
        };
      },
    }),
  };

  return {
    handlers: {
      coordinatorSetup,
      async startCoordinator({ threadId }: { threadId: string }) {
        try {
          return { ok: true, ...(await startCoordinator(threadId)) };
        } catch (error) {
          return { ok: false, hasCheck: false, reason: messageOf(error) };
        }
      },
    },
    commands,
    startCoordinator,
    removeCheck,
  };
}
