export type FactValue = string | number | boolean | string[];
/** One thing seen on the page. The id is what an AI idea has to cite. */
export type Fact = { id: string; label: string; value: FactValue };
export type Idea = { text: string; fact_ids: string[] };
export type AiStatus = "ok" | "not_configured" | "failed" | "not_used";
export type ObservationSource = "landing_page" | "ad_manual" | "note";

export type Analysis = {
  source_url: string; observed_at: string;
  facts: Fact[]; hypotheses: Idea[]; recommended_tests: Idea[]; unknowns: string[]; limitations: string[];
  ai: AiStatus; raw_excerpt: string;
  usage: { tokensIn: number; tokensOut: number; provider: string } | null;
  dropped: number;
};

export type CompetitorRow = {
  id: string; tenant_id: string; client_id: string; name: string; url: string; notes: string | null;
  created_by: string | null; created_at: string; deleted_at: string | null;
};
export type ObservationRow = {
  id: string; tenant_id: string; client_id: string; competitor_id: string; observed_at: string; source: ObservationSource; url: string | null;
  facts: Fact[]; hypotheses: Idea[]; recommended_tests: Idea[]; unknowns: string[]; limitations: string; ai_status: AiStatus;
  raw_excerpt: string | null; created_by: string | null; created_at: string;
};

/** What the browser receives. */
export type CompetitorView = { id: string; name: string; url: string; notes: string | null; created_at: string; observation_count: number; last_observed_at: string | null };
export type ObservationView = {
  id: string; observed_at: string; source: ObservationSource; url: string | null;
  facts: Fact[]; hypotheses: Idea[]; recommended_tests: Idea[]; unknowns: string[]; limitations: string[]; ai_status: AiStatus; raw_excerpt: string | null;
};
export type CompetitorsResponse = { competitors: CompetitorView[]; ai_available: boolean; analyses_today: number; analyses_per_day: number };
export type ObservationsResponse = { observations: ObservationView[] };
