/** Dry-run recommendations: scale / hold / reduce / pause. Nothing here ever writes to Meta. */
import type { Confidence, Verdict } from "@/lib/actions/types";

export const REC_ACTIONS = ["scale", "hold", "reduce", "pause"] as const;
export type RecAction = (typeof REC_ACTIONS)[number];

export type Recommendation = {
  ad_id: string;
  name: string;
  action: RecAction;
  /** +20 for scale, -20 for reduce, null for hold and pause. Always a proposal, never applied here. */
  change_pct: number | null;
  confidence: Confidence;
  verdict: Verdict;
  reasons: string[];
  /** Why the ad is on hold (only when action is "hold"). */
  hold_reason: string | null;
};

export type RecommendationLimits = { max_scale_pct: number; reduce_pct: number; max_scales: number; max_reduces: number; max_pauses: number };

export type RecommendationsResponse = {
  dry_run: true;
  limits: RecommendationLimits;
  recommendations: Recommendation[];
  counts: Record<RecAction, number>;
  ad_account?: boolean;
};

/** Ads someone recently changed: ad id -> what and when. */
export type TouchedMap = Map<string, { action: "pause" | "resume" | "scale" | "reduce"; at: number }>;
