import type { AdAction, Confidence } from "@/lib/actions/types";
import { marginalCpa } from "@/lib/metrics-lib/formulas";
import { EXPONENTS, resultsAt } from "./forecast";
import type { Baseline, ForecastResult, GrowthConfig, Risk, Strategy } from "./types";

/** Share of the maximum daily spend offered as a test budget. A default per risk setting, not a universal rule. */
export const TEST_SHARE: Record<Risk, number> = { low: 0.05, medium: 0.1, high: 0.15 };
/** One budget unit must be this much cheaper per result than another before moving money between them is suggested. */
export const MEANINGFUL_GAP = 0.25;
const RANK: Record<Confidence, number> = { low: 0, medium: 1, high: 2 };
const money = (n: number) => (n >= 100 ? Math.round(n).toLocaleString("en-US") : n.toFixed(2));
const names = (xs: AdAction[], n = 3) => xs.slice(0, n).map((a) => a.name || a.ad_id);

export type AdviceInput = {
  actions: AdAction[]; baseline: Baseline | null; config: GrowthConfig; forecast: ForecastResult | null;
  /** false when the metrics are older than the platform's freshness limit. */
  dataFresh: boolean;
};

type Unit = { key: string; label: string; spend: number; results: number; cpr: number | null; conf: Confidence; ads: AdAction[] };

/**
 * Budgets live on an ad set (or campaign), not on single ads. Rank by the budget owner and count each ad set once,
 * so two ads in the same ad set never double count the same budget.
 */
export function budgetUnits(actions: AdAction[]): Unit[] {
  const m = new Map<string, Unit>();
  for (const a of actions) {
    if (!(a.recent.spend > 0)) continue;
    const key = a.adset_id ? `adset:${a.adset_id}` : a.campaign_id ? `campaign:${a.campaign_id}` : `ad:${a.ad_id}`;
    const label = a.adset_id ? `ad set ${a.adset_id}` : a.campaign_id ? `campaign ${a.campaign_id}` : `ad ${a.name || a.ad_id}`;
    const u = m.get(key) ?? { key, label, spend: 0, results: 0, cpr: null, conf: "low" as Confidence, ads: [] };
    u.spend += a.recent.spend;
    u.results += a.recent.results;
    u.ads.push(a);
    if (RANK[a.confidence] > RANK[u.conf]) u.conf = a.confidence;
    m.set(key, u);
  }
  return [...m.values()].map((u) => ({ ...u, cpr: u.results > 0 ? u.spend / u.results : null }));
}

