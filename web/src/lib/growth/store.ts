import type { SupabaseClient } from "@supabase/supabase-js";
import type { Baseline, GrowthConfig, GrowthGoalRow } from "./types";

type Db = SupabaseClient;
type Raw = Record<string, any>;
const COLS = "id, version, multiplier, objective, horizon_days, baseline, max_spend, target_cpa, min_roas, risk, capacity_per_month, created_at";
const isUnique = (e: { code?: string; message?: string } | null) => !!e && (e.code === "23505" || /duplicate key|unique/i.test(e.message ?? ""));
const numOrNull = (v: unknown) => (v === null || v === undefined ? null : Number(v));

function toRow(r: Raw): GrowthGoalRow {
  return {
    id: r.id, version: r.version, multiplier: r.multiplier, objective: r.objective, horizon_days: r.horizon_days,
    baseline: (r.baseline ?? {}) as Baseline, max_spend: Number(r.max_spend), target_cpa: numOrNull(r.target_cpa), min_roas: numOrNull(r.min_roas),
    risk: r.risk, capacity_per_month: numOrNull(r.capacity_per_month), created_at: r.created_at,
  };
}

export async function loadLatestGoal(db: Db, clientId: string): Promise<{ goal: GrowthGoalRow | null; versions: number }> {
  const { data } = await db.from("growth_goals").select(COLS).eq("client_id", clientId).order("version", { ascending: false }).limit(1);
  const row = ((data ?? []) as Raw[])[0];
  return { goal: row ? toRow(row) : null, versions: row ? Number(row.version) : 0 };
}

/** Appends a new version. Goals are never edited, so history is the audit trail. Service role only, after the role check. */
export async function saveGoal(
  svc: Db, i: { tenantId: string; clientId: string; userId: string | null; config: GrowthConfig; baseline: Baseline },
): Promise<{ ok: true; goal: GrowthGoalRow } | { ok: false; status: number; error: string }> {
  for (let attempt = 0; attempt < 3; attempt++) {
    const { versions } = await loadLatestGoal(svc, i.clientId);
    const { data, error } = await svc.from("growth_goals").insert({
      tenant_id: i.tenantId, client_id: i.clientId, version: versions + 1, created_by: i.userId,
      multiplier: i.config.multiplier, objective: i.config.objective, horizon_days: i.config.horizon_days, baseline: i.baseline,
      max_spend: i.config.max_spend, target_cpa: i.config.target_cpa ?? null, min_roas: i.config.min_roas ?? null,
      risk: i.config.risk, capacity_per_month: i.config.capacity_per_month ?? null,
    }).select(COLS).single();
    if (isUnique(error)) continue;   // someone saved at the same moment: take the next version number
    if (error || !data) return { ok: false, status: 502, error: "Could not save the goal. Try again in a moment." };
    return { ok: true, goal: toRow(data as Raw) };
  }
  return { ok: false, status: 409, error: "The goal was changed at the same time. Reload and try again." };
}
