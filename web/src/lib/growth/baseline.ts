import { resultCount } from "@/lib/actions/verdicts";
import type { PerfRow } from "@/lib/performance";
import type { BusinessType } from "@/lib/metrics";
import { buildBaseline } from "./forecast";
import type { Baseline } from "./types";

type DataLike = {
  currency: string; adAccount: boolean; rules: { window_days: number };
  recent: { totals: { spend: number; purchase_value: number; tracked_value: number } };
};

/** Baseline from the recent window's real totals. Never invents numbers: no ad account means an unusable baseline with a reason. */
export function baselineFromData(d: DataLike, type: BusinessType): Baseline {
  if (!d.adAccount) {
    return { window_days: Math.max(1, Math.round(d.rules.window_days)), currency: d.currency, daily_spend: 0, daily_results: 0, cost_per_result: null, value_per_result: null, data_ok: false, reason: "Connect an ad account to build a forecast." };
  }
  const t = d.recent.totals;
  return buildBaseline({
    spend: t.spend, results: resultCount(t as unknown as PerfRow, type),
    revenue: t.purchase_value > 0 ? t.purchase_value : t.tracked_value, windowDays: d.rules.window_days, currency: d.currency,
  });
}
