import type { Problem } from "@/lib/overview/types";
import type { Noun, Rule } from "./rules";

export type AlertItem = {
  id: string; ad_name: string | null; whole_account: boolean; status: "open" | "seen" | "closed"; text: string; created_at: string;
  closed_by: string | null; proposal: "none" | "sent" | "not_sent"; proposal_note: string | null;
};
export type AlertsResponse = {
  set_up: boolean; message?: string; can_edit: boolean; is_owner: boolean; /** False when nothing calls the check by the clock. */ schedule_ready: boolean; demo: boolean;
  currency: string; noun: Noun; timezone: string; has_target: boolean; rules: Rule[]; alerts: AlertItem[]; checked_at: string | null; problem: Problem | null;
};
export type AlertSettingsResponse = {
  set_up: boolean; message?: string; schedule_ready: boolean; language: "hinglish" | "english"; quiet_from: number; quiet_to: number;
  telegram: { available: boolean; linked: boolean; on: boolean; last: { status: string; at: string } | null };
  webhook: { /** The agency's report webhook is set up and on. */ available: boolean; on: boolean; last: { status: string; at: string } | null };
};
