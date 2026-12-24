import { hasBand, type BusinessType, type Targets } from "@/lib/metrics";
import type { PerfRow } from "@/lib/performance";
import type { PeriodStats, TargetCheck } from "./types";

/**
 * The target rules, in one place.
 * An ad can miss its first result by chance: at 2x the target about 1 good ad in 7 still has none, at 3x about 1 in 20.
 * So 2x is a warning and 3x is a pause suggestion.
 */
export const WARN_MULTIPLE = 2;
export const PAUSE_MULTIPLE = 3;
/** With results, pause only when clearly over the target and there are enough results to trust the average. */
export const OVER_MULTIPLE = 1.5;
export const MIN_RESULTS_TO_JUDGE = 8;

const pos = (n: unknown): n is number => typeof n === "number" && Number.isFinite(n) && n > 0;

/**
 * The most one result may cost. Lead and signup clients: the CPL target.
 * E-commerce: average sale value / minimum ROAS, because an ad with no sales has no ROAS to compare.
 * null when no target is set or the sale value is unknown.
 */
export function accountCostLimit(i: { type: BusinessType; targets: Targets; rows: PerfRow[] }): number | null {
  if (i.type !== "ecommerce") return pos(i.targets.cpl?.max) ? i.targets.cpl!.max : null;
  const band = i.targets.roas;
  if (!hasBand(band) || !pos(band?.min)) return null;
  let revenue = 0, sales = 0;
  for (const r of i.rows) {
    // rates.roas follows the client's own ROAS source (Meta or tracking), so revenue is taken from it.
    if (pos(r.rates.roas) && pos(r.purchases)) { revenue += r.rates.roas * r.spend; sales += r.purchases; }
  }
  return sales > 0 && revenue > 0 ? revenue / sales / band!.min! : null;
}

export function checkCost(i: { limit: number; recent: PeriodStats; previous: PeriodStats; anyResults: boolean }): TargetCheck {
  const { limit, recent, previous } = i;
  const make = (state: TargetCheck["state"], o: Partial<TargetCheck> = {}): TargetCheck =>
    ({ state, limit, cost: recent.cost_per_result, ratio: recent.cost_per_result === null ? null : recent.cost_per_result / limit, spend: recent.spend, results: recent.results, ...o });
  if (recent.results > 0 && recent.cost_per_result !== null) {
    const ratio = recent.cost_per_result / limit;
    if (ratio <= 1) return make("on_target");
    if (ratio < OVER_MULTIPLE) return make("over");
    return make(recent.results >= MIN_RESULTS_TO_JUDGE ? "over_far" : "over_unsure");
  }
  // A slow spender may need both windows to reach the limit, but only if the earlier one had no result either.
  const spend = recent.spend + (previous.results === 0 ? previous.spend : 0);
  if (!i.anyResults) return make(spend >= limit * WARN_MULTIPLE ? "no_tracking" : "waiting", { spend });
  if (spend >= limit * PAUSE_MULTIPLE) return make("wasted", { spend });
  return make(spend >= limit * WARN_MULTIPLE ? "warning" : "waiting", { spend });
}
