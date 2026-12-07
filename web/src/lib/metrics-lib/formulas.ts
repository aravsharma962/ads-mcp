/**
 * Pure metric formulas (PRD s.12).
 *
 * Units are the caller's responsibility: pass all money values in the SAME unit
 * (all minor units, or all major units) and the same currency. These functions
 * never convert currencies and never guess a missing value.
 *
 * Every function returns Metric: { ok: true, value } or { ok: false, reason: "unavailable" }.
 * "unavailable" is returned for a zero, negative, NaN, Infinity, null or undefined denominator
 * (or any non-finite input), never 0 or Infinity.
 */
export type Metric = { ok: true; value: number } | { ok: false; reason: "unavailable" };

const UNAVAILABLE: Metric = { ok: false, reason: "unavailable" };

const finite = (n: unknown): n is number => typeof n === "number" && Number.isFinite(n);
const positive = (n: unknown): n is number => finite(n) && n > 0;

function ratio(numerator: unknown, denominator: unknown): Metric {
  if (!finite(numerator) || numerator < 0 || !positive(denominator)) return UNAVAILABLE;
  const v = numerator / denominator;
  return Number.isFinite(v) ? { ok: true, value: v } : UNAVAILABLE;
}

/** Cost per lead = spend / leads. */
export const cpl = (spend: number | null | undefined, leads: number | null | undefined): Metric => ratio(spend, leads);

/** Cost per acquisition = spend / conversions. */
export const cpa = (spend: number | null | undefined, conversions: number | null | undefined): Metric =>
  ratio(spend, conversions);

/** Return on ad spend = attributed revenue / spend. */
export const roas = (revenue: number | null | undefined, spend: number | null | undefined): Metric =>
  ratio(revenue, spend);

/**
 * Marginal CPA = incremental spend / incremental conversions.
 * Only meaningful when both deltas are estimable and incremental conversions are positive.
 */
export const marginalCpa = (
  incrementalSpend: number | null | undefined,
  incrementalConversions: number | null | undefined,
): Metric => ratio(incrementalSpend, incrementalConversions);

/**
 * Contribution profit = revenue * margin - cost.
 * `margin` is a fraction in (0, 1] (e.g. 0.4 for 40%). If margin is missing or invalid the
 * result is unavailable: no profit claim without reliable margin data. Profit may be negative.
 */
export function contributionProfit(
  revenue: number | null | undefined,
  cost: number | null | undefined,
  margin?: number | null,
): Metric {
  if (!finite(revenue) || revenue < 0 || !finite(cost) || cost < 0) return UNAVAILABLE;
  if (!finite(margin) || margin <= 0 || margin > 1) return UNAVAILABLE;
  const v = revenue * margin - cost;
  return Number.isFinite(v) ? { ok: true, value: v } : UNAVAILABLE;
}

/** Leads obtainable from a budget at a given CPL (helper for forecasts; unavailable if CPL invalid). */
export function leadsForBudget(budget: number | null | undefined, cplValue: number | null | undefined): Metric {
  return ratio(budget, cplValue);
}
