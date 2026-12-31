// The weekly review of the user's decisions: once a week a thread reads what the user said on
// decision cards, and suggests an update of the learned rules. Off until the user wants it.
//
// As with the coordinators' check, an automation runs a small script every hour, so it can be
// seen and paused in bb. The script asks this plugin, which decides without an agent.
import { cliCommand, type BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";
import {
  decideReview,
  newState,
  reviewStateSchema,
  withPlan,
  type ReviewDecision,
  type ReviewPlan,
  type ReviewState,
} from "./lib/weekly-review.ts";
import type { InstructionFiles } from "./vendor/instructions/src/instructions.ts";

const AUTOMATIONS_PLUGIN = "automations";
const STATE_KEY = "weekly-review:v1";
const NAME = "Weekly review of decisions";
const SCRIPT_TIMEOUT_MS = 120_000;
/** After a start, when the automations plugin runs too. */
const FIRST_MS = 30_000;
const PLACEHOLDER = /{{\s*([a-zA-Z]+)\s*}}/g;

export interface WeeklyReviewDeps {
  signal: AbortSignal;
  text: Pick<InstructionFiles, "read">;
  settings(): Promise<{ isOn: boolean; plan: ReviewPlan; prompt: string; limit: number }>;
  projects(): Promise<ReadonlyMap<string, { kind: string }>>;
  isComplete(): Promise<boolean>;
  countAnswered(since: number): number;
  isWaiting(): Promise<boolean>;
}

const automationSchema = z.object({ id: z.string() });
const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

export function registerWeeklyReview(bb: BbPluginApi, deps: WeeklyReviewDeps) {
  const automations = <T>(method: string, input: Record<string, unknown>, output: z.ZodType<T>) =>
    bb.sdk.plugins.callRpc({
      pluginId: AUTOMATIONS_PLUGIN,
      method,
      input: input as never,
      outputSchema: output,
      signal: deps.signal,
    });

  const readState = async (): Promise<ReviewState | undefined> =>
    reviewStateSchema.safeParse(await bb.storage.kv.get(STATE_KEY)).data;
  const writeState = (state: ReviewState) => bb.storage.kv.set(STATE_KEY, state);

  /** One at a time: two runs at once would both find the review due. */
  let last: Promise<unknown> = Promise.resolve();
  const inTurn = <T>(work: () => Promise<T>): Promise<T> => {
    const next = last.then(work, work);
    last = next.catch(() => undefined);
    return next;
  };

  const personalProject = async (): Promise<string> => {
    for (const [id, { kind }] of await deps.projects()) if (kind === "personal") return id;
    throw new Error("bb has no Personal project.");
  };

  const isScheduled = async ({ projectId, id }: NonNullable<ReviewState["automation"]>) =>
    (await automations("automations_list", { projectId }, z.array(automationSchema))).some(
      (automation) => automation.id === id,
    );

  const createAutomation = async () => {
    const projectId = await personalProject();
    const { id } = await automations(
      "automations_create",
      {
        projectId,
        name: NAME,
        enabled: true,
        trigger: {
          triggerType: "schedule",
          cron: "0 * * * *",
          // Full hours are elsewhere where a time zone is half an hour off.
          timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
        },
        execution: {
          mode: "script",
          script: "exec bb decisions review-check\n",
          interpreter: "sh",
          timeoutMs: SCRIPT_TIMEOUT_MS,
          workingDirectory: { type: "automation-storage" },
        },
        origin: "app",
      },
      automationSchema,
    );
    return { projectId, id };
  };

  const removeAutomation = async (state: ReviewState | undefined): Promise<boolean> => {
    if (state?.automation == null) return false;
    const { projectId, id } = state.automation;
    if (await isScheduled(state.automation)) {
      await automations("automations_delete", { projectId, automationId: id }, z.unknown());
    }
    // The rest stays: turned on again, it must not review the same week twice.
    await writeState({ ...state, automation: null });
    return true;
  };

  /** Has the automation there while the setting is on, and only then. */
  const settle = async (): Promise<void> => {
    const { isOn, plan } = await deps.settings();
    const known = await readState();
    if (!isOn) {
      await removeAutomation(known);
      return;
    }
    const now = Date.now();
    let state = known === undefined ? newState(plan, now) : withPlan(known, plan, now);
    if (known !== undefined && known.automation === null) {
      // It was off for a while, and the dates of that time don't count.
      state = { ...state, decided: Math.max(state.decided, newState(plan, now).decided) };
    }
    if (state.automation === null || !(await isScheduled(state.automation))) {
      state = { ...state, automation: await createAutomation() };
    }
    if (state !== known) await writeState(state);
  };
  const settleSoon = () =>
    inTurn(settle).catch((error: unknown) => {
      if (!deps.signal.aborted) bb.log.warn(`weekly review: not set up: ${messageOf(error)}`);
    });

  const fill = (own: string, vars: Record<string, string | number>) =>
    own.trim() === ""
      ? deps.text.read("weekly-review", vars)
      : own
          .trim()
          .replace(PLACEHOLDER, (whole, key: string) =>
            Object.hasOwn(vars, key) ? String(vars[key]) : whole,
          );

  const iso = (time: number) => new Date(time).toISOString();

  type Start = Extract<ReviewDecision, { do: "start" }>;

  /** Starts the thread. If that fails, the state is as before, and the next run tries again. */
  const start = async (state: ReviewState, { planned, since, answers }: Start, now: number) => {
    const { prompt, limit } = await deps.settings();
    const input = fill(prompt, { since: iso(since), until: iso(now), answers, limit });
    const projectId = await personalProject();
    const started = (threadId: string | null) =>
      writeState({ ...state, decided: planned, review: { planned, at: now, threadId } });
    // Before the thread is there: if bb stops in between, a week is left out, not done twice.
    await started(null);
    const { id } = await bb.sdk.threads
      .spawn({
        projectId,
        title: NAME,
        prompt: input,
        environment: { type: "project-default" },
        origin: "plugin",
      })
      .catch(async (error: unknown) => {
        await writeState(state);
        throw error;
      });
    await started(id);
    return id;
  };

  const endCheck = async (isDry: boolean): Promise<string> => {
    if (isDry) return "Would do nothing: the weekly review is turned off.";
    return (await removeAutomation(await readState()))
      ? "Ended: the weekly review is turned off."
      : "Skipped: the weekly review is turned off.";
  };

  /** One run of the check. What it returns is the automation's log. */
  const runCheck = async (isDry: boolean): Promise<string> => {
    const { isOn, plan } = await deps.settings();
    if (!isOn) return endCheck(isDry);
    const now = Date.now();
    const known = await readState();
    const state = known === undefined ? newState(plan, now) : withPlan(known, plan, now);
    const decision = await decideReview({ ...deps, state, plan, now });
    const { reason } = decision;
    if (isDry)
      return `${decision.do === "start" ? "Would start a review" : "Would skip"}: ${reason}.`;
    if (decision.do === "start") return `Started ${await start(state, decision, now)}: ${reason}.`;
    const isOver = decision.do === "leaveOut";
    await writeState(isOver ? { ...state, decided: decision.planned } : state);
    return `${isOver ? "Skipped this week" : "Skipped"}: ${reason}.`;
  };

  const first = setTimeout(() => void settleSoon(), FIRST_MS);
  first.unref?.();
  deps.signal.addEventListener("abort", () => clearTimeout(first), { once: true });

  const commands = {
    "review-check": cliCommand({
      summary:
        "Start the weekly review of your decisions if it's due and there is enough to learn from. Its hourly automation runs this.",
      options: { "dry-run": { type: "boolean", description: "Only say what it would do." } },
      async run({ options }) {
        const said = await inTurn(() => runCheck(options["dry-run"] === true));
        return { exitCode: 0, stdout: `${said}\n` };
      },
    }),
  };

  return { commands, settle: settleSoon };
}
