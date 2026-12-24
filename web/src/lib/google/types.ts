/** One row as the hub sends it (campaign level). */
export type GoogleCampaignRow = { id: string; name: string; status: string; type: string; spend: number; impressions: number; clicks: number; conversions: number; conversion_value: number };
/** One search people typed, already joined over ad groups by the hub. */
export type GoogleTermRow = { name: string; campaigns: string[]; excluded: boolean; spend: number; clicks: number; conversions: number };

export type GoogleCampaign = { id: string; name: string; type: string; status: string; spend: number; clicks: number; conversions: number; cost: number | null };
export type WastedSearch = { term: string; spend: number; clicks: number; campaigns: string[] };
export type Side = { spend: number; results: number; cost: number | null };

export type GoogleResults = {
  currency: string; result_label: string; range: { from: string; to: string };
  /** The most one result may cost: the same target as on Today. Null when none is set. */
  limit: number | null; roas_target: number | null;
  google: Side & { clicks: number };
  /** The same days on Meta, shown beside Google and never added to it. Null: no Meta account, or it could not be read. */
  meta: Side | null; meta_failed: boolean;
  campaigns: GoogleCampaign[];
  /** Searches that cost more than one result may cost and brought none. Null when there is no target to judge by. */
  wasted: WastedSearch[] | null; wasted_total: number;
  /** Google had more rows than were read. */
  cut_off: boolean;
  demo?: boolean;
};

export type LinkedAccount = { customer_id: string; name: string | null; currency: string | null };
export type GoogleStatus = {
  set_up: boolean; configured: boolean | null; connected: boolean; connected_at: string | null; can_manage: boolean; accounts: LinkedAccount[]; demo?: boolean;
};
export type PickableAccount = { customer_id: string; name: string; currency: string; test: boolean; linked: boolean; currency_ok: boolean };