/** Advice only. Nothing here changes anything in Meta. */
export function advise(i: AdviceInput): Strategy[] {
  const { actions, baseline, config } = i;
  const live = actions.filter((a) => a.recent.spend > 0);
  const totalSpend = live.reduce((s, a) => s + a.recent.spend, 0);
  const out: Strategy[] = [];

  // Rollback / hold
  const holdWhy: string[] = [];
  if (!i.dataFresh) holdWhy.push("The numbers are older than the freshness limit. Refresh before changing anything.");
  if (!baseline || !baseline.data_ok) holdWhy.push("There is not enough recent data to judge the economics.");
  const risingSpend = live.filter((a) => a.signals.cost_rise).reduce((s, a) => s + a.recent.spend, 0);
  if (totalSpend > 0 && risingSpend / totalSpend >= 0.5) holdWhy.push("Half or more of the spend is going to ads whose cost per result is rising. Hold budget and fix creative first.");
  if (baseline?.data_ok && config.capacity_per_month != null && baseline.daily_results * 30 >= 0.9 * config.capacity_per_month) {
    holdWhy.push("You are already close to what the business can fulfil in a month. More spend would only create leads you cannot serve.");
  }
  const hold: Strategy = holdWhy.length
    ? { id: "hold", title: "Hold and roll back if needed", status: "suggested", detail: "Do not raise budgets right now.", evidence: holdWhy }
    : { id: "hold", title: "Hold and roll back if needed", status: "not_now", detail: "No reason to hold: the data is fresh, costs are not rising across the account and capacity has room.", evidence: [] };

  // Fatigue / saturation
  const tired = live.filter((a) => a.signals.frequency || a.signals.ctr_drop).sort((x, y) => y.recent.spend - x.recent.spend);
  out.push(tired.length
    ? { id: "fatigue", title: "Fatigue and saturation", status: "suggested", detail: `${tired.length} ad${tired.length === 1 ? " shows" : "s show"} high frequency or a falling click rate. Refresh the creative before adding spend to ${tired.length === 1 ? "it" : "them"}.`, evidence: names(tired, 5).map((n, k) => `${n}: ${[tired[k].signals.frequency ? "high frequency" : "", tired[k].signals.ctr_drop ? "CTR falling" : ""].filter(Boolean).join(", ")}`) }
    : { id: "fatigue", title: "Fatigue and saturation", status: "not_now", detail: "No ad shows high frequency or a falling click rate.", evidence: [] });

  // Vertical scaling
  const cands = live.filter((a) => a.verdict === "scale" && a.confidence !== "low").sort((x, y) => (x.recent.cost_per_result ?? Infinity) - (y.recent.cost_per_result ?? Infinity));
  let vertical: Strategy;
  if (cands.length === 0) {
    vertical = { id: "vertical", title: "Vertical scaling (raise budget)", status: "not_now", detail: "No ad is stable with enough results to scale yet.", evidence: [] };
  } else if (!baseline?.data_ok || baseline.cost_per_result === null) {
    vertical = { id: "vertical", title: "Vertical scaling (raise budget)", status: "not_now", detail: "There is no baseline to judge the marginal cost against.", evidence: names(cands) };
  } else {
    const s0 = baseline.daily_spend, r0 = baseline.daily_results;
    const r1 = resultsAt(baseline.cost_per_result, s0, s0 * 1.5, EXPONENTS.expected) ?? r0;
    const m = marginalCpa(s0 * 0.5, r1 - r0);
    const mv = m.ok ? m.value : null;
    const limit = config.target_cpa ?? baseline.value_per_result;
    const evidence = [...names(cands), mv !== null ? `Expected extra cost per extra result for the next step up: about ${money(mv)}.` : "The extra cost per extra result could not be worked out."];
    if (mv === null) vertical = { id: "vertical", title: "Vertical scaling (raise budget)", status: "not_now", detail: "The marginal cost could not be estimated.", evidence };
    else if (limit == null) vertical = { id: "vertical", title: "Vertical scaling (raise budget)", status: "suggested", detail: "Stable ads exist, but there is no target cost or revenue to judge the extra cost against. Raise in small steps and check the cost per result after each step.", evidence };
    else if (mv <= limit) vertical = { id: "vertical", title: "Vertical scaling (raise budget)", status: "suggested", detail: `The extra cost per extra result (about ${money(mv)}) is within your ${config.target_cpa != null ? "target" : "revenue per result"} of ${money(limit)}. Raise budget on the stable ads in steps and measure.`, evidence };
    else vertical = { id: "vertical", title: "Vertical scaling (raise budget)", status: "not_now", detail: `Each extra result would cost about ${money(mv)}, above your ${config.target_cpa != null ? "target" : "revenue per result"} of ${money(limit)}. Raising the budget would lose money at the margin.`, evidence };
  }
  out.unshift(vertical);

  // Horizontal scaling
  const expectedOverMax = i.forecast?.available && i.forecast.scenarios.find((s) => s.key === "expected")?.required_within_max === false;
  const testBudget = config.max_spend * TEST_SHARE[config.risk];
  out.push({
    id: "horizontal", title: "Horizontal scaling (new creative, audience or area)",
    status: config.multiplier >= 5 || vertical.status !== "suggested" || expectedOverMax ? "suggested" : "info",
    detail: `Run new original creative or a new audience as a controlled test instead of only pushing the same ads harder. A test budget of about ${money(testBudget)} per day is a default for your ${config.risk} risk setting, not a universal rule. Log it as an experiment.`,
    evidence: [expectedOverMax ? "The expected case needs more than your maximum spend, so growth has to come from more reach, not just more budget." : `Goal: ${config.multiplier}X.`],
  });

  // Reallocation
  const units = budgetUnits(actions);
  const sorted = [...units].sort((a, b) => (a.cpr ?? Infinity) - (b.cpr ?? Infinity));
  const best = sorted.find((u) => u.cpr !== null && RANK[u.conf] >= RANK.medium);
  const worst = [...units].filter((u) => !best || u.key !== best.key).sort((a, b) => (b.cpr ?? Infinity) - (a.cpr ?? Infinity))[0];
  const realloc = (best && worst && (worst.cpr === null ? worst.spend >= best.cpr! : worst.cpr >= best.cpr! * (1 + MEANINGFUL_GAP)));
  out.push(realloc
    ? {
      id: "reallocation", title: "Reallocate budget", status: "suggested",
      detail: `Move part of the budget from ${worst!.label} to ${best!.label}, then wait for the results to settle before moving more. Each ad set is counted once, so two ads in the same ad set never double count a budget. If the campaign uses one shared campaign budget, move it at campaign level instead.`,
      evidence: [`${best!.label}: ${money(best!.cpr!)} per result on ${money(best!.spend)} spent.`, worst!.cpr === null ? `${worst!.label}: no results on ${money(worst!.spend)} spent.` : `${worst!.label}: ${money(worst!.cpr)} per result on ${money(worst!.spend)} spent.`],
    }
    : { id: "reallocation", title: "Reallocate budget", status: "not_now", detail: "No budget unit is clearly better than the others with enough confidence to justify moving money.", evidence: [] });

  out.push(hold);
  return out;
}
