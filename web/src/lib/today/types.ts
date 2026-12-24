import type { TargetCheck } from "@/lib/actions/types";
import type { DecisionStatus } from "@/lib/decisions/types";
import type { RecAction } from "@/lib/recommendations/types";

export type TodayAd = {
  ad_id: string; name: string; spend: number; results: number; cost: number | null; frequency: number | null;
  action: RecAction; change_pct: number | null;
  /** One plain sentence or more: why this is suggested, or why the ad is left alone. */
  why: string[];
  target: TargetCheck | null;
  /** True when the results are WhatsApp or Messenger chats, not leads. */
  chats?: boolean;
  /** Set while a proposal for this ad is open in Approvals. */
  decision: { status: DecisionStatus; /** Stuck: a person must look in Meta. */ check_meta?: boolean } | null;
};
export type TodayResponse = {
  currency: string; result_label: string; window: { from: string; to: string };
  /** The most one result may cost, or null when no target is set (or an e-commerce client has no sale value yet). */
  limit: number | null;
  /** Set for e-commerce clients, whose limit comes from the ROAS target. */
  roas_target: number | null;
  totals: { spend: number; results: number; cost: number | null };
  ads: TodayAd[];
  /** Ads left out because they did not spend in this period. */
  idle_ads: number;
  ad_account: boolean; writes_enabled: boolean;
  /** True for the demo client: changes are simulated. */
  demo?: boolean;
};
