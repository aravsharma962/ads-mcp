import { z } from "zod";

/** Growth engine contract. Money is in the client's currency, major units. Spend limits are PER DAY. */
export const MULTIPLIERS = [2, 5, 10, 20] as const;
export const OBJECTIVES = ["qualified_leads", "sales", "revenue", "profit"] as const;
export type Objective = (typeof OBJECTIVES)[number];
export const RISKS = ["low", "medium", "high"] as const;
export type Risk = (typeof RISKS)[number];

const money = z.number().positive().finite().max(1_000_000_000);

/** Body of PUT /growth. Unknown keys are rejected (strict), so nothing like tenant_id can sneak in. */
export const GrowthConfigSchema = z.object({
  multiplier: z.union([z.literal(2), z.literal(5), z.literal(10), z.literal(20)]),
  objective: z.enum(OBJECTIVES),
  horizon_days: z.number().int().min(7).max(365),
  /** Maximum spend per day the client agrees to. */
  max_spend: money,
  target_cpa: money.nullable().optional(),
  min_roas: money.nullable().optional(),
  risk: z.enum(RISKS),
  /** How many results (leads or sales) the business can fulfil per month. */
  capacity_per_month: money.nullable().optional(),
}).strict();
export type GrowthConfig = z.infer<typeof GrowthConfigSchema>;

export type Baseline = {
  window_days: number;
  currency: string;
  daily_spend: number;
  daily_results: number;
  cost_per_result: number | null;
  /** Revenue per result (order value). null when no revenue data exists. */
  value_per_result: number | null;
  data_ok: boolean;
  reason?: string;
};

export type GrowthGoalRow = GrowthConfig & {
  id: string; version: number; baseline: Baseline | Record<string, never>; created_at: string;
};

export const SCENARIO_KEYS = ["conservative", "expected", "optimistic"] as const;
export type ScenarioKey = (typeof SCENARIO_KEYS)[number];

export type CurvePoint = { spend: number; results: number; cost_per_result: number };
export type Scenario = {
  key: ScenarioKey;
  label: string;
  exponent: number;
  assumptions: string[];
  uncertainty: string;
  required_daily_spend: number | null;
  required_within_max: boolean | null;
  cost_per_result_at_required: number | null;
  marginal_cpa_at_required: number | null;
  at_max: { spend: number; results: number; cost_per_result: number; marginal_cpa: number | null; revenue: number | null; roas: number | null; reaches_goal: boolean };
  curve: CurvePoint[];
};

export type ForecastResult =
  | { available: false; reason: string }
  | {
    available: true;
    target: { multiplier: number; daily_results: number; monthly_results: number };
    scenarios: Scenario[];
    attribution_note: string;
    disclaimer: string;
  };

export type Feasibility = { achievable: "yes" | "no" | "unknown"; reasons: string[] };

export type StrategyId = "vertical" | "horizontal" | "reallocation" | "fatigue" | "hold";
export type Strategy = {
  id: StrategyId;
  title: string;
  status: "suggested" | "not_now" | "info";
  detail: string;
  evidence: string[];
};

export type GrowthResponse = { goal: GrowthGoalRow | null; versions: number; can_edit: boolean };
export type GrowthForecastResponse = {
  goal: GrowthGoalRow | null;
  baseline: Baseline | null;
  forecast: ForecastResult | null;
  feasibility: Feasibility | null;
  strategies: Strategy[];
  currency: string;
  ad_account: boolean;
  limits: string[];
};
