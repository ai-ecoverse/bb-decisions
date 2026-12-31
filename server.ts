// Decisions stores snoozes, watches pull requests and manages thread shelves.
//
// This state lives in the plugin's own SQLite database, never on bb's thread.
// Putting it on the thread would mean a schema change, a wire change, and a
// HOST_DAEMON_PROTOCOL_VERSION bump for something only this sidebar
// understands. Uninstalling the plugin removes this database with it.
import { cliCommand, defineCli, PluginCliError, type BbPluginApi } from "@get-bb/plugin-sdk";
import { createHash, randomBytes } from "node:crypto";
// Relative, not the `@/` alias the frontend uses: bb loads this file directly
// as a path source, so nothing rewrites tsconfig paths for it.
import { formatWakeTime, parseArchivedThreadIds } from "./lib/lifecycle.ts";
import { gitButlerHostContract } from "./lib/gitbutler-contract.ts";
import type { ThreadLifecycleRow } from "./lib/lifecycle.ts";
import { threadFamilyIds } from "./lib/thread-family.ts";
import { stayOpenReason } from "./lib/long-lived.ts";
import { registerThreadNaming } from "./thread-naming-server.ts";
import {
  classifyProjectRhythm,
  recentThreadTurnStamps,
  TURN_EVENT_PAGE_SIZE,
} from "./lib/work-rhythm.ts";
import { isReloadCancellation } from "./lib/shutdown.ts";
import {
  afterRefusal,
  afterSuccess,
  FRESH_REST_BUDGET,
  isPaused,
  parseRestBudget,
  type RestBudgetState,
} from "./lib/rest-budget.ts";
import { planQuickSnooze } from "./lib/snooze-plan.ts";
import {
  agentWakesSchema,
  agentWakeVerdict,
  MAX_AGENT_WAKE_FAILURES,
  SELF_SNOOZE_TOOL,
  selfSnoozeFamilyIds,
  selfSnoozeInputSchema,
  type AgentWake,
  selfSnoozeStartsAt,
  selfSnoozeWake,
  type SelfSnoozeInput,
} from "./lib/self-snooze.ts";
import {
  coverMigrations,
  languageMigrations,
  lastingColourMigrations,
  newestCoversMigrations,
} from "./lib/cover-store.ts";
import { topicMigrations } from "./lib/topic-store.ts";
import { decisionHistoryMigrations } from "./lib/decision-history.ts";
import { DEFAULT_LEARNED_LIMIT, MAX_INSTRUCTIONS } from "./lib/learned-rules.ts";
import {
  DEFAULT_REVIEW_DAY,
  DEFAULT_REVIEW_TIME,
  REVIEW_DAYS,
  REVIEW_TIMES,
} from "./lib/weekly-review.ts";
import { heldAnswersMigration } from "./lib/held-answers.ts";
import { DECISION_TAGS } from "./lib/decisions-contract.ts";
import { instructionFiles } from "./vendor/instructions/src/instructions.ts";
import { registerDecisions } from "./decisions-server.ts";
import {
  createGhRunner,
  githubGraphql,
  githubRestJson,
  isRateLimited,
  resolveGhPath,
} from "./lib/gh-cli.ts";
import { formatAgentWakeMessage, canonicalPullRequestUrl } from "./lib/pr-watch.ts";
import { pollSnoozedPullRequests, type StoredPrWatch } from "./lib/pr-watch-run.ts";
import {
  mergeQueueQuery,
  needsCheckRollupFetch,
  needsMergeStateLookup,
  parseCombinedStatus,
  parseMergeQueueNumbers,
  parseLatestRelease,
  parseOpenPullCheckRollups,
  parseRestPull,
  parseRestPulls,
  parseRestRateLimit,
  sidebarPrFromRest,
  withPullRelease,
  type CachedPullRow,
  type CheckRollup,
  type LatestRelease,
  type RestPull,
} from "./lib/pr-index.ts";
import { resolveThreadPullRequests } from "./lib/pr-index-run.ts";
import { createCoalescer } from "./lib/coalesce.ts";
import { upsertBrowserTab, type InAppBrowserTab } from "./lib/open-in-app-browser.ts";
import { PR_INDEX_CHANNEL, WEBHOOK_TUNNEL_CHANNEL } from "./lib/channels.ts";
import { ensureGithubRepoHook } from "./lib/github-hooks.ts";
import {
  parseRepoFromPayload,
  parseWebhookPull,
  releasePublished,
  resolveWebhookDeliveryUrl,
  SNOOZE_WAKE_EVENTS,
  verifyGithubSignature,
  webhookPrNumbers,
} from "./lib/github-webhook.ts";
import {
  maintainCloudflareWebhookTunnel,
  WEBHOOK_TUNNEL_STATUS_OFF,
  type WebhookTunnelStatus,
} from "./lib/github-webhook-tunnel.ts";
import { RETIRED_PROJECT_MIGRATIONS } from "./lib/retired-project-migrations.ts";
import { RETIRED_BOT_MIGRATIONS } from "./lib/retired-bot-migrations.ts";
import { GTD_TAGS, gtdSidebarRpcContract } from "./lib/rpc-contract.ts";
import { GITHUB_PR_STATUS_PLUGIN_ID, githubPrStatusContract } from "./lib/pull-requests.ts";
import {
  createAutomationThreadsStore,
  createExpandedThreadsStore,
} from "./lib/expanded-threads-store.ts";

const baseMigrations = [
  `CREATE TABLE IF NOT EXISTS thread_lifecycle (
     thread_id      TEXT PRIMARY KEY,
     settled_at     INTEGER,
     snoozed_until  INTEGER,
     snoozed_at     INTEGER
   )`,
  // bb's archive cascades to child threads and reports every id it took.
  // Without them, un-settling gives the parent back and leaves its children
  // archived for good.
  `ALTER TABLE thread_lifecycle ADD COLUMN archived_thread_ids TEXT`,
];

const forkMigrations = [
  `CREATE TABLE IF NOT EXISTS snoozed_pr_watch (
     thread_id       TEXT PRIMARY KEY,
     pr_url          TEXT NOT NULL,
     snapshot_json   TEXT,
     last_polled_at  INTEGER
   )`,
  `CREATE TABLE IF NOT EXISTS thread_pr_index (
     environment_id  TEXT PRIMARY KEY,
     owner           TEXT,
     repo            TEXT,
     number          INTEGER,
     title           TEXT,
     url             TEXT,
     state           TEXT,
     attention       TEXT,
     fetched_at      INTEGER NOT NULL
   )`,
  // Every snooze, kept. The lifecycle row holds one `snoozed_at` and
  // overwrites it, so before this table nothing could answer how often a
  // thread had been put off — which is exactly the question the backoff
  // ladder is an answer to. Rows outlive `clear()` on purpose: a thread that
  // wakes, gets snoozed again, and wakes again is one story, and deleting the
  // middle of it is what made the treadmill invisible in the first place.
  `CREATE TABLE IF NOT EXISTS snooze_history (
     id             INTEGER PRIMARY KEY AUTOINCREMENT,
     thread_id      TEXT NOT NULL,
     snoozed_at     INTEGER NOT NULL,
     snoozed_until  INTEGER NOT NULL,
     ladder_step    INTEGER NOT NULL,
     kind           TEXT NOT NULL
   )`,
  `CREATE INDEX IF NOT EXISTS snooze_history_thread
     ON snooze_history (thread_id, snoozed_at)`,
  // The ladder position, in its own table rather than a `thread_lifecycle`
  // column, because `clear()` deletes that row on every wake — including the
  // ordinary timer wake that the ladder exists to count. Resets are explicit
  // below instead, so what clears the ladder is a decision rather than a
  // side effect of where the state happened to live.
  `CREATE TABLE IF NOT EXISTS thread_snooze_backoff (
     thread_id    TEXT PRIMARY KEY,
     ladder_step  INTEGER NOT NULL,
     snoozed_at   INTEGER NOT NULL
   )`,
  // Which projects the weekend shift applies to, recomputed on a schedule.
  // Cached rather than derived per click: the verdict reads six weeks of
  // prompt history per project, and a hover button cannot wait for that.
  `CREATE TABLE IF NOT EXISTS project_rhythm (
     project_id      TEXT PRIMARY KEY,
     weekday_only    INTEGER NOT NULL,
     weekend_ratio   REAL,
     weekend_turns INTEGER NOT NULL,
     weekday_turns INTEGER NOT NULL,
     observed_days   INTEGER NOT NULL,
     computed_at     INTEGER NOT NULL
   )`,
];

// Upstream made bb's archive authoritative for Settled after this fork had
// already used migration index 2 for `snoozed_pr_watch`. Both histories are in
// use, so each must keep its own immutable prefix and append the other's work.
const retirePluginSettlesMigration = `DELETE FROM thread_lifecycle WHERE snoozed_until IS NULL`;
const forkMigrationOrder = [
  ...baseMigrations,
  ...forkMigrations,
  retirePluginSettlesMigration,
  ...RETIRED_PROJECT_MIGRATIONS,
  ...RETIRED_BOT_MIGRATIONS,
  heldAnswersMigration,
  ...coverMigrations,
  ...topicMigrations,
  ...newestCoversMigrations,
  ...lastingColourMigrations,
  ...languageMigrations,
  ...decisionHistoryMigrations,
];
const upstreamMigrationOrder = [
  ...baseMigrations,
  retirePluginSettlesMigration,
  ...forkMigrations,
  ...RETIRED_PROJECT_MIGRATIONS,
  ...RETIRED_BOT_MIGRATIONS,
  heldAnswersMigration,
  ...coverMigrations,
  ...topicMigrations,
  ...newestCoversMigrations,
  ...lastingColourMigrations,
  ...languageMigrations,
  ...decisionHistoryMigrations,
];
const currentUpstreamMigrationOrder = [
  ...baseMigrations,
  retirePluginSettlesMigration,
  ...RETIRED_PROJECT_MIGRATIONS,
  ...forkMigrations,
  ...RETIRED_BOT_MIGRATIONS,
  heldAnswersMigration,
  ...coverMigrations,
  ...topicMigrations,
  ...newestCoversMigrations,
  ...lastingColourMigrations,
  ...languageMigrations,
  ...decisionHistoryMigrations,
];
// Upstream then appended the retired Bots tables, so a pure upstream database
// from after that has them where the fork's own tables would go.
const upstreamWithBotsMigrationOrder = [
  ...baseMigrations,
  retirePluginSettlesMigration,
  ...RETIRED_PROJECT_MIGRATIONS,
  ...RETIRED_BOT_MIGRATIONS,
  ...forkMigrations,
  heldAnswersMigration,
  ...coverMigrations,
  ...topicMigrations,
  ...newestCoversMigrations,
  ...lastingColourMigrations,
  ...languageMigrations,
  ...decisionHistoryMigrations,
];

function migrationHash(statement: string): string {
  return createHash("sha256").update(statement).digest("hex");
}

