/** Autopilot contract (shared by backend and UI). Pure types, defaults and the PUT body schema. */
import { z } from "zod";

export const AUTOPILOT_MODES = ["off", "dry_run", "live"] as const;
export type AutopilotMode = (typeof AUTOPILOT_MODES)[number];

export type AutopilotSettings = { mode: AutopilotMode; max_pauses_per_run: number; max_pauses_per_day: number };
export const DEFAULT_AUTOPILOT: AutopilotSettings = { mode: "off", max_pauses_per_run: 3, max_pauses_per_day: 5 };

export const DECISIONS = ["would_pause", "paused", "skipped", "error", "cap_reached"] as const;
export type Decision = (typeof DECISIONS)[number];

export type AutopilotRun = {
  id: string; created_at: string; mode: AutopilotMode; ad_id: string; ad_name: string | null; decision: Decision; detail: string | null;
};

/** GET /api/clients/:id/autopilot */
export type AutopilotResponse = { settings: AutopilotSettings; runs: AutopilotRun[]; platform_enabled: boolean; writes_enabled: boolean };

/** PUT body. Going live needs confirm_live: true. */
export const AutopilotBody = z.object({
  mode: z.enum(AUTOPILOT_MODES),
  max_pauses_per_run: z.number().int().min(1).max(10),
  max_pauses_per_day: z.number().int().min(1).max(20),
  confirm_live: z.boolean().optional(),
}).refine((v) => v.mode !== "live" || v.confirm_live === true, { message: "Confirm that you want live mode.", path: ["confirm_live"] })
  .refine((v) => v.max_pauses_per_day >= v.max_pauses_per_run, { message: "Daily limit must be at least the per-run limit.", path: ["max_pauses_per_day"] });

/** What one cron run did, summed over clients. */
export type AutopilotSummary = { enabled: boolean; clients: number; paused: number; would_pause: number; errors: number };
