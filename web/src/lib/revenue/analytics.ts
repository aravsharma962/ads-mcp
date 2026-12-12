import { cpa, cpl, roas, type Metric } from "@/lib/metrics-lib/formulas";
import type { EventRow, RankBasis, RevenueResponse, RevenueRow } from "./types";

/** Sales (or qualified leads) needed across the campaigns before a business-outcome ranking is trusted. */
export const MIN_SALES_EVIDENCE = 5;
const HIGH_UNATTRIBUTED_SHARE = 0.2;

const val = (m: Metric): number | null => (m.ok ? m.value : null);
const sameCurrency = (a: string | null, b: string) => !!a && a.toUpperCase() === b.toUpperCase();

type Input = {
  currency: string;
  campaigns: { id: string; name: string; spend: number }[];
  adToCampaign: Map<string, string>;
  events: EventRow[];
  minSales?: number;
};
type Out = Pick<RevenueResponse, "currency" | "basis" | "min_sales" | "totals" | "rows" | "reconcile" | "warnings">;

type Acc = { leads: number; qualified: number; appointments: number; sales: number; revenue: number };
const zero = (): Acc => ({ leads: 0, qualified: 0, appointments: 0, sales: 0, revenue: 0 });
const bump = (a: Acc, e: EventRow, revenue: number) => {
  if (e.event_name === "lead") a.leads++;
  else if (e.event_name === "qualified") a.qualified++;
  else if (e.event_name === "appointment") a.appointments++;
  else a.sales++;
  a.revenue += revenue;
};

/** Rows -> costs. A cost needs spend above zero and at least one outcome, otherwise it is unavailable (null). */
function costs(spend: number, a: Acc) {
  const s = spend > 0 ? spend : null;
  return {
    cpl: val(cpl(s, a.leads)), cost_per_qualified_lead: val(cpa(s, a.qualified)),
    cost_per_sale: val(cpa(s, a.sales)), roas: val(roas(a.revenue > 0 ? a.revenue : null, s)),
  };
}

/**
 * Ranks campaigns by the strongest evidence available (PRD s.13): verified sales first, then qualified leads, then raw CPL.
 * `minSales` is the evidence needed (across all rows) before sales or qualified leads are used.
 */
export function rankRows(rows: RevenueRow[], minSales = MIN_SALES_EVIDENCE): { basis: RankBasis; rows: RevenueRow[] } {
  const sum = (k: "sales" | "qualified") => rows.reduce((t, r) => t + r[k], 0);
  let basis: RankBasis = "none";
  let key: "cost_per_sale" | "cost_per_qualified_lead" | "cost_per_lead" | null = null;
  const pick = (c: "cost_per_sale" | "cost_per_qualified_lead" | "cpl") => rows.some((r) => r[c] !== null);
  if (sum("sales") >= minSales && pick("cost_per_sale")) { basis = "cost_per_sale"; key = "cost_per_sale"; }
  else if (sum("qualified") >= minSales && pick("cost_per_qualified_lead")) { basis = "cost_per_qualified_lead"; key = "cost_per_qualified_lead"; }
  else if (pick("cpl")) { basis = "cost_per_lead"; key = "cost_per_lead"; }

  const costOf = (r: RevenueRow): number | null => (key === "cost_per_sale" ? r.cost_per_sale : key === "cost_per_qualified_lead" ? r.cost_per_qualified_lead : key === "cost_per_lead" ? r.cpl : null);
  const withCost = rows.filter((r) => costOf(r) !== null).sort((x, y) => costOf(x)! - costOf(y)! || (y.roas ?? -1) - (x.roas ?? -1) || y.spend - x.spend);
  const without = rows.filter((r) => costOf(r) === null).sort((x, y) => y.spend - x.spend);
  return { basis, rows: [...withCost.map((r, i) => ({ ...r, rank: i + 1 })), ...without.map((r) => ({ ...r, rank: null }))] };
}

export function computeRevenue(input: Input): Out {
  const { currency, campaigns, adToCampaign, events } = input;
  const minSales = input.minSales ?? MIN_SALES_EVIDENCE;
  const campaignIds = new Set(campaigns.map((c) => c.id));
  const perCampaign = new Map<string, Acc>(campaigns.map((c) => [c.id, zero()]));
  const all = zero();
  const unattributed = zero();
  let attributed = 0, unattributedCount = 0, currencyLeftOut = 0;

  for (const e of events) {
    // Only a sale carries money. An appointment's quoted value must never be added on top of the sale that follows it.
    const hasMoney = e.event_name === "sale" && e.revenue !== null && Number.isFinite(e.revenue);
    let money = 0;
    if (hasMoney) {
      if (sameCurrency(e.currency, currency)) money = e.revenue as number;
      else currencyLeftOut++;
    }
    const fromAd = e.ad_id ? adToCampaign.get(e.ad_id) : undefined;
    const target = fromAd && campaignIds.has(fromAd) ? fromAd : !e.ad_id && e.campaign_id && campaignIds.has(e.campaign_id) ? e.campaign_id : null;
    bump(all, e, money);
    if (target) { bump(perCampaign.get(target)!, e, money); attributed++; }
    else { bump(unattributed, e, money); unattributedCount++; }
  }

  const rows0: RevenueRow[] = campaigns.map((c) => {
    const a = perCampaign.get(c.id)!;
    return { campaign_id: c.id, name: c.name, spend: c.spend, ...a, ...costs(c.spend, a), rank: null };
  });
  const ranked = rankRows(rows0, minSales);

  const totalSpend = campaigns.reduce((t, c) => t + c.spend, 0);
  const total = events.length;
  const share = total > 0 ? unattributedCount / total : null;

  const warnings: string[] = [];
  if (currencyLeftOut > 0) warnings.push(`${currencyLeftOut} ${currencyLeftOut === 1 ? "event has" : "events have"} a currency different from the account (${currency}) and ${currencyLeftOut === 1 ? "is" : "are"} left out of revenue. Their counts are still included.`);
  if (share !== null && share > HIGH_UNATTRIBUTED_SHARE) warnings.push(`${unattributedCount} of ${total} events could not be matched to an ad. Ask ENTYLO to send the ad id with every event.`);
  const sales = rows0.reduce((t, r) => t + r.sales, 0);
  if (ranked.basis === "none" && total > 0) warnings.push("No campaign has a cost yet. Rankings start once events are matched to ads that have spend.");
  else if (ranked.basis !== "cost_per_sale" && total > 0) warnings.push(`Only ${sales} matched ${sales === 1 ? "sale" : "sales"} so far (${minSales} needed), so campaigns are ranked by ${ranked.basis === "cost_per_qualified_lead" ? "cost per qualified lead" : "cost per lead"} instead of cost per sale.`);

  return {
    currency, basis: ranked.basis, min_sales: minSales, rows: ranked.rows, warnings,
    totals: { spend: totalSpend, ...all, ...costs(totalSpend, all) },
    reconcile: {
      total_events: total, attributed_events: attributed, unattributed_events: unattributedCount,
      unattributed_revenue: unattributed.revenue, unattributed_share: share,
    },
  };
}
