import { accountCostLimit } from "@/lib/actions/target-check";
import { resultLabel } from "@/lib/actions/verdicts";
import type { BusinessType, Targets } from "@/lib/metrics";
import type { PerfRow } from "@/lib/performance";
import type { GoogleCampaignRow, GoogleResults, GoogleTermRow, Side } from "./types";

const num = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) && v > 0 ? v : 0);
const text = (v: unknown, max: number): string => (typeof v === "string" ? v.replace(/[\u0000-\u001f\u007f]+/g, " ").trim().slice(0, max) : "");
const rec = (v: unknown): Record<string, unknown> => (v && typeof v === "object" ? (v as Record<string, unknown>) : {});

/** Rows from the hub, checked field by field. */
export const readCampaigns = (rows: unknown): GoogleCampaignRow[] => (Array.isArray(rows) ? rows : []).map(rec).map((r) => ({
  id: text(r.id, 40), name: text(r.name, 200) || "Campaign without a name", status: text(r.status, 40), type: text(r.type, 60),
  spend: num(r.spend), impressions: num(r.impressions), clicks: num(r.clicks), conversions: num(r.conversions), conversion_value: num(r.conversion_value),
}));
export const readTerms = (rows: unknown): GoogleTermRow[] => (Array.isArray(rows) ? rows : []).map(rec).map((r) => ({
  name: text(r.name, 300), campaigns: (Array.isArray(r.campaigns) ? r.campaigns : []).map((c) => text(c, 200)).filter(Boolean), excluded: r.excluded === true,
  spend: num(r.spend), clicks: num(r.clicks), conversions: num(r.conversions),
})).filter((t) => t.name);

export const side = (spend: number, results: number): Side => ({ spend, results, cost: results > 0 ? spend / results : null });

/** The same search can come from two accounts of one client. */
function joinTerms(terms: GoogleTermRow[]): GoogleTermRow[] {
  const by = new Map<string, GoogleTermRow>();
  for (const t of terms) {
    const h = by.get(t.name);
    if (!h) { by.set(t.name, { ...t }); continue; }
    h.spend += t.spend; h.clicks += t.clicks; h.conversions += t.conversions; h.excluded = h.excluded && t.excluded;
    h.campaigns = [...new Set([...h.campaigns, ...t.campaigns])];
  }
  return [...by.values()];
}

export const MAX_WASTED = 100;

export function buildGoogle(i: {
  type: BusinessType; targets: Targets; currency: string; range: { from: string; to: string }; campaigns: GoogleCampaignRow[]; terms: GoogleTermRow[];
  meta: Side | null; metaFailed: boolean; cutOff: boolean; demo?: boolean;
}): GoogleResults {
  let spend = 0, results = 0, clicks = 0, value = 0;
  for (const c of i.campaigns) { spend += c.spend; results += c.conversions; clicks += c.clicks; value += c.conversion_value; }
  // The same rule as on Today. A shop's limit needs an average sale value, which here comes from Google's own numbers.
  const limit = accountCostLimit({ type: i.type, targets: i.targets, rows: [{ spend, purchases: results, rates: { roas: spend > 0 ? value / spend : null } } as unknown as PerfRow] });
  const wasted = limit === null ? null : joinTerms(i.terms).filter((t) => !t.excluded && t.conversions === 0 && t.spend > limit).sort((a, b) => b.spend - a.spend);
  return {
    currency: i.currency, result_label: resultLabel(i.type), range: i.range, limit, roas_target: i.type === "ecommerce" ? i.targets.roas?.min ?? null : null,
    google: { ...side(spend, results), clicks }, meta: i.meta, meta_failed: i.metaFailed,
    campaigns: [...i.campaigns].sort((a, b) => b.spend - a.spend)
      .map((c) => ({ id: c.id, name: c.name, type: c.type, status: c.status, spend: c.spend, clicks: c.clicks, conversions: c.conversions, cost: side(c.spend, c.conversions).cost })),
    wasted: wasted?.slice(0, MAX_WASTED).map((t) => ({ term: t.name, spend: t.spend, clicks: t.clicks, campaigns: t.campaigns })) ?? null,
    wasted_total: wasted?.reduce((s, t) => s + t.spend, 0) ?? 0,
    cut_off: i.cutOff, ...(i.demo ? { demo: true } : {}),
  };
}

/**
 * Searches as exact-match negative keywords, one per line: [free dental implants].
 * Exact match, so only that search is blocked. Google takes at most 10 words and 80 characters, so longer ones are left out.
 */
export function negativeKeywords(terms: string[]): { text: string; left_out: number } {
  const lines = new Set<string>();
  let left_out = 0;
  for (const t of terms) {
    const clean = t.replace(/[^\p{L}\p{M}\p{N}\s&'.#$/_-]+/gu, " ").replace(/\s+/g, " ").trim();
    if (!clean || clean.length > 80 || clean.split(" ").length > 10) { left_out++; continue; }
    lines.add(`[${clean}]`);
  }
  return { text: [...lines].join("\n"), left_out };
}
