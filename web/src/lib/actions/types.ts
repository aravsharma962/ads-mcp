/** Phase A contract: shared types for the Actions, Report, Pages and Leads features. Pure types + defaults only. */
import type { BusinessType } from "@/lib/metrics";

export const VERDICTS = ["too_early", "keep_watch", "scale", "refresh_creative", "pause"] as const;
export type Verdict = (typeof VERDICTS)[number];
export type Confidence = "low" | "medium" | "high";

/** Per-client thresholds, stored in clients.action_rules (jsonb). Values from the "Meta Ads MCP" video: frequency 3, CTR drop 25%, cost per result rise 15%. */
export type ActionRules = {
  frequency_max: number;      // frequency at or above this is a fatigue signal
  ctr_drop_pct: number;       // CTR fell by more than this % vs the previous window
  cost_rise_pct: number;      // cost per result rose by more than this % vs the previous window
  min_impressions: number;    // below this in the recent window: "too_early"
  min_results_scale: number;  // results needed before "scale" can be suggested
  scale_better_pct: number;   // with no target set: scale when cost per result is this % cheaper than the account average
  window_days: number;        // recent window length; the previous window has the same length right before it
  bounce_seconds: number;     // a visit shorter than this on a single page counts as a bounce
};
export const DEFAULT_ACTION_RULES: ActionRules = {
  frequency_max: 3, ctr_drop_pct: 25, cost_rise_pct: 15, min_impressions: 1000,
  min_results_scale: 5, scale_better_pct: 20, window_days: 7, bounce_seconds: 10,
};

export type PeriodStats = {
  spend: number; impressions: number; link_clicks: number; results: number;
  frequency: number | null; ctr: number | null; cost_per_result: number | null;
};

/** wasted: no result after 3x the target. warning: no result after 2x. over_far: 1.5x the target or more, with enough results to be sure. */
export const TARGET_STATES = ["wasted", "warning", "over_far", "over_unsure", "over", "on_target", "waiting", "no_tracking"] as const;
export type TargetState = (typeof TARGET_STATES)[number];
export type TargetCheck = { state: TargetState; limit: number; cost: number | null; ratio: number | null; spend: number; results: number };

export type AdAction = {
  ad_id: string; name: string; thumbnail_url: string | null; campaign_id: string | null; adset_id: string | null;
  verdict: Verdict; confidence: Confidence;
  reasons: string[];                     // plain English, with the real numbers
  signals: { frequency: boolean; ctr_drop: boolean; cost_rise: boolean };
  recent: PeriodStats; previous: PeriodStats;
  /** True when the results are WhatsApp or Messenger chats, not leads. */
  chats?: boolean;
  /** Where the ad stands against the client's cost target. Absent when no usable target is set. */
  target?: TargetCheck;
  /** "target": judged on cost against the target. "trend": judged on warning signs. Autopilot live mode acts on "trend" only. */
  basis?: "target" | "trend";
  suggestion: string;                    // e.g. "Raise budget by at most 20%, then wait 3 days."
};

export type ActionsResponse = {
  currency: string; business_type: BusinessType; result_label: string;   // "purchase" | "lead" | "signup"
  rules: ActionRules;
  windows: { recent: { from: string; to: string }; previous: { from: string; to: string } };
  actions: AdAction[];                   // all ads, worst verdicts first
  winners: AdAction[];                   // "Copy winners" candidates, best first
  counts: Record<Verdict, number>;
  ad_account?: boolean;                  // false when the client has no ad account connected (empty lists, not an error)
  held?: string[];                       // ads Today says to leave alone right now (just changed, or not worth a step)
};

export type ReportResponse = {
  currency: string; business_type: BusinessType; client_name: string;
  windows: ActionsResponse["windows"];
  recent: PeriodStats; previous: PeriodStats;
  target_checks: { metric: string; label: string; value: number | null; status: "on_target" | "better" | "off_target" | "no_data" }[];
  top_ads: AdAction[]; bottom_ads: AdAction[];
  next_actions: string[];
  whatsapp_text: string;                 // plain text the agency can copy into WhatsApp
  ad_account?: boolean;                  // false when the client has no ad account connected
  /** The answer to "did we hit the target", and the target itself in words (null when none is set). */
  outcome?: ReportOutcome; headline?: string; goal?: string | null;
  changes?: string[];                    // what was changed from this app in the period, in plain words
  branding?: ReportBranding | null;      // null until the agency sets it up
  /** Google Ads totals for the same days, never added to the Meta numbers. Absent without a Google account. */
  google?: { spend: number; results: number; cost: number | null }; google_failed?: boolean;
};
export const REPORT_OUTCOMES = ["hit", "missed", "no_results", "no_target", "no_data"] as const;
export type ReportOutcome = (typeof REPORT_OUTCOMES)[number];
/** Agency look of a report. `logo` is a data: image, already checked. */
export type ReportBranding = { name: string | null; accent: string; logo: string | null; contact: string | null };

export type PageStat = {
  url: string; sessions: number; exits: number; exit_rate: number | null;
  bounces: number; bounce_rate: number | null; conversions: number;
};
export type RetargetSuggestion = { url: string; ad_id: string | null; ad_name: string | null; visitors: number; text: string };
export type PagesResponse = {
  window: { from: string; to: string }; sessions: number; bounced_sessions: number;
  pages: PageStat[]; retargeting: RetargetSuggestion[]; truncated: boolean;
  tracking: boolean;                     // false when the client has no tracker site (lists are empty)
};

export const LEAD_STATUSES = ["new", "qualified", "won", "lost"] as const;
export type LeadStatus = (typeof LEAD_STATUSES)[number];
export type LeadRow = { session_id: string; ts: string; ad_id: string | null; ad_name: string | null; url: string | null; status: LeadStatus };
export type LeadsResponse = {
  window: { from: string; to: string }; currency: string;
  leads: LeadRow[]; total: number;
  attributed_total?: number;             // leads with an ad_id; cost metrics are computed from these only
  qualified: number; won: number;
  spend: number; cost_per_lead: number | null; cost_per_qualified_lead: number | null; truncated: boolean;
  tracking: boolean;                     // false when the client has no tracker site (list is empty)
  ad_account?: boolean;                  // false when no ad account is connected: spend is 0 and costs are null
};

/** Phase 2A: approve-and-apply (writes to Meta). */
export const APPLY_ACTIONS = ["pause", "scale", "resume", "reduce"] as const;
export type ApplyAction = (typeof APPLY_ACTIONS)[number];
export type ApplyRequest = { ad_id: string; action: ApplyAction };
export type ApplyResponse = {
  ok: true; action: ApplyAction; ad_id: string; level: "ad" | "adset" | "campaign"; object_id: string;
  before: { status?: string; daily_budget?: number }; after: { status?: string; daily_budget?: number };
  note: string;                         // plain English, e.g. "Ad set budget raised from 1,000 to 1,200 (+20%)."
};
export type ActionLogRow = {
  id: string; created_at: string; user_id: string | null; ad_id: string; ad_name: string | null;
  action: ApplyAction; level: "ad" | "adset" | "campaign"; object_id: string;
  before: Record<string, unknown>; after: Record<string, unknown>; status: "ok" | "error" | "unknown" | "pending"; error: string | null;
};
export type ApplyLogResponse = { log: ActionLogRow[]; writes_enabled: boolean; /** True for the demo client: changes are simulated. */ demo?: boolean };
