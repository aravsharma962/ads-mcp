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
