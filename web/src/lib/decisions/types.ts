/** Approvals contract (shared by store, routes and UI). Money is never stored here; changes are pause / raise or lower a budget by a percent. */
export const PROPOSAL_KINDS = ["pause", "scale", "reduce"] as const;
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
  verdict: "pause" | "scale" | "refresh_creative";
  confidence: "low" | "medium" | "high";
  reasons: string[];
  /** Only for scale and reduce: the budget raise or cut in percent (fixed by the platform, never from the browser). */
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
  /** When the change was started. Null until then, or when migration 017 has not been run. */
  executing_at?: string | null;
  result: Record<string, unknown> | null;
  error: string | null;
  policy_version: string;
};

export type DecisionsResponse = { decisions: DecisionRow[]; now: string; writes_enabled: boolean; /** True for the demo client: changes are simulated. */ demo?: boolean };
export type DecisionResponse = { decision: DecisionRow; note?: string };

/** A change that is still running after this long has crashed. It is never tried again by itself. */
export const STUCK_AFTER_MS = 15 * 60_000;
/**
 * True when a person has to look in Meta to find out what happened. A change can only start before it expires, so without a
 * recorded start time the expiry time is the safe one to count from.
 */
export function needsMetaCheck(d: Pick<DecisionRow, "status" | "executing_at" | "expires_at">, now: string | Date): boolean {
  if (d.status !== "executing") return false;
  return new Date(now).getTime() - Date.parse(d.executing_at ?? d.expires_at) >= STUCK_AFTER_MS;
}
