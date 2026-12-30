import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";

const AUTOMATIONS_PLUGIN = "automations";

/** One that couldn't be read has less, and says so in `problem`. */
const automationRowSchema = z.object({
  automation: z.object({
    id: z.string().optional(),
    name: z.string().nullish(),
    enabled: z.boolean().optional(),
    nextRunAt: z.number().nullish(),
    lastRunAt: z.number().nullish(),
    createdByThreadId: z.string().nullish(),
    execution: z
      .object({ mode: z.string().optional(), targetThreadId: z.string().nullish() })
      .optional(),
    problem: z.string().nullish(),
  }),
  project: z.object({ id: z.string().optional(), name: z.string().nullish() }).optional(),
});
export type AutomationRow = z.output<typeof automationRowSchema>;

const overviewSchema = z.object({ automations: z.array(automationRowSchema) });

/**
 * Reads bb's automations, none without that plugin. The answer has every one there ever
 * was, so those who ask at the same time share it.
 */
export function createAutomationReader(bb: BbPluginApi, signal: AbortSignal) {
  let underWay: Promise<AutomationRow[]> | null = null;
  const read = async () => {
    try {
      const { automations } = await bb.sdk.plugins.callRpc({
        pluginId: AUTOMATIONS_PLUGIN,
        method: "automations_overview",
        input: null,
        outputSchema: overviewSchema,
        signal,
      });
      return automations;
    } catch (error) {
      const { plugins } = await bb.sdk.plugins.list();
      const installed = plugins.some(
        (plugin) => plugin.id === AUTOMATIONS_PLUGIN && plugin.status === "running",
      );
      if (installed) throw error;
      return [];
    }
  };
  return (): Promise<AutomationRow[]> => {
    underWay ??= read().finally(() => {
      underWay = null;
    });
    return underWay;
  };
}
