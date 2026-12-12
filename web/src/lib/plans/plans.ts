import type { SupabaseClient } from "@supabase/supabase-js";

/**
 * Plans (PRD s.18, a pricing hypothesis, not validated). Limits are the proposed starting values.
 * There is no payment code: the platform admin sets a tenant's plan in `tenant_subscriptions`.
 */
export const PLAN_KEYS = ["starter", "growth", "agency", "agency_pro"] as const;
export type PlanKey = (typeof PLAN_KEYS)[number];
export const SUBSCRIPTION_STATUSES = ["trial", "active", "past_due", "cancelled"] as const;
export type SubscriptionStatus = (typeof SUBSCRIPTION_STATUSES)[number];

export type PlanLimits = { ad_accounts: number; ai_tokens_month: number; brain_sources: number; competitor_analyses_month: number };
export type PlanDef = { key: PlanKey; name: string; price_inr_month: number; limits: PlanLimits };

export const PLANS: Record<PlanKey, PlanDef> = {
  starter:    { key: "starter",    name: "Starter",     price_inr_month: 1499,  limits: { ad_accounts: 1,  ai_tokens_month: 200_000,   brain_sources: 25,   competitor_analyses_month: 10 } },
  growth:     { key: "growth",     name: "Growth",      price_inr_month: 3999,  limits: { ad_accounts: 3,  ai_tokens_month: 600_000,   brain_sources: 100,  competitor_analyses_month: 40 } },
  agency:     { key: "agency",     name: "Agency",      price_inr_month: 9999,  limits: { ad_accounts: 10, ai_tokens_month: 2_000_000, brain_sources: 400,  competitor_analyses_month: 150 } },
  agency_pro: { key: "agency_pro", name: "Agency Pro",  price_inr_month: 19999, limits: { ad_accounts: 25, ai_tokens_month: 5_000_000, brain_sources: 1500, competitor_analyses_month: 400 } },
};

export const formatInr = (n: number): string => `₹${Math.round(n).toLocaleString("en-IN")}`;

export type CurrentPlan = PlanDef & { plan: PlanKey; status: SubscriptionStatus; period_end: string | null };

/** The tenant's plan. No row (or an unknown value) means Starter on a trial. A failed read throws. */
export async function getPlan(db: SupabaseClient, tenantId: string): Promise<CurrentPlan> {
  const { data, error } = await db.from("tenant_subscriptions").select("plan, status, period_end").eq("tenant_id", tenantId).maybeSingle();
  if (error) throw new Error("Could not read the plan.");
  const r = data as { plan?: unknown; status?: unknown; period_end?: unknown } | null;
  const key = (PLAN_KEYS as readonly string[]).includes(r?.plan as string) ? (r!.plan as PlanKey) : "starter";
  const status = (SUBSCRIPTION_STATUSES as readonly string[]).includes(r?.status as string) ? (r!.status as SubscriptionStatus) : "trial";
  return { ...PLANS[key], plan: key, status, period_end: typeof r?.period_end === "string" ? r.period_end : null };
}

export type PlanResponse = {
  plan: { key: PlanKey; name: string; price_inr_month: number; status: SubscriptionStatus; period_end: string | null; limits: PlanLimits };
  usage: { ad_accounts: number | null; ai_tokens_month: number | null; brain_sources: number | null; competitor_analyses_month: number | null };
  plans: PlanDef[];
  /** True when plan limits are actually enforced (PLAN_ENFORCEMENT=1). */
  enforcement: boolean;
  /** Always false for now: there is no online payment, so plan changes are made by the platform admin. */
  payments_connected: false;
};
