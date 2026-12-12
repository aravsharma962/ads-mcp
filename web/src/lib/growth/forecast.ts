import { cpa, marginalCpa, roas as roasOf } from "@/lib/metrics-lib/formulas";
import type { Baseline, CurvePoint, Feasibility, ForecastResult, GrowthConfig, Scenario, ScenarioKey } from "./types";

/**
 * Cost per result RISES with spend: cpr(s) = cpr0 * (s / s0)^e.
 * e is the "cost elasticity". Assumptions (not facts; every scenario says so):
 *   conservative 0.40: costs climb fast as the audience saturates.
 *   expected     0.22: matches the PRD example (3,000/day at 300 per lead -> 30,000/day at about 500 per lead).
 *   optimistic   0.10: costs climb slowly (broad audience, fresh creative).
 * Results at spend s are s / cpr(s), which never decreases when spend grows because e < 1.
 */
export const EXPONENTS: Record<ScenarioKey, number> = { conservative: 0.4, expected: 0.22, optimistic: 0.1 };
const LABELS: Record<ScenarioKey, string> = { conservative: "Conservative", expected: "Expected", optimistic: "Optimistic" };

export const ATTRIBUTION_NOTE = "Results show up late: leads and sales can be credited to Meta up to several days after the spend. Judge each change only after the attribution window has passed.";
export const DISCLAIMER = "These are scenarios built from your own recent numbers and stated assumptions. They are not promises. Real results depend on creative, audience, season, competition and your sales process.";

const MULTIPLES = [1, 1.5, 2, 3, 5, 10, 20];
const finite = (n: unknown): n is number => typeof n === "number" && Number.isFinite(n);

/** Average cost per result at daily spend s. null for bad input (never NaN or Infinity). */
export function costPerResultAt(cpr0: number, s0: number, s: number, e: number): number | null {
  if (![cpr0, s0, s, e].every(finite) || cpr0 <= 0 || s0 <= 0 || s <= 0) return null;
  const v = cpr0 * Math.pow(s / s0, e);
  return Number.isFinite(v) && v > 0 ? v : null;
}

/** Results per day at daily spend s. 0 for zero spend, null for bad input. */
export function resultsAt(cpr0: number, s0: number, s: number, e: number): number | null {
  if (finite(s) && s === 0) return 0;
  const c = costPerResultAt(cpr0, s0, s, e);
  return c === null ? null : s / c;
}

/** Daily spend needed to reach `targetResults` per day. null when it cannot be solved. */
export function requiredSpend(cpr0: number, s0: number, targetResults: number, e: number): number | null {
  if (![cpr0, s0, targetResults, e].every(finite) || cpr0 <= 0 || s0 <= 0 || targetResults <= 0 || e < 0 || e >= 1) return null;
  const v = Math.pow((targetResults * cpr0) / Math.pow(s0, e), 1 / (1 - e));
  return Number.isFinite(v) && v > 0 ? v : null;
}

/** Baseline from real totals over `windowDays` days. data_ok is false when there is no spend or no results. */
export function buildBaseline(i: { spend: number; results: number; revenue: number; windowDays: number; currency: string }): Baseline {
  const days = Math.max(1, Math.round(i.windowDays));
  const spend = finite(i.spend) && i.spend > 0 ? i.spend : 0;
  const results = finite(i.results) && i.results > 0 ? i.results : 0;
  const revenue = finite(i.revenue) && i.revenue > 0 ? i.revenue : 0;
  const c = cpa(spend, results);
  const base: Baseline = {
    window_days: days, currency: i.currency, daily_spend: spend / days, daily_results: results / days,
    cost_per_result: c.ok ? c.value : null, value_per_result: results > 0 && revenue > 0 ? revenue / results : null, data_ok: spend > 0 && results > 0,
  };
  if (!base.data_ok) base.reason = spend <= 0 ? "No spend in the recent period, so there is nothing to build a forecast from." : "No results in the recent period, so the cost per result is unknown.";
  return base;
}

function curveFor(b: Baseline & { cost_per_result: number }, maxSpend: number, e: number): CurvePoint[] {
  const spends = new Set<number>([b.daily_spend]);
  for (const m of MULTIPLES) if (b.daily_spend * m <= maxSpend) spends.add(b.daily_spend * m);
  spends.add(maxSpend);
  return [...spends].sort((a, c) => a - c).flatMap((s) => {
    const r = resultsAt(b.cost_per_result, b.daily_spend, s, e);
    const c = costPerResultAt(b.cost_per_result, b.daily_spend, s, e);
    return r === null || c === null ? [] : [{ spend: s, results: r, cost_per_result: c }];
  });
}

