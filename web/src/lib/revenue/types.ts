/** ENTYLO revenue feedback: shared types. Only opaque ids and business outcomes, never personal data. */
export const EVENT_NAMES = ["lead", "qualified", "appointment", "sale"] as const;
export type EventName = (typeof EVENT_NAMES)[number];

export type EventRow = {
  dedup_key?: string;
  campaign_id: string | null; adset_id: string | null; ad_id: string | null;
  event_name: EventName; event_time: string; revenue: number | null; currency: string | null;
};

export const RANK_BASES = ["cost_per_sale", "cost_per_qualified_lead", "cost_per_lead", "none"] as const;
export type RankBasis = (typeof RANK_BASES)[number];

export type RevenueRow = {
  campaign_id: string; name: string; spend: number;
  leads: number; qualified: number; appointments: number; sales: number; revenue: number;
  cpl: number | null; cost_per_qualified_lead: number | null; cost_per_sale: number | null; roas: number | null;
  rank: number | null;
};

export type RevenueResponse = {
  currency: string; window: { from: string; to: string };
  ad_account: boolean;
  basis: RankBasis; min_sales: number;
  totals: { spend: number; leads: number; qualified: number; appointments: number; sales: number; revenue: number;
    cpl: number | null; cost_per_qualified_lead: number | null; cost_per_sale: number | null; roas: number | null };
  rows: RevenueRow[];
  reconcile: { total_events: number; attributed_events: number; unattributed_events: number; unattributed_revenue: number; unattributed_share: number | null };
  warnings: string[];
  truncated: boolean;
};

export type RevenueSettings = { enabled: boolean; secret_version: number };
export type RevenueSettingsResponse = RevenueSettings & {
  webhook_url: string;
  /** Present only for the owner, and only when the platform master key is configured. */
  secret: string | null;
  configured: boolean;
};

/** Sending lead results back to Meta. Fixed words only: nothing Meta says is stored or shown. */
export type FeedbackReason =
  | "no_lead_id" | "no_consent" | "too_old" | "already_sent" | "consent_withdrawn"
  | "platform_off" | "not_on" | "no_account" | "wrong_dataset" | "no_permission" | "meta_busy" | "no_answer" | "rejected";
export type FeedbackSettings = {
  enabled: boolean; dataset_id: string | null; external_id: string | null;
  no_consent_count?: number; already_sent_count?: number;
};
export type FeedbackCounts = { sent: number; waiting: number; failed: number; skipped: Partial<Record<FeedbackReason, number>>; last_problem: FeedbackReason | null };
export type SendSummary = { enabled: boolean; sent: number; skipped: number; failed: number; left: number; problem: FeedbackReason | null };
export type FeedbackResponse = {
  /** false: migration 014 has not been run yet. */
  available: boolean;
  /** The platform switches. Off means nothing is sent, whatever the client setting says. */
  platform_on: boolean;
  enabled: boolean; dataset_id: string | null; external_id: string | null;
  accounts: string[]; counts: FeedbackCounts; demo: boolean;
};