export function migrationsForDatabase(db: {
  prepare(sql: string): { get(...params: unknown[]): unknown };
}): string[] {
  try {
    const migration = db.prepare(`SELECT statement_hash FROM _bb_migrations WHERE id = 2`).get() as
      | { statement_hash: string | null }
      | undefined;
    if (migration === undefined) return forkMigrationOrder;

    if (migration.statement_hash === migrationHash(retirePluginSettlesMigration)) {
      const next = db.prepare(`SELECT statement_hash FROM _bb_migrations WHERE id = 3`).get() as
        | { statement_hash: string | null }
        | undefined;
      if (next?.statement_hash === migrationHash(forkMigrations[0]!)) {
        return upstreamMigrationOrder;
      }
      if (next?.statement_hash === migrationHash(RETIRED_PROJECT_MIGRATIONS[0]!)) {
        const afterProjects = db
          .prepare(`SELECT statement_hash FROM _bb_migrations WHERE id = ?`)
          .get(3 + RETIRED_PROJECT_MIGRATIONS.length) as
          | { statement_hash: string | null }
          | undefined;
        if (afterProjects?.statement_hash === migrationHash(RETIRED_BOT_MIGRATIONS[0]!)) {
          return upstreamWithBotsMigrationOrder;
        }
        return currentUpstreamMigrationOrder;
      }
      // A pure upstream database that has only reached the archive migration
      // should continue on upstream's current order before gaining fork data.
      if (next === undefined) return currentUpstreamMigrationOrder;
      return upstreamMigrationOrder;
    }
    if (migration.statement_hash === migrationHash(forkMigrations[0]!)) {
      return forkMigrationOrder;
    }

    // Pre-hash bb databases recorded only migration ids. The table created by
    // the fork's index 2 is enough to distinguish the two historical orders.
    if (migration.statement_hash === null) {
      const forkTable = db
        .prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'snoozed_pr_watch'`)
        .get();
      if (forkTable !== undefined) return forkMigrationOrder;
      return currentUpstreamMigrationOrder;
    }

    // Preserve bb's fail-closed mismatch check for any unknown history.
    return forkMigrationOrder;
  } catch {
    // A fresh database has no migration table yet and starts on this fork's
    // established order.
    return forkMigrationOrder;
  }
}
const PR_WATCH_RATE_LIMIT_KEY = "pr-watch:rate-limit";
/** Threads agents snoozed, each owed a wake turn when its snooze runs out. */
const AGENT_WAKES_KEY = "agent-snooze-wakes";
/** The index's own pause, separate from the watch's GraphQL budget. */
const PR_INDEX_REST_BUDGET_KEY = "pr-index:rest-budget";

export interface StoredLifecycleRow {
  threadId: string;
  settledAt: number | null;
  snoozedUntil: number | null;
  snoozedAt: number | null;
  /** Every id the settle's archive took, this thread's own included. */
  archivedThreadIds: string[];
}

interface LifecycleDbRow {
  thread_id: string;
  settled_at: number | null;
  snoozed_until: number | null;
  snoozed_at: number | null;
  archived_thread_ids: string | null;
}

/** The host's 5 s limit on `but status`, plus the trip to and from the machine. */
const BRANCH_SUMMARY_TIMEOUT_MS = 8_000;

function asPersistedBrowserTab(
  candidate: {
    environmentId?: unknown;
    id: string;
    kind: string;
    title?: unknown;
    url?: string;
  },
  fallback: InAppBrowserTab,
): InAppBrowserTab {
  if (candidate.kind !== "browser" || typeof candidate.url !== "string") return fallback;
  const title = candidate.title;
  const environmentId = candidate.environmentId;
  return {
    environmentId:
      typeof environmentId === "string" || environmentId === null
        ? environmentId
        : fallback.environmentId,
    id: candidate.id,
    kind: "browser",
    title: typeof title === "string" && title.length > 0 ? title : fallback.title,
    url: candidate.url,
  };
}

export { PR_INDEX_CHANNEL, WEBHOOK_TUNNEL_CHANNEL } from "./lib/channels.ts";
export { gtdSidebarRpcContract } from "./lib/rpc-contract.ts";
/** Releases are hourly news at best; the reconcile runs every ten minutes. */
const LATEST_RELEASE_CACHE_MS = 30 * 60 * 1000;
const WEBHOOK_SECRET_KEY = "github-webhook-secret";
const WEBHOOK_LAST_URL_KEY = "github-webhook-last-url";

const oneOf = <T extends string>(options: readonly T[], value: string | undefined) =>
  options.find((option) => option === value);

/** No less than one or two rules take, and no more than there is room for at all. */
const learnedLimit = (value: unknown): number => {
  const limit = Math.floor(Number(value));
  return limit >= 200 ? Math.min(limit, MAX_INSTRUCTIONS) : DEFAULT_LEARNED_LIMIT;
};

export default async function plugin(bb: BbPluginApi) {
  const host = bb.hosts.experimental_client({ contract: gitButlerHostContract });
  const pluginSettings = bb.settings.define({
    railVisibility: {
      type: "string",
      label: "Rail visibility",
      description: "Per-item visibility overrides. Use Threads → Customize rail to edit.",
      default: "",
    },
    localMachineId: {
      type: "string",
      label: "Local machine",
      description: "Machine ID whose threads show no machine globe. Empty uses bb's primary host.",
      default: "",
    },
    groupThreadsByProject: {
      type: "boolean",
      label: "Group threads by project",
      default: true,
    },
    debugPullRequests: {
      type: "boolean",
      label: "Debug GitHub PR badges",
      description: "Where each PR number comes from.",
      default: false,
    },
    githubWebhooksViaCloudflare: {
      type: "boolean",
      label: "GitHub webhooks via Cloudflare",
      description: "Faster PR status. Opens a public address, for webhooks only.",
      default: false,
    },
    githubWebhookBaseUrl: {
      type: "string",
      label: "GitHub webhook public URL (optional)",
      description: "Only with a public HTTPS address of your own.",
    },
    automaticallyNameThreads: {
      type: "boolean",
      label: "Let agents name threads",
      description: "At the first request, and when the work changes.",
      default: false,
    },
    mobileHaptics: {
      type: "boolean",
      label: "Enable mobile haptics",
      description: "In a row's long-press sheet.",
      default: false,
    },
    gitButlerBranches: {
      type: "boolean",
      label: "Show GitButler branches",
      description:
        "Opt in to periodic host GitButler CLI reads for primary checkouts. Otherwise use BB's native branch labels.",
      default: false,
    },
    agentSelfSnooze: {
      type: "boolean",
      label: "Let threads snooze themselves",
      description: "While they wait for CI or a review. From the next session on.",
      default: false,
    },
    agentDecisionCards: {
      type: "boolean",
      label: "Let agents post decision cards",
      description: "Questions and next steps for you. From the next session on.",
      default: false,
    },
    decisionIdleMinutes: {
      type: "number",
      label: "Decisions: idle minutes before an unread turn shows",
      description: "For finished turns without a card.",
      default: 30,
    },
    coordinatorStatusModel: {
      type: "select",
      label: "Coordinator status lines",
      description: "claude-haiku sends the last message to Claude. off: its first sentence.",
      options: ["off", "claude-haiku"],
      default: "off",
    },
    topicNames: {
      type: "select",
      label: "Names of rising topics",
      description:
        "claude-haiku sends up to 12 titles a topic, and project names, to Claude. off: nothing leaves this machine.",
      options: ["off", "claude-haiku"],
      default: "off",
    },
    coordinatorBrief: {
      type: "string",
      experimental_multiline: true,
      label: "Brief for new coordinators",
      description: "Empty: the built-in one. Fills in {{project}}, {{projectId}}, {{repository}}.",
      default: "",
    },
    coordinatorReminder: {
      type: "string",
      experimental_multiline: true,
      label: "Hourly reminder for coordinators",
      description: "Empty: the built-in one. Fills in {{projects}}, {{snoozeMinutes}}.",
      default: "",
    },
    weeklyReview: {
      type: "boolean",
      label: "Weekly review of decisions",
      description:
        "A thread reads your answers on decision cards and suggests rules for all agents. Nothing changes without your yes.",
      default: false,
    },
    weeklyReviewDay: {
      type: "select",
      label: "Weekly review: day",
      options: [...REVIEW_DAYS],
      default: DEFAULT_REVIEW_DAY,
    },
    weeklyReviewTime: {
      type: "select",
      label: "Weekly review: time",
      description: "By the clock of bb's server.",
      options: REVIEW_TIMES,
      default: DEFAULT_REVIEW_TIME,
    },
    learnedRulesLimit: {
      type: "number",
      label: "Learned rules: most characters",
      description: `They share the ${MAX_INSTRUCTIONS} of your custom instructions with what you wrote there.`,
      default: DEFAULT_LEARNED_LIMIT,
    },
    weeklyReviewPrompt: {
      type: "string",
      experimental_multiline: true,
      label: "Prompt for the weekly review",
      description:
        "Empty: the built-in one. Fills in {{since}}, {{until}}, {{answers}}, {{limit}}.",
      default: "",
    },
  });
  // Agents snooze their own thread. The tool is offered only while the
  // setting is on; `configure` is synchronous, so the setting is mirrored.
  let selfSnoozeEnabled = false;
  void pluginSettings.get().then(
    (values) => (selfSnoozeEnabled = values.agentSelfSnooze),
    () => undefined,
  );
  pluginSettings.onChange((next) => (selfSnoozeEnabled = next.agentSelfSnooze));
  let decisionToolsEnabled = false;
  void pluginSettings.get().then(
    (values) => (decisionToolsEnabled = values.agentDecisionCards),
    () => undefined,
  );
  pluginSettings.onChange((next) => (decisionToolsEnabled = next.agentDecisionCards));
  const agentText = instructionFiles(import.meta.url);

  const db = bb.storage.database();
  bb.storage.migrate(db, migrationsForDatabase(db));
  const shutdownForDecisions = new AbortController();
  bb.onDispose(() => shutdownForDecisions.abort());
  let decisionsGhPath: string | null | undefined;
  const decisions = registerDecisions(bb, {
    host,
    // Both times, because the Snoozed roll-up needs `snoozedAt` to tell a live
    // snooze from one that later activity already woke. The columns stay
    // nullable because migrations are append-only, so a row an older build
    // left with one time missing reads as not snoozed, as `readAll` has it.
    snoozeRow: (threadId) => {
      const row = db
        .prepare(`SELECT snoozed_until, snoozed_at FROM thread_lifecycle WHERE thread_id = ?`)
        .get(threadId) as { snoozed_until: number | null; snoozed_at: number | null } | undefined;
      if (row == null || row.snoozed_until === null || row.snoozed_at === null) return undefined;
      return { threadId, snoozedUntil: row.snoozed_until, snoozedAt: row.snoozed_at };
    },
    agentSnoozedIds: async () => {
      const stored = agentWakesSchema.safeParse(await bb.storage.kv.get(AGENT_WAKES_KEY));
      // An agent's snooze takes its subthreads along, and only the agent itself
      // is owed a wake. Their questions still wait for the user.
      const covered = db
        .prepare(
          `SELECT thread_id FROM thread_lifecycle AS row
           WHERE EXISTS (
             SELECT 1 FROM snooze_history AS past
             WHERE past.thread_id = row.thread_id
               AND past.snoozed_until = row.snoozed_until
               AND past.kind = 'agent')`,
        )
        .all() as Array<{ thread_id: string }>;
      return new Set([
        ...(stored.success ? stored.data.map((wake) => wake.threadId) : []),
        ...covered.map((row) => row.thread_id),
      ]);
    },
    unsnoozeThenSend: (threadId, send) => unsnoozeThenSend(threadId, send),
    settings: async () => {
      const values = await pluginSettings.get();
      const idle = Number(values.decisionIdleMinutes);
      return {
        idleMinutes: Number.isFinite(idle) && idle >= 0 ? idle : 30,
        statusModel: values.coordinatorStatusModel === "claude-haiku" ? "claude-haiku" : "off",
        topicNamer: values.topicNames === "claude-haiku" ? "claude-haiku" : "off",
        brief: values.coordinatorBrief ?? "",
        reminder: values.coordinatorReminder ?? "",
        weeklyReview: {
          isOn: values.weeklyReview,
          plan: {
            day: oneOf(REVIEW_DAYS, values.weeklyReviewDay) ?? DEFAULT_REVIEW_DAY,
            time: oneOf(REVIEW_TIMES, values.weeklyReviewTime) ?? DEFAULT_REVIEW_TIME,
          },
          prompt: values.weeklyReviewPrompt ?? "",
        },
        learnedLimit: learnedLimit(values.learnedRulesLimit),
      };
    },
    text: agentText,
    gh: async () => {
      if (decisionsGhPath === undefined) {
        decisionsGhPath = await resolveGhPath(shutdownForDecisions.signal);
      }
      return decisionsGhPath === null
        ? null
        : createGhRunner(shutdownForDecisions.signal, decisionsGhPath);
    },
    database: db,
    automationIds: () => automationThreads.read(),
    signal: shutdownForDecisions.signal,
  });
  decisions.registerTools(agentText);
  pluginSettings.onChange(() => void decisions.review.settle());
  const { renameCommand } = registerThreadNaming(bb, {
    settings: pluginSettings,
    isCoordinator: (threadId) => decisions.isCoordinator(threadId),
    agentTools: (session) => {
      const tools = (decisionToolsEnabled ? decisions.toolsFor(session) : []).map((name) => ({
        name,
        instructions: agentText.tool(name).instructions,
      }));
      if (selfSnoozeEnabled) {
        tools.push({
          name: SELF_SNOOZE_TOOL,
          instructions: agentText.tool(SELF_SNOOZE_TOOL).instructions,
        });
      }
      return tools;
    },
  });
  /** Agent snoozes made mid-turn, by thread, with the family ids they cover. */
  const pendingSelfSnoozes = new Map<string, readonly string[]>();

  const shutdown = new AbortController();
  bb.onDispose(() => shutdown.abort());
  let resolvedGhPath: string | null | undefined;

  /**
   * GitHub's opinion of our request rate, shared by everything that spends
   * REST here.
   *
   * Plugin-scoped rather than per-request because the limit belongs to the
   * account, not to one RPC call: a refusal seen while resolving one thread's
   * pull request is a refusal for the release lookup happening beside it, and
   * discovering that separately costs another rejected request each time.
   * Persisted so a reload does not walk straight back into the limit.
   */
  let restBudget: RestBudgetState = FRESH_REST_BUDGET;
  /**
   * Awaited before the pause is read, never merely started.
   *
   * Fire-and-forget lost the race: the first index tick arrived about a second
   * after a reload, before the stored pause had loaded, so it saw a clean
   * budget and spent — which is the one moment a pause most needs to hold,
   * because a reload is exactly when a burst of catch-up requests goes out.
   * Persisting the pause is pointless if it is not in hand before the decision
   * that consults it.
   */
  const restBudgetLoaded = (async () => {
    try {
      restBudget = parseRestBudget(await bb.storage.kv.get(PR_INDEX_REST_BUDGET_KEY));
    } catch {
      // A pause we cannot read is a pause we do not have. Starting clean risks
      // one refused request, which immediately re-arms it.
    }
  })();

  const noteRestOutcome = <T extends { stderr: string; exitCode: number; aborted: boolean }>(
    result: T,
  ): T => {
    if (result.aborted) return result;
    const next =
      result.exitCode === 0
        ? afterSuccess(restBudget, Date.now())
        : isRateLimited(result)
          ? afterRefusal(restBudget, Date.now())
          : restBudget;
    if (next !== restBudget) {
      const climbed = next.strikes > restBudget.strikes;
      restBudget = next;
      void bb.storage.kv.set(PR_INDEX_REST_BUDGET_KEY, next).catch(() => undefined);
      if (climbed && next.skipUntilMs !== null) {
        bb.log.warn(
          "pr-index: GitHub is rate limiting; pausing REST for " +
            `${Math.round((next.skipUntilMs - Date.now()) / 1000)}s (strike ${next.strikes})`,
        );
      }
    }
    return result;
  };
  /**
   * How long a repository's pull listing stands before it is asked again.
   *
   * Short enough that a reconcile still sees a merge within the same minute,
   * long enough that the burst of reconciles a batch of thread renames sets
   * off costs one call instead of one per rename.
   */
  const REPO_PULLS_CACHE_MS = 30_000;
  /** The REST budget moves at 5000 an hour; a minute-old reading is current. */
  const RATE_LIMIT_CACHE_MS = 60_000;
  /**
   * How long a pull's `mergeable_state` stands for an unchanged head commit.
   *
   * Keyed by head SHA, so a push always misses, and it holds merge state only
   * — never a check rollup. That split is what makes the memo safe: checks are
   * the fast-moving half and come fresh from the repo-level GraphQL overlay on
   * every tick, so a reader overwrites whatever rollup the memo happens to
   * carry. What is left is conflicts, review gates, and being behind, which do
   * not move under a fixed SHA without a webhook — and a webhook writes
   * straight through `fetchPullDetail`. Deliberately longer than one reconcile
   * so a steady sidebar stops re-buying the same answer every ten minutes.
   */
  const PULL_MERGE_STATE_CACHE_MS = 20 * 60_000;

  const repoOpenPulls = createCoalescer<RestPull[]>(REPO_PULLS_CACHE_MS);
  // Closed listings had no sharing at all, only open ones did. Every thread in
  // a repository asked for the same hundred closed pulls, and the observed
  // twenty-two-in-a-second `repos/<owner>/<repo>/pulls` burst is what that
  // looks like from the token's side.
  const repoClosedPulls = createCoalescer<RestPull[]>(REPO_PULLS_CACHE_MS);
  const restRateLimit = createCoalescer<number | null>(RATE_LIMIT_CACHE_MS);
  const pullMergeStateBySha = createCoalescer<RestPull | null>(PULL_MERGE_STATE_CACHE_MS);
  /** No TTL: sharing only, for the lookups with no fresh rollup to pair with. */
  const pullDetailInFlight = createCoalescer<RestPull | null>(0);
  // Releases move on the order of hours, not the ten-minute reconcile, so the
  // answer is held between ticks. A `release` webhook clears the entry, which
  // is what makes the badge deepen the moment a release actually ships.
  const latestReleaseCache = createCoalescer<LatestRelease | null>(LATEST_RELEASE_CACHE_MS);
  /**
   * The one call the rest of this now leans on: merge-queue membership and
   * every open pull's check rollup, for a whole repository, in one request.
   * Held on the same terms as the listings it decorates, or it would be asked
   * for more often than they are.
   */
  const repoPrOverlay = createCoalescer<{
    queuedNumbers: number[];
    checkRollups: Map<number, CheckRollup>;
  }>(REPO_PULLS_CACHE_MS);
  const hookEnsuredAt = new Map<string, number>();
  const HOOK_ENSURE_TTL_MS = 60 * 60 * 1000;
  /**
   * How long a repository that errored waits before being asked again.
   *
   * Without a backoff of its own an error meant "ask again next cycle", every
   * cycle, forever. Shorter than the success TTL because a genuine transient —
   * a dropped connection, a 5xx — deserves another try well before the hour is
   * up; long enough that a persistent one costs four log lines an hour rather
   * than a flood.
   */
  const HOOK_ERROR_RETRY_MS = 15 * 60 * 1000;
  let liveTunnelOrigin: string | null = null;
  let hookPreviousUrl: string | null = null;
  let tunnelStatus: WebhookTunnelStatus = WEBHOOK_TUNNEL_STATUS_OFF;

  const webhookSecret = async (): Promise<string> => {
    const stored = await bb.storage.kv.get<string>(WEBHOOK_SECRET_KEY);
    if (typeof stored === "string" && stored.length >= 16) return stored;
    const generated = randomBytes(32).toString("hex");
    await bb.storage.kv.set(WEBHOOK_SECRET_KEY, generated);
    return generated;
  };

  const webhookPublicUrl = async (): Promise<string | null> => {
    const values = await pluginSettings.get();
    const configured =
      typeof values.githubWebhookBaseUrl === "string" ? values.githubWebhookBaseUrl.trim() : "";
    const envOrigin = process.env.BB_PUBLIC_URL?.trim() ?? "";
    return resolveWebhookDeliveryUrl({
      configuredOrigin: configured.length > 0 ? configured : envOrigin,
      tunnelOrigin: liveTunnelOrigin,
      pluginId: bb.pluginId,
    });
  };

  const listIndexedRepos = (): Array<{ owner: string; repo: string }> =>
    db
      .prepare(
        `SELECT DISTINCT owner, repo
           FROM thread_pr_index
          WHERE owner IS NOT NULL AND repo IS NOT NULL`,
      )
      .all() as Array<{ owner: string; repo: string }>;

  const attachCombinedStatus = async (
    gh: ReturnType<typeof createGhRunner>,
    owner: string,
    repo: string,
    pull: RestPull,
  ): Promise<RestPull> => {
    if (!needsCheckRollupFetch(pull)) return pull;
    const path = `repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/commits/${encodeURIComponent(pull.headSha)}/status`;
    const fetched = noteRestOutcome(await githubRestJson(gh, path));
    if (fetched.exitCode !== 0) return pull;
    const rollup = parseCombinedStatus(fetched.raw);
    return rollup === null ? pull : { ...pull, checkRollup: rollup };
  };

  /** The numbered GET, the only REST route that carries `mergeable_state`. */
  const fetchPullDetail = async (
    owner: string,
    repo: string,
    number: number,
  ): Promise<RestPull | null> => {
    if (resolvedGhPath === undefined) {
      resolvedGhPath = await resolveGhPath(shutdown.signal);
    }
    if (resolvedGhPath === null) return null;
    const gh = createGhRunner(shutdown.signal, resolvedGhPath);
    const path = `repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/pulls/${number}`;
    const fetched = noteRestOutcome(await githubRestJson(gh, path));
    if (fetched.exitCode !== 0) return null;
    const parsed = parseRestPull(fetched.raw);
    if (parsed === null) return null;
    const pull = await attachCombinedStatus(gh, owner, repo, parsed);
    // A webhook is the reason to fetch, never a reason to read a memo — the
    // event is the news that the memo is wrong. Writing through is what keeps
    // the reconcile from buying the same answer again ten minutes later. The
    // rollup is dropped on the way in: that half of the answer belongs to the
    // overlay, and a memo is the wrong place to keep something that moves.
    if (pull.headSha.length > 0) {
      pullMergeStateBySha.put(`${owner}/${repo}#${number}@${pull.headSha}`, {
        ...pull,
        checkRollup: null,
      });
    }
    return pull;
  };

  /**
   * Stale-mark a repo's merged rows after it publishes a release.
   *
   * Which merges the release actually covers is the resolve pass's question —
   * it holds the base branch and the merge time this table does not keep. So
   * the event only drops the freshness that would otherwise hold the badge at
   * plain merged for another fifteen minutes, and lets the reconcile that the
   * `refresh` below triggers decide the colour.
   */
  const expireMergedIndexRows = (owner: string, repo: string): number => {
    latestReleaseCache.forget(`${owner}/${repo}`);
    const result = db
      .prepare(
        `UPDATE thread_pr_index
            SET fetched_at = 0
          WHERE owner = ? AND repo = ? AND state = 'merged' AND attention <> 'released'`,
      )
      .run(owner, repo);
    return result.changes;
  };

  /**
   * Webhook GETs always arrive with `released: false`. Overlay the cached
   * latest release so an `issue_comment` cannot paint a released badge back
   * to merged. If we have no cache, keep the indexed colour when it is already
   * released — a number-only event is not evidence a release was yanked.
   */
  const annotatePullWithRelease = (owner: string, repo: string, pull: RestPull): RestPull => {
    const overlaid = withPullRelease(pull, latestReleaseCache.peek(`${owner}/${repo}`) ?? null);
    if (overlaid.released) return overlaid;
    const existing = db
      .prepare(
        `SELECT attention FROM thread_pr_index
          WHERE owner = ? AND repo = ? AND number = ?`,
      )
      .get(owner, repo, pull.number) as { attention: string } | undefined;
    if (existing?.attention === "released") return { ...overlaid, released: true };
    return overlaid;
  };

  const applyPullToIndex = (owner: string, repo: string, pull: RestPull, now: number) => {
    const sidebar = sidebarPrFromRest(pull);
    db.prepare(
      `UPDATE thread_pr_index
          SET title = ?, url = ?, state = ?, attention = ?, fetched_at = ?
        WHERE owner = ? AND repo = ? AND number = ?`,
    ).run(
      sidebar.title,
      sidebar.url,
      sidebar.state,
      sidebar.attention,
      now,
      owner,
      repo,
      sidebar.number,
    );
    const updated = db
      .prepare(
        `SELECT environment_id, owner, repo, number, title, url, state, attention
           FROM thread_pr_index
          WHERE owner = ? AND repo = ? AND number = ?`,
      )
      .all(owner, repo, sidebar.number) as Array<{
      environment_id: string;
      owner: string;
      repo: string;
      number: number;
      title: string;
      url: string;
      state: string;
      attention: string;
    }>;
    return updated.map((row) => ({
      environmentId: row.environment_id,
      owner: row.owner,
      repo: row.repo,
      number: row.number,
      title: row.title,
      url: row.url,
      state: row.state,
      attention: row.attention,
      source: "rest" as const,
    }));
  };

  let hookEnsureQueue = Promise.resolve();
  const ensureRepoHooks = (repos: ReadonlyArray<{ owner: string; repo: string }>) => {
    hookEnsureQueue = hookEnsureQueue
      .then(async () => {
        const url = await webhookPublicUrl();
        if (url === null) return;
        if (resolvedGhPath === undefined) {
          resolvedGhPath = await resolveGhPath(shutdown.signal);
        }
        if (resolvedGhPath === null) return;
        const gh = createGhRunner(shutdown.signal, resolvedGhPath);
        const secret = await webhookSecret();
        const now = Date.now();
        for (const repo of repos) {
          const key = `${repo.owner}/${repo.repo}`;
          const last = hookEnsuredAt.get(key);
          if (last !== undefined && now - last < HOOK_ENSURE_TTL_MS) continue;
          try {
            const result = await ensureGithubRepoHook(gh, repo, url, secret, hookPreviousUrl);
            // The plugin is going away mid-flight. Nothing failed, and the
            // repositories after this one would only be cancelled too.
            if (result === "cancelled") return;
            if (result === "denied") {
              bb.log.warn(
                `github webhook denied for ${key}: this token cannot manage its hooks. ` +
                  "If it is your repository, run " +
                  "`gh auth refresh -h github.com -s admin:repo_hook`.",
              );
              hookEnsuredAt.set(key, now + 23 * 60 * 60 * 1000);
              continue;
            }
            if (result === "error") {
              bb.log.warn(`github webhook ensure failed for ${key}; retrying in 15m`);
              // Back off. Marking the attempt is what stops a repository that
              // keeps failing from being retried on every single cycle.
              hookEnsuredAt.set(key, now - HOOK_ENSURE_TTL_MS + HOOK_ERROR_RETRY_MS);
              continue;
            }
            hookEnsuredAt.set(key, now);
            if (result !== "unchanged") {
              bb.log.info(`github webhook ${result} for ${key}`);
            }
          } catch (error) {
            if (isReloadCancellation(error)) return;
            bb.log.warn(`github webhook ensure ${key}: ${String(error)}`);
          }
        }
      })
      .catch((error) => {
        if (isReloadCancellation(error)) return;
        bb.log.warn(`github webhook ensure: ${String(error)}`);
      });
  };

  // The columns stay nullable because migrations are append-only, so the
  // read drops any row an older build left with one time missing.
  const readAll = (): ThreadLifecycleRow[] =>
    (
      db
        .prepare(
          `SELECT thread_id, snoozed_until, snoozed_at FROM thread_lifecycle
             WHERE snoozed_until IS NOT NULL AND snoozed_at IS NOT NULL`,
        )
        .all() as LifecycleDbRow[]
    ).map((row) => ({
      threadId: row.thread_id,
      snoozedUntil: row.snoozed_until as number,
      snoozedAt: row.snoozed_at as number,
    }));

  const readOne = (threadId: string): StoredLifecycleRow | undefined => {
    const row = db
      .prepare(
        `SELECT thread_id, settled_at, snoozed_until, snoozed_at,
                archived_thread_ids
           FROM thread_lifecycle
          WHERE thread_id = ?`,
      )
      .get(threadId) as LifecycleDbRow | undefined;
    if (row === undefined) return undefined;
    return {
      threadId: row.thread_id,
      settledAt: row.settled_at,
      snoozedUntil: row.snoozed_until,
      snoozedAt: row.snoozed_at,
      archivedThreadIds: parseArchivedThreadIds(row.archived_thread_ids),
    };
  };

  const write = (row: StoredLifecycleRow): void => {
    db.prepare(
      `INSERT INTO thread_lifecycle
         (thread_id, settled_at, snoozed_until, snoozed_at, archived_thread_ids)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(thread_id) DO UPDATE SET
         settled_at = excluded.settled_at,
         snoozed_until = excluded.snoozed_until,
         snoozed_at = excluded.snoozed_at,
         archived_thread_ids = excluded.archived_thread_ids`,
    ).run(
      row.threadId,
      row.settledAt,
      row.snoozedUntil,
      row.snoozedAt,
      row.archivedThreadIds.length === 0 ? null : JSON.stringify(row.archivedThreadIds),
    );
    bb.rpc.experimental_invalidate([GTD_TAGS.lifecycle, DECISION_TAGS.queue]);
  };

  const clear = (threadId: string): void => {
    const changes = db
      .prepare(`DELETE FROM thread_lifecycle WHERE thread_id = ?`)
      .run(threadId).changes;
    db.prepare(`DELETE FROM snoozed_pr_watch WHERE thread_id = ?`).run(threadId);
    if (changes > 0) bb.rpc.experimental_invalidate([GTD_TAGS.lifecycle, DECISION_TAGS.queue]);
  };

  interface BackoffRow {
    ladderStep: number;
    snoozedAt: number;
  }

  const readBackoff = (threadId: string): BackoffRow | undefined => {
    const row = db
      .prepare(`SELECT ladder_step, snoozed_at FROM thread_snooze_backoff WHERE thread_id = ?`)
      .get(threadId) as { ladder_step: number; snoozed_at: number } | undefined;
    return row === undefined
      ? undefined
      : { ladderStep: row.ladder_step, snoozedAt: row.snoozed_at };
  };

  const readAllBackoff = (): Array<BackoffRow & { threadId: string }> =>
    (
      db
        .prepare(`SELECT thread_id, ladder_step, snoozed_at FROM thread_snooze_backoff`)
        .all() as Array<{ thread_id: string; ladder_step: number; snoozed_at: number }>
    ).map((row) => ({
      threadId: row.thread_id,
      ladderStep: row.ladder_step,
      snoozedAt: row.snoozed_at,
    }));

  const writeBackoff = (threadId: string, ladderStep: number, snoozedAt: number): void => {
    db.prepare(
      `INSERT INTO thread_snooze_backoff (thread_id, ladder_step, snoozed_at)
       VALUES (?, ?, ?)
       ON CONFLICT(thread_id) DO UPDATE SET
         ladder_step = excluded.ladder_step,
         snoozed_at = excluded.snoozed_at`,
    ).run(threadId, ladderStep, snoozedAt);
  };

  /**
   * Put a thread back at the bottom of the ladder.
   *
   * Called where a pull request moved under a snoozed thread, which is the
   * half of the reset rule that cannot be read off `latestAttentionAt`: by the
   * time the wake lands the thread has an agent turn on it, so its attention
   * timestamp would climb anyway — but it climbs for every wake, including the
   * plain timer wake the ladder is counting. Only GitHub movement resets here,
   * and the publish keeps the button's label honest without a refetch.
   */
  const resetBackoff = (threadId: string): void => {
    const changes = db
      .prepare(`DELETE FROM thread_snooze_backoff WHERE thread_id = ?`)
      .run(threadId).changes;
    if (changes > 0) bb.rpc.experimental_invalidate([GTD_TAGS.lifecycle, DECISION_TAGS.queue]);
  };

  const readWatchRow = (threadId: string) =>
    db
      .prepare(
        `SELECT thread_id, pr_url, snapshot_json, last_polled_at
           FROM snoozed_pr_watch
          WHERE thread_id = ?`,
      )
      .get(threadId) as
      | {
          thread_id: string;
          pr_url: string;
          snapshot_json: string | null;
          last_polled_at: number | null;
        }
      | undefined;

  /**
   * Clear the shelf, then send. If the host cannot take the wake, put the
   * snooze and watch rows back so the hourly poller can retry. Clearing first
   * still stops a successful idle from landing the thread on Snoozed again.
   */
  const unsnoozeThenSend = async (threadId: string, send: () => Promise<void>): Promise<void> => {
    const lifecycle = readOne(threadId);
    const watch = readWatchRow(threadId);
    const backoff = readBackoff(threadId);
    clear(threadId);
    resetBackoff(threadId);
    try {
      await send();
    } catch (error) {
      if (lifecycle !== undefined) write(lifecycle);
      if (watch !== undefined) {
        db.prepare(
          `INSERT INTO snoozed_pr_watch
             (thread_id, pr_url, snapshot_json, last_polled_at)
           VALUES (?, ?, ?, ?)
           ON CONFLICT(thread_id) DO UPDATE SET
             pr_url = excluded.pr_url,
             snapshot_json = excluded.snapshot_json,
             last_polled_at = excluded.last_polled_at`,
        ).run(watch.thread_id, watch.pr_url, watch.snapshot_json, watch.last_polled_at ?? 0);
      }
      if (backoff !== undefined) writeBackoff(threadId, backoff.ladderStep, backoff.snoozedAt);
      throw error;
    }
  };

  const recordSnoozeHistory = (entry: {
    threadId: string;
    snoozedAt: number;
    snoozedUntil: number;
    ladderStep: number;
    kind: "quick" | "preset" | "agent";
  }): void => {
    db.prepare(
      `INSERT INTO snooze_history (thread_id, snoozed_at, snoozed_until, ladder_step, kind)
       VALUES (?, ?, ?, ?, ?)`,
    ).run(entry.threadId, entry.snoozedAt, entry.snoozedUntil, entry.ladderStep, entry.kind);
  };

  const readWeekdayOnlyProjectIds = (): string[] =>
    (
      db.prepare(`SELECT project_id FROM project_rhythm WHERE weekday_only = 1`).all() as Array<{
        project_id: string;
      }>
    ).map((row) => row.project_id);

  const isWeekdayOnlyProject = (projectId: string): boolean => {
    const row = db
      .prepare(`SELECT weekday_only FROM project_rhythm WHERE project_id = ?`)
      .get(projectId) as { weekday_only: number } | undefined;
    // Unknown means unclassified, and unclassified means literal. A project
    // nobody has measured yet must not have its weekends taken away.
    return row?.weekday_only === 1;
  };

  /**
   * How many threads one refresh will read events for.
   *
   * The read is one call per thread, so this is the only thing standing
   * between a nightly job and an installation with ten thousand threads. The
   * newest threads are read first, which is also where the rhythm that
   * matters lives.
   */
  const RHYTHM_THREAD_BUDGET = 900;
  const RHYTHM_WINDOW_MS = 42 * 24 * 60 * 60 * 1000;

  /**
   * Re-measure every project's working rhythm from when you actually type.
   *
   * The signal is `client/turn/requested` — you, sending a turn. Nothing else
   * available here means the same thing. Thread timestamps move when an agent
   * finishes work at 3am, which says nothing about when you are willing to
   * look at it; thread creation says when you START work on a project, which
   * is a weekday-shaped act even for projects you happily continue at
   * weekends. And `projects.promptHistory` is a composer recall list, capped
   * server-side at its most recent entries: on a busy project that is the last
   * few days, which makes the window shrink exactly where there is most to
   * measure, and quietly misreads a project as weekday-only on a sample that
   * never contained a weekend.
   *
   * One thread's failure is not the others'. A project whose threads cannot be
   * read keeps whatever verdict it already had, including none.
   */
  const refreshProjectRhythms = async (): Promise<void> => {
    const now = Date.now();
    const windowStart = now - RHYTHM_WINDOW_MS;

    let threads: Array<{ id: string; projectId: string; updatedAt: number }>;
    try {
      // Archived threads count: settling a thread archives it, and work you
      // settled on a Sunday is still work you did on a Sunday.
      threads = await bb.sdk.threads.list({ limit: 5_000 });
    } catch (error) {
      if (!isReloadCancellation(error)) {
        bb.log.warn(`project rhythm refresh could not list threads: ${String(error)}`);
      }
      return;
    }

    const recent = threads
      .filter((thread) => thread.updatedAt > windowStart)
      .sort((left, right) => right.updatedAt - left.updatedAt)
      .slice(0, RHYTHM_THREAD_BUDGET);

    const turnsByProject = new Map<string, number[]>();
    let unreadable = 0;
    for (const thread of recent) {
      if (shutdown.signal.aborted) return;
      try {
        const recentStamps = await recentThreadTurnStamps(
          (beforeSeq) =>
            bb.sdk.threads.events.list({
              threadId: thread.id,
              types: ["client/turn/requested"],
              order: "desc",
              limit: String(TURN_EVENT_PAGE_SIZE),
              ...(beforeSeq === undefined ? {} : { beforeSeq }),
              signal: shutdown.signal,
            }),
          windowStart,
        );
        const projectStamps = turnsByProject.get(thread.projectId) ?? [];
        projectStamps.push(...recentStamps);
        turnsByProject.set(thread.projectId, projectStamps);
      } catch (error) {
        if (unreadable === 0 && !isReloadCancellation(error)) {
          bb.log.warn(`project rhythm event read failed: ${String(error)}`);
        }
        unreadable += 1;
      }
    }

    const weekdayOnlyBefore = readWeekdayOnlyProjectIds().sort().join("\u0000");
    let weekdayOnly = 0;
    for (const [projectId, stamps] of turnsByProject) {
      const rhythm = classifyProjectRhythm(stamps, now);
      if (rhythm.weekdayOnly) weekdayOnly += 1;
      db.prepare(
        `INSERT INTO project_rhythm
           (project_id, weekday_only, weekend_ratio, weekend_turns,
            weekday_turns, observed_days, computed_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(project_id) DO UPDATE SET
           weekday_only = excluded.weekday_only,
           weekend_ratio = excluded.weekend_ratio,
           weekend_turns = excluded.weekend_turns,
           weekday_turns = excluded.weekday_turns,
           observed_days = excluded.observed_days,
           computed_at = excluded.computed_at`,
      ).run(
        projectId,
        rhythm.weekdayOnly ? 1 : 0,
        Number.isFinite(rhythm.weekendRatio) ? rhythm.weekendRatio : null,
        rhythm.weekendTurns,
        rhythm.weekdayTurns,
        rhythm.observedDays,
        now,
      );
    }

    bb.log.info(
      `project rhythm refreshed: ${weekdayOnly}/${turnsByProject.size} projects are ` +
        `weekday-only, from ${recent.length} threads` +
        `${unreadable > 0 ? ` (${unreadable} unreadable)` : ""}`,
    );
    // A changed verdict changes what the snooze buttons promise, so say so.
    if (readWeekdayOnlyProjectIds().sort().join("\u0000") !== weekdayOnlyBefore) {
      bb.rpc.experimental_invalidate([GTD_TAGS.lifecycle, DECISION_TAGS.queue]);
    }
  };

  const rememberPullRequestUrl = (threadId: string, url: string | undefined): void => {
    const canonical = url === undefined ? null : canonicalPullRequestUrl(url);
    if (canonical === null) return;
    db.prepare(
      `INSERT INTO snoozed_pr_watch (thread_id, pr_url, snapshot_json, last_polled_at)
       VALUES (?, ?, NULL, 0)
       ON CONFLICT(thread_id) DO UPDATE SET
         snapshot_json = CASE
           WHEN snoozed_pr_watch.pr_url = excluded.pr_url THEN snoozed_pr_watch.snapshot_json
           ELSE NULL
         END,
         pr_url = excluded.pr_url`,
    ).run(threadId, canonical);
  };

  /** One page is already generous; the loop is for the account that isn't. */
  const THREAD_PAGE_SIZE = 200;

  const familyIds = (threadId: string) =>
    threadFamilyIds(
      threadId,
      (parentThreadId, offset) =>
        bb.sdk.threads.list({
          archived: false,
          includeHidden: true,
          parentThreadId,
          limit: THREAD_PAGE_SIZE,
          offset,
        }),
      THREAD_PAGE_SIZE,
    );

  // Each write refreshes every window's lifecycle read. A caller that writes
  // more lifecycle state right after (the quick snooze's ladder) passes
  // `invalidate: false` and refreshes once when it is done.
  const writeFamilySnooze = (
    ids: readonly string[],
    snoozedUntil: number,
    snoozedAt: number,
    { invalidate }: { invalidate: boolean },
  ): void => {
    const upsert = db.prepare(
      `INSERT INTO thread_lifecycle
         (thread_id, settled_at, snoozed_until, snoozed_at, archived_thread_ids)
       VALUES (?, NULL, ?, ?, NULL)
       ON CONFLICT(thread_id) DO UPDATE SET
         settled_at = NULL,
         snoozed_until = excluded.snoozed_until,
         snoozed_at = excluded.snoozed_at,
         archived_thread_ids = NULL`,
    );
    db.transaction(() => {
      for (const id of ids) upsert.run(id, snoozedUntil, snoozedAt);
    })();
    if (invalidate) bb.rpc.experimental_invalidate([GTD_TAGS.lifecycle, DECISION_TAGS.queue]);
  };

  const clearFamilySnooze = (
    ids: readonly string[],
    { invalidate }: { invalidate: boolean },
  ): void => {
    const deleteLifecycle = db.prepare(`DELETE FROM thread_lifecycle WHERE thread_id = ?`);
    const deleteWatch = db.prepare(`DELETE FROM snoozed_pr_watch WHERE thread_id = ?`);
    db.transaction(() => {
      for (const id of ids) {
        deleteLifecycle.run(id);
        deleteWatch.run(id);
      }
    })();
    if (invalidate) bb.rpc.experimental_invalidate([GTD_TAGS.lifecycle, DECISION_TAGS.queue]);
  };

  const wakeSnoozedForPullUrl = async (url: string, reason: string) => {
    const canonical = canonicalPullRequestUrl(url);
    if (canonical === null) return;
    const watched = db
      .prepare(`SELECT thread_id FROM snoozed_pr_watch WHERE pr_url = ?`)
      .all(canonical) as Array<{ thread_id: string }>;
    const now = Date.now();
    for (const { thread_id: threadId } of watched) {
      const row = readOne(threadId);
      if (row === undefined || row.snoozedUntil === null || row.snoozedUntil <= now) continue;
      try {
        await unsnoozeThenSend(threadId, async () => {
          await bb.sdk.threads.send({
            threadId,
            mode: "auto",
            input: [{ type: "text", text: reason, mentions: [] }],
          });
        });
      } catch (error) {
        bb.log.warn(`webhook unsnooze send ${threadId} failed: ${String(error)}`);
      }
    }
  };

  const deliverGithubWebhook = async (input: {
    raw: string;
    event: string;
    signature: string | undefined;
  }): Promise<{ status: number; body: unknown }> => {
    const secret = await webhookSecret();
    if (!verifyGithubSignature(secret, input.raw, input.signature)) {
      return { status: 401, body: { ok: false, error: "invalid signature" } };
    }
    if (input.event === "ping") {
      bb.log.info("github webhook ping");
      return { status: 200, body: { ok: true, ping: true } };
    }
    let payload: unknown = null;
    try {
      payload = JSON.parse(input.raw) as unknown;
    } catch {
      return { status: 400, body: { ok: false, error: "invalid json" } };
    }
    const repo = parseRepoFromPayload(payload);
    const direct = parseWebhookPull(payload);
    const now = Date.now();
    const rows = [];
    if (direct !== null) {
      let pull = direct.pull;
      // `pull_request_review` and `issue_comment` embed a shortened pull with
      // no `mergeable_state`, and a fresh `synchronize` has not recomputed it
      // yet. Publishing that verbatim repaints a blocked PR green until the
      // next ten-minute reconcile, so buy the real state now.
      if (needsMergeStateLookup(pull)) {
        const detailed = await fetchPullDetail(direct.owner, direct.repo, pull.number);
        if (detailed !== null) {
          pull = { ...detailed, inMergeQueue: pull.inMergeQueue || detailed.inMergeQueue };
        }
      }
      pull = annotatePullWithRelease(direct.owner, direct.repo, pull);
      rows.push(...applyPullToIndex(direct.owner, direct.repo, pull, now));
      if (SNOOZE_WAKE_EVENTS.has(input.event)) {
        await wakeSnoozedForPullUrl(pull.url, `GitHub ${input.event} on ${pull.url}`);
      }
    } else if (repo !== null) {
      const numbers = webhookPrNumbers(input.event, payload);
      for (const number of numbers) {
        const fetched = await fetchPullDetail(repo.owner, repo.repo, number);
        if (fetched === null) continue;
        const pull = annotatePullWithRelease(repo.owner, repo.repo, fetched);
        rows.push(...applyPullToIndex(repo.owner, repo.repo, pull, now));
        if (SNOOZE_WAKE_EVENTS.has(input.event)) {
          await wakeSnoozedForPullUrl(pull.url, `GitHub ${input.event} on ${pull.url}`);
        }
      }
    }
    let expired = 0;
    if (repo !== null && releasePublished(input.event, payload)) {
      expired = expireMergedIndexRows(repo.owner, repo.repo);
    }
    if (rows.length === 0) {
      bb.realtime.publish(PR_INDEX_CHANNEL, { refresh: true });
    } else {
      bb.realtime.publish(PR_INDEX_CHANNEL, { rows });
    }
    const target =
      direct !== null
        ? ` ${direct.owner}/${direct.repo}#${direct.pull.number}`
        : repo !== null
          ? ` ${repo.owner}/${repo.repo}`
          : "";
    const expiredNote = expired > 0 ? ` expired ${expired}` : "";
    bb.log.info(`github webhook ${input.event}${target} updated ${rows.length}${expiredNote}`);
    return { status: 200, body: { ok: true, updated: rows.length, expired } };
  };

  bb.http.route(
    "POST",
    "/github-webhook",
    async (c) => {
      const raw = await c.req.raw.text();
      const result = await deliverGithubWebhook({
        raw,
        event: c.req.header("x-github-event") ?? "",
        signature: c.req.header("x-hub-signature-256"),
      });
      return c.json(result.body, result.status as 200 | 400 | 401);
    },
    { auth: "none" },
  );

  /** The one-click snooze's wake time: this thread's ladder, its project's rhythm. */
  const planAdaptiveSnooze = async (threadId: string, projectId: string, now: number) => {
    const previous = readBackoff(threadId);
    // Read the thread rather than trust the caller: the ladder turns on
    // whether anything happened while the thread was away, and a frontend
    // that has been open since before the last wake would answer with a
    // timestamp older than the one bb holds.
    let latestAttentionAt = 0;
    try {
      latestAttentionAt = (await bb.sdk.threads.get({ threadId })).latestAttentionAt;
    } catch (error) {
      // A thread bb cannot describe still deserves a snooze; it just gets
      // the conservative one, at the bottom of the ladder.
      bb.log.warn(`quick snooze attention lookup ${threadId} failed: ${String(error)}`);
    }
    return planQuickSnooze({
      now,
      previousStep: previous?.ladderStep ?? null,
      lastSnoozedAt: previous?.snoozedAt ?? null,
      latestAttentionAt,
      weekdayOnlyProject: isWeekdayOnlyProject(projectId),
    });
  };

  // Snooze and wake run one at a time in arrival order. Each reads the family
  // before it writes, so an Undo that follows its snooze could otherwise
  // finish first and leave the thread parked.
  let lifecycleWrites: Promise<unknown> = Promise.resolve();
  const serializeLifecycle = <T>(write: () => Promise<T>): Promise<T> => {
    const result = lifecycleWrites.then(write);
    lifecycleWrites = result.catch(() => {});
    return result;
  };

  // Family folds kept in plugin KV; each write refreshes every window's fold read.
  const expandedThreads = createExpandedThreadsStore(bb, () => {
    bb.rpc.experimental_invalidate([GTD_TAGS.collapsed]);
  });
  // Each fold reads the stored list before it writes, so folds run one at a
  // time: two windows toggling different families must both land.
  let foldWrites: Promise<unknown> = Promise.resolve();
  const serializeFolds = <T>(write: () => Promise<T>): Promise<T> => {
    const result = foldWrites.then(write);
    foldWrites = result.catch(() => {});
    return result;
  };
  const setExpanded = (threadId: string, expanded: boolean) =>
    serializeFolds(async () => {
      const current = await expandedThreads.read();
      const next = current.filter((id) => id !== threadId);
      if (expanded) next.push(threadId);
      if (next.length !== current.length || current.some((id, index) => id !== next[index])) {
        await expandedThreads.write(next);
      }
      return next;
    });

  // Threads shelved on Automation, kept in plugin KV like the folds and
  // written one at a time for the same reason.
  const automationThreads = createAutomationThreadsStore(bb, () => {
    bb.rpc.experimental_invalidate([GTD_TAGS.automation, DECISION_TAGS.queue]);
  });
  let automationWrites: Promise<unknown> = Promise.resolve();
  const setAutomation = (threadId: string, automation: boolean) => {
    const result = automationWrites.then(async () => {
      const current = await automationThreads.read();
      if (current.includes(threadId) === automation) return current;
      return automationThreads.write(
        automation ? [...current, threadId] : current.filter((id) => id !== threadId),
      );
    });
    automationWrites = result.catch(() => {});
    return result;
  };

  const shelveCommand = cliCommand({
    summary: "Move a thread onto a shelf: automation, or default to return it.",
    options: {
      shelf: {
        type: "string",
        description:
          "automation: the folded Automation shelf, for long-lived threads that work unattended; default: back to the shelf its activity picks (required).",
      },
    },
    positionals: [
      {
        name: "threadId",
        description: "Thread to move (thr_…); defaults to the thread this command runs from.",
      },
    ],
    async run({ options: { shelf }, positionals }, context) {
      const threadId = positionals.threadId ?? context.threadId;
      if (threadId === undefined || !threadId.startsWith("thr_")) {
        throw new PluginCliError("Pass a thread id (thr_…) or run this command from a thread.", {
          code: "missing_thread",
          exitCode: 2,
        });
      }
      if (shelf !== "automation" && shelf !== "default") {
        throw new PluginCliError("Pass --shelf automation or --shelf default.", {
          code: "invalid_shelf",
          exitCode: 2,
          hint: "bb decisions shelve <thread id> --shelf automation",
        });
      }
      const thread = await bb.sdk.threads.get({ threadId }).catch(() => null);
      if (thread === null) {
        throw new PluginCliError(`No thread ${threadId}.`, { code: "unknown_thread" });
      }
      await setAutomation(threadId, shelf === "automation");
      const where = shelf === "automation" ? "the Automation shelf" : "its default shelf";
      return { exitCode: 0, stdout: `Moved "${thread.title ?? threadId}" to ${where}.\n` };
    },
  });

  bb.rpc.register(
    gtdSidebarRpcContract,
    {
      ...decisions.handlers,
      async listCollapsedThreads({ familyIds }) {
        const expanded = new Set(await expandedThreads.read());
        return { threadIds: familyIds.filter((id) => !expanded.has(id)) };
      },
      async setThreadCollapsed({ threadId, collapsed }) {
        return { expandedThreadIds: await setExpanded(threadId, !collapsed) };
      },
      async listAutomationThreads() {
        return { threadIds: await automationThreads.read() };
      },
      async listEnvironmentBranches({ environmentIds }) {
        if (!(await pluginSettings.get()).gitButlerBranches) return { environments: [] };
        // Environments live on every machine, and the answer waits for the
        // slowest. A disconnected machine is skipped, and a connected one that
        // stalls is cut off just past the host's own 5 s limit on `but`.
        const connected = new Set(
          (await bb.sdk.hosts.list())
            .filter((machine) => machine.status === "connected")
            .map((machine) => machine.id),
        );
        const environments = await Promise.all(
          [...new Set(environmentIds)].map(async (environmentId) => {
            try {
              const environment = await bb.sdk.environments.get({ environmentId });
              // GitButler owns the primary checkout. Linked worktrees keep their
              // real Git branch and must not inherit the primary workspace's
              // virtual branches. `branchName` is not a guard here: bb records it
              // when an environment is created, so it can predate GitButler.
              if (!environment.isGitRepo || environment.isWorktree || environment.path === null) {
                return null;
              }
              if (!connected.has(environment.hostId)) return null;

              const summary = await host.call(
                "branchSummary",
                { cwd: environment.path },
                { hostId: environment.hostId, timeoutMs: BRANCH_SUMMARY_TIMEOUT_MS },
              );
              if (summary.label === null) return null;
              return {
                environmentId,
                label: summary.label,
                branchNames: summary.branchNames ?? [],
              };
            } catch {
              // The card keeps bb's own branch label when the environment or its
              // host is unavailable. A sidebar enhancement must not blank rows.
              return null;
            }
          }),
        );
        return { environments: environments.filter((environment) => environment !== null) };
      },
      // A custom ACP provider already carries its own brand mark, so the sidebar
      // reads it from the host rather than hard-coding a second glyph per agent.
      async listProviders() {
        const providers = await bb.sdk.providers.list();
        return {
          providers: providers.map(({ id, displayName, logoUrl }) => ({
            id,
            displayName,
            logoUrl,
          })),
        };
      },
      async listLifecycle() {
        return {
          rows: readAll(),
          backoff: readAllBackoff(),
          weekdayOnlyProjectIds: readWeekdayOnlyProjectIds(),
        };
      },
      async listThreadPullRequests({ threads }) {
        if (resolvedGhPath === undefined) {
          resolvedGhPath = await resolveGhPath(shutdown.signal);
        }
        const gh = resolvedGhPath === null ? null : createGhRunner(shutdown.signal, resolvedGhPath);

        await restBudgetLoaded;
        const skipRest = isPaused(restBudget, Date.now());

        let restRemaining: number | null = null;
        // Asking for the budget is itself a request, and one we should not make
        // while we are being told to slow down. Nor once per caller: every
        // visible thread's reconcile used to open with its own probe, ~200 an
        // hour, and the answer it wants moves by at most 5000 an hour.
        if (gh !== null && !skipRest) {
          restRemaining = await restRateLimit.get("core", async () => {
            const limit = noteRestOutcome(await githubRestJson(gh, "rate_limit", 8_000));
            return parseRestRateLimit(limit.raw)?.restRemaining ?? null;
          });
        }

        const readPrCache = (environmentId: string): CachedPullRow | undefined => {
          const row = db
            .prepare(
              `SELECT environment_id, owner, repo, number, title, url, state, attention, fetched_at
               FROM thread_pr_index
              WHERE environment_id = ?`,
            )
            .get(environmentId) as
            | {
                environment_id: string;
                owner: string | null;
                repo: string | null;
                number: number | null;
                title: string | null;
                url: string | null;
                state: string | null;
                attention: string | null;
                fetched_at: number;
              }
            | undefined;
          if (row === undefined) return undefined;
          return {
            environmentId: row.environment_id,
            owner: row.owner,
            repo: row.repo,
            number: row.number,
            title: row.title,
            url: row.url,
            state: row.state,
            attention: row.attention,
            fetchedAt: row.fetched_at,
          };
        };

        const loadRepoPrOverlay = async (repo: { owner: string; repo: string }) => {
          if (gh === null)
            return { queuedNumbers: [] as number[], checkRollups: new Map<number, CheckRollup>() };
          const key = `${repo.owner}/${repo.repo}`;
          const query = mergeQueueQuery(repo.owner, repo.repo);
          if (query === null) {
            return { queuedNumbers: [] as number[], checkRollups: new Map<number, CheckRollup>() };
          }
          return repoPrOverlay.get(key, async () => {
            const fetched = noteRestOutcome(await githubGraphql(gh, query));
            if (fetched.aborted) {
              return {
                queuedNumbers: [] as number[],
                checkRollups: new Map<number, CheckRollup>(),
              };
            }
            if (fetched.exitCode !== 0) {
              throw new Error(
                fetched.stderr.trim() || `gh graphql merge queue exited ${fetched.exitCode}`,
              );
            }
            return {
              queuedNumbers: parseMergeQueueNumbers(fetched.raw),
              checkRollups: parseOpenPullCheckRollups(fetched.raw),
            };
          });
        };

        const resolved = await resolveThreadPullRequests(threads, {
          now: Date.now(),
          restRemaining,
          skipRest,
          // Asked again before every remaining call, so the first refusal ends
          // this tick instead of only the next one.
          restPaused: () => isPaused(restBudget, Date.now()),
          getCache: readPrCache,
          putCache: (row) => {
            db.prepare(
              `INSERT INTO thread_pr_index
               (environment_id, owner, repo, number, title, url, state, attention, fetched_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
             ON CONFLICT(environment_id) DO UPDATE SET
               owner = excluded.owner,
               repo = excluded.repo,
               number = excluded.number,
               title = excluded.title,
               url = excluded.url,
               state = excluded.state,
               attention = excluded.attention,
               fetched_at = excluded.fetched_at`,
            ).run(
              row.environmentId,
              row.owner,
              row.repo,
              row.number,
              row.title,
              row.url,
              row.state,
              row.attention,
              row.fetchedAt,
            );
          },
          getRepo: async (environmentId) => {
            const environment = await bb.sdk.environments.get({ environmentId });
            if (!environment.isGitRepo || environment.path === null) return null;
            const context = await host.call(
              "githubRepoContext",
              { cwd: environment.path },
              { hostId: environment.hostId },
            );
            if (context.owner === null || context.repo === null) return null;
            return { owner: context.owner, repo: context.repo };
          },
          listOpenPulls: async (repo) => {
            if (gh === null) return [];
            const key = `${repo.owner}/${repo.repo}`;
            const path = `repos/${encodeURIComponent(repo.owner)}/${encodeURIComponent(repo.repo)}/pulls?state=open&per_page=100`;
            return repoOpenPulls.get(key, async () => {
              const listed = noteRestOutcome(await githubRestJson(gh, path));
              // A reload aborts every in-flight `gh`. That is not a failure and
              // must not be reported as one: the tick is over, and the next one
              // asks again from a clean cache.
              if (listed.aborted) return [];
              if (listed.exitCode !== 0) {
                throw new Error(listed.stderr.trim() || `gh api ${path} exited ${listed.exitCode}`);
              }
              return parseRestPulls(listed.raw);
            });
          },
          getPull: async (repo, number, known) => {
            if (gh === null) return null;
            const key = `${repo.owner}/${repo.repo}#${number}`;
            const headSha = known?.headSha ?? "";
            const knownRollup = known?.checkRollup ?? null;
            const path = `repos/${encodeURIComponent(repo.owner)}/${encodeURIComponent(repo.repo)}/pulls/${number}`;
            const load = async (withCombinedStatus: boolean): Promise<RestPull | null> => {
              const listed = noteRestOutcome(await githubRestJson(gh, path));
              if (listed.aborted) return null;
              if (listed.exitCode !== 0) {
                throw new Error(listed.stderr.trim() || `gh api ${path} exited ${listed.exitCode}`);
              }
              const parsed = parseRestPull(listed.raw);
              if (parsed === null) return null;
              return withCombinedStatus
                ? attachCombinedStatus(gh, repo.owner, repo.repo, parsed)
                : parsed;
            };
            // Two calls per thread became one, then one every twenty minutes.
            //
            // The head SHA names what the answer is about, so it is the key; the
            // repo-level GraphQL overlay is already carrying this pull's check
            // rollup, so `attachCombinedStatus` has nothing left to buy and the
            // memo has nothing perishable to hold. Both halves have to be true:
            // without a rollup in hand there is no fresh check state to pair a
            // memo hit with, and without a SHA — a pull found only by number, in
            // a repository this tick never listed — there is nothing to key on.
            // Then sharing the in-flight call is all that is safe.
            if (headSha.length > 0 && knownRollup !== null) {
              const detail = await pullMergeStateBySha.get(`${key}@${headSha}`, () => load(false));
              return detail === null ? null : { ...detail, checkRollup: knownRollup };
            }
            return pullDetailInFlight.get(key, () => load(true));
          },
          listRecentClosedPulls: async (repo) => {
            if (gh === null) return [];
            const key = `${repo.owner}/${repo.repo}`;
            const path = `repos/${encodeURIComponent(repo.owner)}/${encodeURIComponent(repo.repo)}/pulls?state=closed&sort=updated&direction=desc&per_page=100`;
            return repoClosedPulls.get(key, async () => {
              const listed = noteRestOutcome(await githubRestJson(gh, path));
              if (listed.aborted) return [];
              if (listed.exitCode !== 0) {
                throw new Error(listed.stderr.trim() || `gh api ${path} exited ${listed.exitCode}`);
              }
              return parseRestPulls(listed.raw);
            });
          },
          listMergeQueueNumbers: async (repo) => (await loadRepoPrOverlay(repo)).queuedNumbers,
          listCheckRollups: async (repo) => (await loadRepoPrOverlay(repo)).checkRollups,
          getLatestRelease: async (repo) => {
            if (gh === null) return null;
            const key = `${repo.owner}/${repo.repo}`;
            const path = `repos/${encodeURIComponent(repo.owner)}/${encodeURIComponent(repo.repo)}/releases/latest`;
            return latestReleaseCache.get(key, async () => {
              const fetched = noteRestOutcome(await githubRestJson(gh, path));
              // 404 is the ordinary answer for a repo that has never shipped a
              // release, not a failure. Everything else is cached as "no release"
              // too, so one bad response cannot make the whole tick retry it.
              return fetched.exitCode === 0 ? parseLatestRelease(fetched.raw) : null;
            });
          },
          log: bb.log,
        });

        ensureRepoHooks(listIndexedRepos());

        return {
          pullRequests: [...resolved.entries()].map(([threadId, pullRequest]) =>
            Object.assign({ threadId }, pullRequest),
          ),
        };
      },
      snooze: ({ threadId, snoozedUntil, pullRequestUrl }) =>
        serializeLifecycle(async () => {
          const refusal = await snoozeRefusal(bb, threadId);
          if (refusal !== null) {
            // Nothing is written. The refresh drops the window's prediction.
            bb.rpc.experimental_invalidate([GTD_TAGS.lifecycle]);
            return { ok: false, reason: refusal, rows: readAll() };
          }
          const now = Date.now();
          const ids = await familyIds(threadId);
          writeFamilySnooze(ids, snoozedUntil, now, { invalidate: true });
          rememberPullRequestUrl(threadId, pullRequestUrl);
          // Recorded, but it does not move the ladder. A preset is a wake time you
          // chose deliberately, so it is evidence about this thread rather than
          // evidence that the button's guess keeps missing.
          for (const id of ids) {
            recordSnoozeHistory({
              threadId: id,
              snoozedAt: now,
              snoozedUntil,
              ladderStep: -1,
              kind: "preset",
            });
          }
          return { ok: true, rows: readAll() };
        }),
      quickSnooze: ({ threadId, projectId, pullRequestUrl }) =>
        serializeLifecycle(async () => {
          const now = Date.now();
          const refusal = await snoozeRefusal(bb, threadId);
          if (refusal !== null) throw new Error(refusal);
          const plan = await planAdaptiveSnooze(threadId, projectId, now);

          const ids = await familyIds(threadId);
          writeFamilySnooze(ids, plan.snoozedUntil, now, { invalidate: false });
          rememberPullRequestUrl(threadId, pullRequestUrl);
          for (const id of ids) {
            writeBackoff(id, plan.step, now);
            recordSnoozeHistory({
              threadId: id,
              snoozedAt: now,
              snoozedUntil: plan.snoozedUntil,
              ladderStep: plan.step,
              kind: "quick",
            });
          }
          bb.rpc.experimental_invalidate([GTD_TAGS.lifecycle, DECISION_TAGS.queue]);
          bb.log.info(
            `quick snooze ${threadId} step=${plan.step} days=${plan.ladderDays}` +
              `${plan.shiftedOffWeekend ? " shifted-off-weekend" : ""}${plan.reset ? " reset" : ""}`,
          );
          return {
            snoozedUntil: plan.snoozedUntil,
            ladderStep: plan.step,
            ladderDays: plan.ladderDays,
            shiftedOffWeekend: plan.shiftedOffWeekend,
            rows: readAll(),
          };
        }),
      unsnooze: ({ threadId }) =>
        serializeLifecycle(async () => {
          clearFamilySnooze(await familyIds(threadId), { invalidate: true });
          return { ok: true, rows: readAll() };
        }),
      async logPrDebug(payload) {
        const env = payload.environmentId ?? "none";
        if (payload.hasPullRequest) {
          bb.log.info(
            `pr-debug ${payload.threadId} env=${env} #${payload.number} state=${payload.state} attention=${payload.attention}`,
          );
        } else {
          bb.log.info(
            `pr-debug ${payload.threadId} env=${env} loading=${payload.isLoading} pullRequest=null`,
          );
        }
        return { ok: true };
      },
      async githubWebhookTunnelStatus() {
        return tunnelStatus;
      },
      async openThreadBrowserTab({ tab, threadId }) {
        const browserTab: InAppBrowserTab = { ...tab, kind: "browser" };
        for (let attempt = 0; attempt < 3; attempt++) {
          const current = await bb.sdk.threads.tabs.get({ threadId });
          const persistable = current.tabs.filter((candidate) => candidate.kind !== "side-chat");
          const next = upsertBrowserTab(persistable, browserTab);
          const opened = asPersistedBrowserTab(next.tab, browserTab);
          const alreadyThere = persistable.some((candidate) => candidate.id === opened.id);
          if (alreadyThere) {
            return { tab: opened };
          }
          try {
            await bb.sdk.threads.tabs.update({
              expectedRevision: current.revision,
              tabs: next.tabs,
              threadId,
            });
            return { tab: opened };
          } catch (error) {
            const status =
              typeof error === "object" && error !== null && "status" in error
                ? error.status
                : null;
            if (status !== 409 || attempt === 2) throw error;
          }
        }
        return { tab: browserTab };
      },
    },
    {
      experimental_discoverable: true,
      experimental_description:
        "Snooze and label threads for Decisions, an action-oriented sidebar that groups threads by who can act next.",
    },
  );

  // A deleted thread must not leave a row behind that would park a future
  // thread reusing the id, and stale rows accumulate otherwise.
  bb.events.on("thread.deleted", async ({ thread }) => {
    clear(thread.id);
    pendingSelfSnoozes.delete(thread.id);
    void updateAgentWakes((wakes) => wakes.filter((wake) => wake.threadId !== thread.id)).catch(
      () => undefined,
    );
    // An opened family whose parent is gone would otherwise stay listed.
    if ((await expandedThreads.read()).includes(thread.id)) {
      await setExpanded(thread.id, false);
    }
    await setAutomation(thread.id, false);
  });

  // The wakes owed to agents, in plugin storage so they survive a reload.
  // Updates run one at a time: a snooze and the wake sweep must not race.
  let agentWakeUpdates: Promise<unknown> = Promise.resolve();
  const updateAgentWakes = (change: (wakes: AgentWake[]) => AgentWake[]): Promise<AgentWake[]> => {
    const result = agentWakeUpdates.then(async () => {
      const stored = agentWakesSchema.safeParse(await bb.storage.kv.get(AGENT_WAKES_KEY));
      const next = change(stored.success ? stored.data : []);
      await bb.storage.kv.set(AGENT_WAKES_KEY, next);
      return next;
    });
    agentWakeUpdates = result.catch(() => {});
    return result;
  };
  /**
   * A thread snoozing itself, from the agent tool or `bb decisions snooze`.
   * The thread is usually mid-turn: its snooze restarts when it goes idle.
   */
  const snoozeOwnThread = async (
    threadId: string,
    projectId: string,
    input: SelfSnoozeInput,
  ): Promise<{ ok: true; text: string } | { ok: false; error: string }> => {
    if (!selfSnoozeEnabled) {
      return { ok: false, error: "Snoozing is turned off in Decisions' settings." };
    }
    const now = Date.now();
    const refusal = await snoozeRefusal(bb, threadId);
    if (refusal !== null) return { ok: false, error: refusal };
    const wake = selfSnoozeWake(input, now);
    if (wake.kind === "invalid") return { ok: false, error: wake.error };
    const plan =
      wake.kind === "adaptive" ? await planAdaptiveSnooze(threadId, projectId, now) : null;
    const snoozedUntil = plan?.snoozedUntil ?? (wake.kind === "at" ? wake.snoozedUntil : now);
    const ids = selfSnoozeFamilyIds(
      threadId,
      await familyIds(threadId),
      await updateAgentWakes((wakes) => wakes),
      (id) => readOne(id)?.snoozedUntil,
    );
    writeFamilySnooze(ids, snoozedUntil, now, { invalidate: true });
    rememberPullRequestUrl(threadId, input.pullRequestUrl);
    for (const id of ids) {
      if (plan !== null) writeBackoff(id, plan.step, now);
      recordSnoozeHistory({
        threadId: id,
        snoozedAt: now,
        snoozedUntil,
        ladderStep: plan?.step ?? -1,
        kind: "agent",
      });
    }
    // The turn is still running: its end is activity that would wake the
    // snooze at once. The snooze restarts once the thread goes idle.
    pendingSelfSnoozes.set(threadId, ids);
    await updateAgentWakes((wakes) => [
      ...wakes.filter((wake) => wake.threadId !== threadId),
      { threadId, snoozedUntil, requestedAt: now, failures: 0 },
    ]);
    bb.log.info(`agent snooze ${threadId} until ${new Date(snoozedUntil).toISOString()}`);
    const watching = input.pullRequestUrl ? `, or when ${input.pullRequestUrl} changes` : "";
    return {
      ok: true,
      text: `Snoozed until ${formatWakeTime(snoozedUntil, new Date(now))} (${new Date(snoozedUntil).toISOString()}). The thread leaves the user's inbox when this turn ends and comes back then, or sooner when the user writes${watching}. When the snooze runs out you get a new turn to check on what you were waiting for.`,
    };
  };
  bb.agents.registerTool({
    name: SELF_SNOOZE_TOOL,
    description: agentText.tool(SELF_SNOOZE_TOOL).description,
    presentation: {
      label: { pending: "Snoozing this thread", completed: "Snoozed this thread" },
      icon: { glyph: "Clock" },
    },
    parameters: selfSnoozeInputSchema,
    async execute(input, ctx) {
      const result = await snoozeOwnThread(ctx.threadId, ctx.projectId, input);
      return result.ok
        ? result.text
        : { content: [{ type: "text", text: result.error }], isError: true };
    },
  });
  bb.events.on("thread.idle", ({ thread }) => {
    const ids = pendingSelfSnoozes.get(thread.id);
    if (ids === undefined) return;
    pendingSelfSnoozes.delete(thread.id);
    const startsAt = selfSnoozeStartsAt(Date.now(), thread.latestAttentionAt);
    // Only rows the snooze still owns: a wake in the meantime cleared them.
    const restart = db.prepare(
      `UPDATE thread_lifecycle SET snoozed_at = ? WHERE thread_id = ? AND snoozed_until IS NOT NULL`,
    );
    db.transaction(() => {
      for (const id of ids) restart.run(startsAt, id);
    })();
    bb.rpc.experimental_invalidate([GTD_TAGS.lifecycle, DECISION_TAGS.queue]);
  });

  const readRateLimitHint = async (): Promise<{
    remaining: number | null;
    skipUntilMs: number | null;
  }> => {
    const stored = await bb.storage.kv.get<{ remaining?: unknown; skipUntilMs?: unknown }>(
      PR_WATCH_RATE_LIMIT_KEY,
    );
    if (stored === undefined) return { remaining: null, skipUntilMs: null };
    return {
      remaining: typeof stored.remaining === "number" ? stored.remaining : null,
      skipUntilMs: typeof stored.skipUntilMs === "number" ? stored.skipUntilMs : null,
    };
  };

  bb.background.service("github-webhook-tunnel", {
    async start(signal) {
      const combined = new AbortController();
      const stop = () => combined.abort();
      signal.addEventListener("abort", stop);
      shutdown.signal.addEventListener("abort", stop);
      try {
        await maintainCloudflareWebhookTunnel({
          signal: combined.signal,
          readSettings: async () => {
            const values = await pluginSettings.get();
            return {
              enabled: values.githubWebhooksViaCloudflare === true,
              configuredOrigin:
                typeof values.githubWebhookBaseUrl === "string"
                  ? values.githubWebhookBaseUrl.trim()
                  : "",
            };
          },
          onSettingsChange: (listener) => {
            pluginSettings.onChange((next, prev) => {
              if (
                next.githubWebhooksViaCloudflare !== prev.githubWebhooksViaCloudflare ||
                next.githubWebhookBaseUrl !== prev.githubWebhookBaseUrl
              ) {
                listener();
              }
            });
            return () => undefined;
          },
          handle: deliverGithubWebhook,
          onLive: ({ origin, url }) => {
            void (async () => {
              const previous = await bb.storage.kv.get<string>(WEBHOOK_LAST_URL_KEY);
              hookPreviousUrl = typeof previous === "string" && previous !== url ? previous : null;
              liveTunnelOrigin = origin;
              await bb.storage.kv.set(WEBHOOK_LAST_URL_KEY, url);
              hookEnsuredAt.clear();
              ensureRepoHooks(listIndexedRepos());
            })();
          },
          onStopped: () => {
            liveTunnelOrigin = null;
          },
          onStatus: (status) => {
            tunnelStatus = status;
            bb.realtime.publish(WEBHOOK_TUNNEL_CHANNEL, status);
          },
          log: bb.log,
        });
      } finally {
        signal.removeEventListener("abort", stop);
        shutdown.signal.removeEventListener("abort", stop);
      }
    },
  });

  // Daily, in the small hours: a working rhythm is a six-week average, so it
  // cannot move fast enough to be worth asking more often, and the read walks
  // every project's prompt history.
  bb.background.schedule("project-rhythm", "17 4 * * *", async () => {
    if (shutdown.signal.aborted) return;
    await refreshProjectRhythms();
  });

  // Once at startup as well, so a fresh install does not spend its first day
  // with every project unclassified and every weekend snooze literal.
  void (async () => {
    if (shutdown.signal.aborted) return;
    await refreshProjectRhythms();
  })();

  /**
   * Sends each agent whose snooze ran its course a turn to pick the work back
   * up. A wake that is no longer owed is dropped; a send that fails is tried
   * again on the next sweep, a few times at most.
   */
  const sweepAgentWakes = async (): Promise<void> => {
    if (shutdown.signal.aborted) return;
    const now = Date.now();
    const verdicts = new Map<string, "wake" | "wait" | "drop">();
    const wakes = await updateAgentWakes((current) => current);
    for (const wake of wakes) {
      let thread: Awaited<ReturnType<typeof bb.sdk.threads.get>> | null;
      try {
        thread = await bb.sdk.threads.get({ threadId: wake.threadId });
      } catch {
        // Unreachable is not gone: try again on the next sweep.
        thread = null;
        if (readOne(wake.threadId) !== undefined && now < wake.snoozedUntil + 86_400_000) {
          verdicts.set(wake.threadId, "wait");
          continue;
        }
      }
      verdicts.set(
        wake.threadId,
        agentWakeVerdict({
          wake,
          lifecycle: readOne(wake.threadId),
          thread,
          turnPending: pendingSelfSnoozes.has(wake.threadId),
          now,
        }),
      );
    }
    const sent = new Set<string>();
    const failed = new Set<string>();
    for (const wake of wakes) {
      if (verdicts.get(wake.threadId) !== "wake") continue;
      try {
        await unsnoozeThenSend(wake.threadId, async () => {
          await bb.sdk.threads.send({
            threadId: wake.threadId,
            mode: "auto",
            input: [
              {
                type: "text",
                text: agentText.read("self-snooze-wake", {
                  requestedAt: new Date(wake.requestedAt).toISOString(),
                  snoozedUntil: new Date(wake.snoozedUntil).toISOString(),
                }),
                mentions: [],
              },
            ],
          });
        });
        sent.add(wake.threadId);
        bb.log.info(`agent snooze ${wake.threadId} ran out; sent its wake turn`);
      } catch (error) {
        failed.add(wake.threadId);
        bb.log.warn(`agent snooze wake ${wake.threadId} failed: ${String(error)}`);
      }
    }
    if (sent.size > 0) bb.rpc.experimental_invalidate([GTD_TAGS.lifecycle, DECISION_TAGS.queue]);
    await updateAgentWakes((current) =>
      current.flatMap((wake) => {
        // A snooze the agent renewed during the sweep is a new wake.
        const swept = wakes.find((entry) => entry.threadId === wake.threadId);
        if (swept === undefined || swept.snoozedUntil !== wake.snoozedUntil) return [wake];
        const verdict = verdicts.get(wake.threadId);
        if (verdict === "drop" || sent.has(wake.threadId)) return [];
        if (failed.has(wake.threadId)) {
          return wake.failures + 1 >= MAX_AGENT_WAKE_FAILURES
            ? []
            : [{ ...wake, failures: wake.failures + 1 }];
        }
        return [wake];
      }),
    );
  };
  // Every minute: the wake lands within a minute of the time the agent asked.
  bb.background.schedule("agent-wakes", "* * * * *", sweepAgentWakes);

  bb.background.schedule("pr-watch", "0 * * * *", async () => {
    if (shutdown.signal.aborted) return;
    const ghPath = await resolveGhPath(shutdown.signal);
    if (ghPath === null) {
      bb.log.info("snoozed PR watch skipped: GitHub CLI not found on PATH");
      return;
    }

    const gh = createGhRunner(shutdown.signal, ghPath);
    const hint = await readRateLimitHint();
    const now = Date.now();
    const result = await pollSnoozedPullRequests({
      now,
      store: {
        listSnoozed: () =>
          readAll()
            .filter((row) => row.snoozedUntil !== null)
            .map((row) => ({
              threadId: row.threadId,
              snoozedUntil: row.snoozedUntil as number,
            })),
        getWatch: (threadId) => {
          const row = db
            .prepare(
              `SELECT thread_id, pr_url, snapshot_json
                 FROM snoozed_pr_watch
                WHERE thread_id = ?`,
            )
            .get(threadId) as
            | { thread_id: string; pr_url: string; snapshot_json: string | null }
            | undefined;
          if (row === undefined) return undefined;
          return {
            threadId: row.thread_id,
            prUrl: row.pr_url,
            snapshotJson: row.snapshot_json,
          } satisfies StoredPrWatch;
        },
        upsertWatch: (row) => {
          db.prepare(
            `INSERT INTO snoozed_pr_watch
               (thread_id, pr_url, snapshot_json, last_polled_at)
             VALUES (?, ?, ?, ?)
             ON CONFLICT(thread_id) DO UPDATE SET
               pr_url = excluded.pr_url,
               snapshot_json = excluded.snapshot_json,
               last_polled_at = excluded.last_polled_at`,
          ).run(row.threadId, row.prUrl, row.snapshotJson, row.lastPolledAt);
        },
      },
      graphql: (query) => githubGraphql(gh, query),
      resolvePrUrl: async (threadId) => {
        const thread = await bb.sdk.threads.get({ threadId });
        if (thread.environmentId === null) return null;
        // GitHub PR Status owns pull request data since bb 0.47.
        const environmentId = thread.environmentId;
        const result = await bb.sdk.plugins.callRpc({
          pluginId: GITHUB_PR_STATUS_PLUGIN_ID,
          method: "pullRequests",
          input: { keys: [environmentId] },
          outputSchema: githubPrStatusContract.pullRequests.output,
          signal: shutdown.signal,
        });
        const pullRequest = result[environmentId];
        return pullRequest?.outcome === "available" ? pullRequest.pullRequest.url : null;
      },
      wakeThread: async (threadId, snapshot, changes) => {
        await unsnoozeThenSend(threadId, async () => {
          await bb.sdk.threads.send({
            threadId,
            mode: "auto",
            input: [
              {
                type: "text",
                text: formatAgentWakeMessage(snapshot, changes),
                mentions: [],
              },
            ],
          });
        });
      },
      log: bb.log,
      remainingHint: hint.remaining,
      skipUntilMs: hint.skipUntilMs,
    });

    await bb.storage.kv.set(PR_WATCH_RATE_LIMIT_KEY, {
      remaining: result.remaining,
      skipUntilMs: result.skipUntilMs,
    });
  });

  bb.cli.register(
    defineCli({
      name: "decisions",
      summary:
        "Answer what waits for you; find PRs, issues and topics; snooze, shelve and rename threads; coordinators.",
      usageErrorExitCode: 2,
      commands: {
        rename: renameCommand,
        ...decisions.queue.commands,
        ...decisions.next.commands,
        ...decisions.sinceRead.commands,
        ...decisions.search.commands,
        ...decisions.covers.commands,
        ...decisions.topics.commands,
        ...decisions.setup.commands,
        ...decisions.history.commands,
        ...decisions.learned.commands,
        ...decisions.review.commands,
        coordinator: cliCommand({
          summary:
            "Show whether a thread counts as a coordinator and why, and which projects it looks after. Override with --set on|off|auto; list its projects with --projects; start a new one with --start.",
          positionals: [
            {
              name: "threadId",
              description: "Thread to check; defaults to the thread this command runs from.",
            },
          ],
          options: {
            set: {
              type: "string",
              description: "on or off to override the classifier for this thread, auto to clear.",
            },
            start: {
              type: "boolean",
              description:
                "Make this thread its project's coordinator: mark and name it, and set up the hourly check. Safe to repeat.",
            },
            projects: {
              type: "string",
              description:
                "Comma-separated projects this coordinator looks after, added up in its row instead of its own project: bb project ids, project names or GitHub owner/repo. Replaces the list; auto to clear.",
            },
          },
          async run({ positionals, options }, context) {
            const threadId = positionals.threadId ?? context.threadId;
            if (threadId === undefined) {
              throw new PluginCliError("Pass a thread id or run this command from a thread.", {
                code: "missing_thread",
                exitCode: 2,
              });
            }
            if (options.set !== undefined && !["on", "off", "auto"].includes(options.set)) {
              throw new PluginCliError("--set takes on, off or auto.", {
                code: "invalid_override",
                exitCode: 2,
              });
            }
            if (options.start === true && options.set !== undefined) {
              throw new PluginCliError("--start turns the coordinator on; leave out --set.", {
                code: "invalid_override",
                exitCode: 2,
              });
            }
            const projects =
              options.projects === undefined || options.projects.trim() === "auto"
                ? undefined
                : await decisions.parseCoordinatorProjects(options.projects);
            if (projects?.ok === false) {
              throw new PluginCliError(projects.error, { code: "invalid_projects", exitCode: 2 });
            }
            if (options.projects !== undefined) {
              await decisions.setCoordinatorProjects(threadId, projects?.entries ?? null);
            }
            const started =
              options.start === true ? await decisions.setup.startCoordinator(threadId) : undefined;
            const result =
              options.set === undefined
                ? await decisions.explainCoordinator(threadId)
                : await decisions.setCoordinatorOverride(
                    threadId,
                    options.set as "on" | "off" | "auto",
                  );
            const lines = [
              `${result.isCoordinator ? "Coordinator" : "Not a coordinator"}: score ${result.verdict.score} (5 or more counts)${
                result.override ? `, overridden ${result.override}` : ""
              }`,
              ...result.verdict.reasons.map((reason) => `  ${reason}`),
              ...(started === undefined
                ? []
                : [
                    `${started.title}: ${started.reason ?? "checked every hour while there is news"}`,
                  ]),
              ...(options.projects !== undefined && projects === undefined
                ? ["Project list cleared: the row covers the thread's own project."]
                : await decisions.describeCoordinatorProjects(threadId)),
            ];
            return { exitCode: 0, stdout: `${lines.join("\n")}\n` };
          },
        }),
        shelve: shelveCommand,
        snooze: cliCommand({
          summary:
            "Snooze a thread, by default the one this runs from, while it waits on something outside it.",
          positionals: [
            {
              name: "threadId",
              description: "Thread to snooze; defaults to the thread this command runs from.",
            },
          ],
          options: {
            minutes: { type: "string", description: "Wake after this many minutes." },
            until: {
              type: "string",
              description: "Wake at this time, ISO 8601 with an offset.",
            },
            pr: {
              type: "string",
              description: "A pull request URL whose changes wake the thread sooner.",
            },
          },
          async run({ positionals, options }, context) {
            const threadId = positionals.threadId ?? context.threadId;
            if (threadId === undefined) {
              throw new PluginCliError("Pass a thread id or run this command from a thread.", {
                code: "missing_thread",
                exitCode: 2,
              });
            }
            const minutes = options.minutes === undefined ? undefined : Number(options.minutes);
            const parsed = selfSnoozeInputSchema.safeParse({
              ...(minutes === undefined ? {} : { minutes }),
              ...(options.until === undefined ? {} : { until: options.until }),
              ...(options.pr === undefined ? {} : { pullRequestUrl: options.pr }),
            });
            if (!parsed.success) {
              throw new PluginCliError(
                "--minutes takes a whole number from 1 to 43200, and --pr a pull request URL.",
                { code: "invalid_snooze", exitCode: 2 },
              );
            }
            const projectId =
              threadId === context.threadId && context.projectId !== undefined
                ? context.projectId
                : (await bb.sdk.threads.get({ threadId })).projectId;
            const result = await snoozeOwnThread(threadId, projectId, parsed.data);
            if (!result.ok) throw new PluginCliError(result.error, { code: "snooze_refused" });
            // The same roll-up the inbox's Snoozed section counts, so the CLI
            // and the homepage can never disagree. `result.text` is the agent
            // tool's own wording and stays untouched.
            const parked = await decisions.countSnoozed();
            const tally = `${parked} thread${parked === 1 ? "" : "s"} snoozed`;
            return { exitCode: 0, stdout: `${result.text} · ${tally}\n` };
          },
        }),
      },
    }),
  );
}

/**
 * Why `threadId` may not be snoozed, or null when it may. A thread that stays
 * open (lib/long-lived) is refused, and so is one whose origin can't be read:
 * the check fails closed. The app never offers either snooze; this refuses
 * one from the CLI or an older window too. Only the root is checked, since a
 * Captain is never nested under another thread.
 */
async function snoozeRefusal(bb: BbPluginApi, threadId: string): Promise<string | null> {
  try {
    return stayOpenReason(await bb.sdk.threads.get({ threadId }));
  } catch {
    return "Couldn’t check whether this thread stays open, so it wasn’t snoozed";
  }
}
