/** Bulk job shapes shared by the server and the page. */
import type { BulkPlan } from "./plan";

export const JOB_STATUSES = ["draft", "running", "stopped", "done", "cancelled"] as const;
export type JobStatus = (typeof JOB_STATUSES)[number];
export type ItemKind = "image" | "campaign" | "adset" | "creative" | "ad";
export type ItemStatus = "pending" | "working" | "done" | "failed" | "check" | "cancelled";

export type ItemView = {
  id: string; kind: ItemKind; picture_no: number | null; text_no: number | null; name: string; status: ItemStatus;
  meta_id: string | null; error: string | null; reused: boolean;
};
export type JobSummary = {
  id: string; name: string; status: JobStatus; ads_total: number; ads_done: number; created_at: string; started_at: string | null;
  /** Its ad set exists in Meta, so more ads can be added to it. */
  has_ad_set: boolean;
};
export type JobView = JobSummary & {
  plan: BulkPlan; account: string | null; campaign_id: string | null; ad_set_id: string | null; stop_reason: string | null; items: ItemView[];
  /** Stopped, and something can still be made. */
  can_continue: boolean;
  /** Ended before a campaign, ad set or ad was made, so the plan may be edited again. */
  can_reopen: boolean;
};
export type JobsResponse = { set_up: boolean; jobs: JobSummary[]; writes_enabled: boolean };
export type JobResponse = { job: JobView; /** Another tab is on it, or the builder is starting: ask again after a moment. */ wait?: boolean; note?: string };
export const JOB_ACTIONS = ["start", "step", "cancel", "continue", "settle", "reopen"] as const;
export type JobAction = (typeof JOB_ACTIONS)[number];
