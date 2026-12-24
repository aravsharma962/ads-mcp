import { accountCostLimit } from "@/lib/actions/target-check";
import type { ActionsData } from "@/lib/actions/data";
import { resultCount, resultLabel } from "@/lib/actions/verdicts";
import type { BusinessType } from "@/lib/metrics";
import { needsMetaCheck, type DecisionRow } from "@/lib/decisions/types";
import type { Recommendation } from "@/lib/recommendations/types";
import type { TodayAd, TodayResponse } from "./types";

/** Shapes the Actions data and the dry-run recommendations for the Today screen. Pure; decides nothing itself. */
export function buildToday(i: {
  type: BusinessType; data: ActionsData; recommendations: Recommendation[];
  open: Pick<DecisionRow, "ad_id" | "status" | "executing_at" | "expires_at">[]; writesEnabled: boolean; demo?: boolean; now?: Date;
}): TodayResponse {
  const { type, data, recommendations } = i;
  const byId = new Map(data.actions.map((a) => [a.ad_id, a]));
  const open = new Map(i.open.map((d) => [d.ad_id, d]));
  let spend = 0, results = 0;
  for (const r of data.recent.rows) { spend += r.spend; results += resultCount(r, type); }
  const ads: TodayAd[] = recommendations.flatMap((r) => {
    const a = byId.get(r.ad_id);
    if (!a || a.recent.spend <= 0) return [];
    const d = open.get(r.ad_id);
    return [{
      ad_id: r.ad_id, name: r.name || r.ad_id, spend: a.recent.spend, results: a.recent.results, cost: a.recent.cost_per_result,
      frequency: a.recent.frequency, action: r.action, change_pct: r.change_pct,
      why: r.action !== "hold" || !r.hold_reason ? r.reasons
        : !a.target && r.hold_reason === "No change needed right now." ? ["No warning signs. Its cost cannot be judged until there is a target."] : [r.hold_reason],
      target: a.target ?? null, ...(a.chats ? { chats: true } : {}), decision: d ? { status: d.status, ...(needsMetaCheck(d, i.now ?? new Date()) ? { check_meta: true } : {}) } : null,
    }];
  });
  return {
    currency: data.currency, result_label: resultLabel(type), window: data.windows.recent,
    limit: accountCostLimit({ type, targets: data.targets, rows: [...data.recent.rows, ...data.previous.rows] }),
    roas_target: type === "ecommerce" ? data.targets.roas?.min ?? null : null,
    totals: { spend, results, cost: results > 0 ? spend / results : null },
    ads, idle_ads: data.actions.length - ads.length, ad_account: data.adAccount, writes_enabled: i.writesEnabled, ...(i.demo ? { demo: true } : {}),
  };
}