export function forecast(baseline: Baseline | null, config: GrowthConfig): ForecastResult {
  if (!baseline || !baseline.data_ok || baseline.cost_per_result === null || baseline.daily_spend <= 0 || baseline.daily_results <= 0) {
    return { available: false, reason: baseline?.reason ?? "There is not enough recent data to build a forecast." };
  }
  const b = baseline as Baseline & { cost_per_result: number };
  const targetDaily = b.daily_results * config.multiplier;
  const scenarios: Scenario[] = (Object.keys(EXPONENTS) as ScenarioKey[]).map((key) => {
    const e = EXPONENTS[key];
    const req = requiredSpend(b.cost_per_result, b.daily_spend, targetDaily, e);
    const cprReq = req === null ? null : costPerResultAt(b.cost_per_result, b.daily_spend, req, e);
    const resReq = req === null ? null : resultsAt(b.cost_per_result, b.daily_spend, req, e);
    const mReq = req !== null && resReq !== null ? marginalCpa(req - b.daily_spend, resReq - b.daily_results) : null;
    const rMax = resultsAt(b.cost_per_result, b.daily_spend, config.max_spend, e) ?? 0;
    const cMax = costPerResultAt(b.cost_per_result, b.daily_spend, config.max_spend, e) ?? b.cost_per_result;
    const mMax = marginalCpa(config.max_spend - b.daily_spend, rMax - b.daily_results);
    const revenue = b.value_per_result !== null ? rMax * b.value_per_result : null;
    const roasMax = revenue !== null ? roasOf(revenue, config.max_spend) : null;
    return {
      key, label: LABELS[key], exponent: e,
      assumptions: [
        `Cost per result rises with spend (elasticity ${e}).`,
        `Starting point: ${b.daily_spend.toFixed(2)} per day at ${b.cost_per_result.toFixed(2)} per result, from the last ${b.window_days} days.`,
        "Creative quality, audience size and your sales process stay about the same.",
      ],
      uncertainty: key === "conservative" ? "Likely if the audience is small or the creative is already tiring."
        : key === "expected" ? "A middle case. The real elasticity is unknown until spend is raised and measured."
        : "Needs broad targeting and fresh creative. Treat it as the best case, not the plan.",
      required_daily_spend: req,
      required_within_max: req === null ? null : req <= config.max_spend,
      cost_per_result_at_required: cprReq,
      marginal_cpa_at_required: mReq && mReq.ok ? mReq.value : null,
      at_max: {
        spend: config.max_spend, results: rMax, cost_per_result: cMax, marginal_cpa: mMax.ok ? mMax.value : null,
        revenue, roas: roasMax && roasMax.ok ? roasMax.value : null, reaches_goal: rMax >= targetDaily,
      },
      curve: curveFor(b, config.max_spend, e),
    };
  });
  return {
    available: true,
    target: { multiplier: config.multiplier, daily_results: targetDaily, monthly_results: targetDaily * 30 },
    scenarios, attribution_note: ATTRIBUTION_NOTE, disclaimer: DISCLAIMER,
  };
}

const money = (n: number) => (n >= 100 ? Math.round(n).toLocaleString("en-US") : n.toFixed(2));

function scenarioFailures(s: Scenario, config: GrowthConfig, b: Baseline): { fails: string[]; unchecked: string[] } {
  const fails: string[] = [];
  const unchecked: string[] = [];
  if (s.required_daily_spend === null) unchecked.push(`${s.label}: the required spend could not be worked out.`);
  else if (!s.required_within_max) fails.push(`${s.label}: needs about ${money(s.required_daily_spend)} per day, above your maximum of ${money(config.max_spend)}.`);
  const cprReq = s.cost_per_result_at_required;
  if (config.target_cpa != null && cprReq !== null && cprReq > config.target_cpa) {
    fails.push(`${s.label}: average cost per result would be about ${money(cprReq)}, above your target of ${money(config.target_cpa)}.`);
  }
  if (config.min_roas != null) {
    if (b.value_per_result === null) unchecked.push("ROAS cannot be checked because there is no revenue data yet.");
    else if (cprReq !== null) {
      const r = roasOf(b.value_per_result, cprReq);
      if (r.ok && r.value < config.min_roas) fails.push(`${s.label}: ROAS would be about ${r.value.toFixed(2)}x, below your minimum of ${config.min_roas}x.`);
    }
  }
  return { fails, unchecked };
}

/** yes: the goal fits your limits even when costs rise fast. no: it does not fit even in the best case. unknown: depends on how costs react. */
export function checkFeasibility(baseline: Baseline | null, config: GrowthConfig, fc: ForecastResult): Feasibility {
  if (!fc.available) return { achievable: "unknown", reasons: [fc.reason] };
  if (config.objective === "profit") return { achievable: "unknown", reasons: ["A profit goal needs a reliable margin, which is not set up yet. Use a target cost per result or minimum ROAS instead."] };
  const b = baseline as Baseline;
  if (config.capacity_per_month != null && fc.target.monthly_results > config.capacity_per_month) {
    return { achievable: "no", reasons: [`The goal means about ${Math.round(fc.target.monthly_results).toLocaleString("en-US")} results a month, but your capacity is ${Math.round(config.capacity_per_month).toLocaleString("en-US")}. Raise capacity or lower the goal.`] };
  }
  const by = Object.fromEntries(fc.scenarios.map((s) => [s.key, scenarioFailures(s, config, b)])) as Record<ScenarioKey, ReturnType<typeof scenarioFailures>>;
  const unchecked = [...new Set(Object.values(by).flatMap((x) => x.unchecked))];
  if (by.optimistic.fails.length > 0) return { achievable: "no", reasons: ["Even in the best case this goal does not fit your limits.", ...by.optimistic.fails] };
  if (by.conservative.fails.length === 0 && unchecked.length === 0) {
    return { achievable: "yes", reasons: ["The goal fits your limits even if costs rise quickly. This is a forecast, not a guarantee."] };
  }
  return { achievable: "unknown", reasons: ["It depends on how fast costs rise when spend goes up.", ...by.conservative.fails, ...unchecked] };
}
