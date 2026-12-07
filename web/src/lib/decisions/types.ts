/** Approvals contract (shared by store, routes and UI). Money is never stored here; changes are pause / raise budget by a percent. */
export const PROPOSAL_KINDS = ["pause", "scale"] as const;
export type ProposalKind = (typeof PROPOSAL_KINDS)[number];

export const DECISION_STATUSES = ["pending", "approved", "executing", "executed", "rejected", "expired", "failed", "blocked"] as const;
export type DecisionStatus = (typeof DECISION_STATUSES)[number];
/** Statuses that can never change again. */
export const TERMINAL_STATUSES: DecisionStatus[] = ["executed", "rejected", "expired", "failed", "blocked"];

export const POLICY_VERSION = "p1.0";
/** A proposal can be approved and executed for this long, then it expires and a new one is needed. */
export const DECISION_TTL_MS = 24 * 3_600_000;
/** Metrics older than this are too old to propose from. */
export const MAX_PROPOSAL_AGE_MS = 6 * 3_600_000;

/** Exactly what an approver sees and approves. Its SHA-256 (canonical key-sorted JSON) is the payload_hash. */
export type ProposalPayload = {
  kind: ProposalKind;
  ad_id: string;
  ad_name: string;
  verdict: "pause" | "scale";
  confidence: "low" | "medium" | "high";
  reasons: string[];
  /** Only for kind = "scale": the budget raise in percent (fixed at the platform maximum, never from the browser). */
  percent?: number;
  window_days: number;
  data_timestamp: string;   // ISO time the metrics were computed
  currency: string;
  recent: { spend: number; impressions: number; results: number; cost_per_result: number | null };
};

export type DecisionRow = {
  id: string;
  client_id: string;
  kind: ProposalKind;
  ad_id: string;
  ad_name: string | null;
  payload: ProposalPayload;
  payload_hash: string;
  status: DecisionStatus;
  expires_at: string;
  created_at: string;
  approved_at: string | null;
  rejected_at: string | null;
  reject_reason: string | null;
  executed_at: string | null;
  result: Record<string, unknown> | null;
  error: string | null;
  policy_version: string;
};

export type DecisionsResponse = { decisions: DecisionRow[]; now: string; writes_enabled: boolean };
export type DecisionResponse = { decision: DecisionRow; note?: string };
