/** Lead quality per ad. Advice only: nothing here feeds pause suggestions or autopilot. */
export const QUALITY_VERDICTS = ["good", "a_little_over", "too_costly", "not_enough", "no_limit"] as const;
export type QualityVerdict = (typeof QUALITY_VERDICTS)[number];
export type QualitySource = "entylo" | "marks" | "none";

export type QualityRow = {
  ad_id: string; name: string; spend: number;
  source: QualitySource;
  leads: number; qualified: number; sales: number;
  /** Share of leads that turned out good, 0 to 1. null when it cannot be worked out. */
  qualified_rate: number | null;
  cost_per_lead: number | null; cost_per_qualified_lead: number | null; cost_per_sale: number | null;
  verdict: QualityVerdict;
};
export type QualityResponse = {
  currency: string; window: { from: string; to: string }; ad_account: boolean;
  /** The most the client wants to pay per qualified lead. */
  limit: number | null;
  /** false: the limit cannot be saved yet because migration 014 has not been run. */
  limit_available: boolean; can_edit: boolean;
  rows: QualityRow[];
  /** People reported by ENTYLO that could not be matched to an ad with data. */
  unmatched: number;
  /** One sentence for the Today screen, or null when there is nothing worth saying. */
  note: string | null;
  truncated: boolean;
};
