import type { Noun } from "@/lib/alerts/rules";

export const STATES = ["over_target", "on_target", "no_results", "no_spend", "no_target", "not_connected"] as const;
export type SnapshotState = (typeof STATES)[number];
export type Problem = "read_failed" | "reconnect" | "busy";
/** not_checked: there are no numbers yet. */
export type OverviewState = SnapshotState | "not_checked";

export type OverviewRow = {
  id: string; name: string; currency: string; demo: boolean; state: OverviewState; noun: Noun;
  spend: number | null; results: number | null; cost: number | null; limit: number | null;
  problem: Problem | null; open_alerts: number; checked_at: string | null;
};

export const STATE_TEXT: Record<OverviewState, string> = {
  over_target: "Over target", on_target: "On target", no_results: "No results", no_spend: "No spend", no_target: "No target set",
  not_connected: "Not connected", not_checked: "Not checked yet",
};
export const PROBLEM_TEXT: Record<Problem, string> = {
  read_failed: "Could not read the ad account.",
  reconnect: "Meta no longer accepts the connection. Connect the ad account again.",
  busy: "Meta was busy. It is tried again at the next check.",
};
