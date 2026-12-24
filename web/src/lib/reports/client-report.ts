import type { AdAction, ReportOutcome, ReportResponse } from "@/lib/actions/types";
import { DEFAULT_ACCENT } from "./colour";

/** What a client may see. Built field by field: ids, verdicts, reasons and suggestions are never copied. */
export type ClientAd = { name: string; spend: number; results: number; cost: number | null };
export type Pair = { now: number | null; before: number | null };
export type ClientReport = {
  v: 1; client_name: string; currency: string; result_label: string;
  period: { from: string; to: string }; previous: { from: string; to: string };
  outcome: ReportOutcome; headline: string; goal: string | null;
  spend: Pair; results: Pair; cost: Pair;
  best: ClientAd[]; worst: ClientAd[]; changes: string[]; next_steps: string[];
  branding: { name: string | null; accent: string; logo: string | null; contact: string | null };
  /** Google Ads for the same days. Absent in links made before it existed, and when there is no Google account. */
  google?: { spend: number; conversions: number; cost: number | null };
};

export const MAX_STEPS = 10;
export const MAX_STEP_CHARS = 300;
const LABEL = { lead_gen: "lead", saas_b2b: "signup", ecommerce: "purchase" } as const;

/** Removes ad account ids and other long Meta ids that people paste into ad names, and control characters. Never cuts an emoji in half (the database refuses that). */
export const cleanText = (s: string, max: number): string =>
  s.replace(/\bact[_ ]?\d{5,}/gi, "").replace(/\d{14,}/g, "").replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim().slice(0, max).replace(/[\ud800-\udbff]$/, "");

const num = (n: number | null): number | null => (typeof n === "number" && Number.isFinite(n) ? n : null);
const ad = (a: AdAction): ClientAd => ({ name: cleanText(a.name, 120) || "Ad without a name", spend: a.recent.spend, results: a.recent.results, cost: num(a.recent.cost_per_result) });

/** One step per line, as typed. */
export const splitSteps = (text: string): string[] => text.split("\n").map((s) => s.replace(/^\s*(?:[-*•]|\d+[.)])\s+/, "").trim()).filter(Boolean);

export function toClientReport(r: ReportResponse, nextSteps: string[], withGoogle = true): ClientReport {
  const pair = (now: number | null, before: number | null): Pair => ({ now: num(now), before: r.previous.spend > 0 ? num(before) : null });
  return {
    v: 1, client_name: cleanText(r.client_name, 200), currency: r.currency, result_label: LABEL[r.business_type],
    period: { from: r.windows.recent.from, to: r.windows.recent.to }, previous: { from: r.windows.previous.from, to: r.windows.previous.to },
    outcome: r.outcome ?? "no_data", headline: r.headline ?? "", goal: r.goal ?? null,
    spend: pair(r.recent.spend, r.previous.spend), results: pair(r.recent.results, r.previous.results), cost: pair(r.recent.cost_per_result, r.previous.cost_per_result),
    best: r.top_ads.slice(0, 3).map(ad), worst: r.bottom_ads.slice(0, 3).map(ad),
    changes: (r.changes ?? []).slice(0, 20).map((c) => cleanText(c, 300)).filter(Boolean),
    next_steps: nextSteps.slice(0, MAX_STEPS).map((s) => cleanText(s, MAX_STEP_CHARS)).filter(Boolean),
    branding: r.branding ? { name: r.branding.name, accent: r.branding.accent, logo: r.branding.logo, contact: r.branding.contact } : { name: null, accent: DEFAULT_ACCENT, logo: null, contact: null },
    ...(withGoogle && r.google ? { google: { spend: r.google.spend, conversions: r.google.results, cost: num(r.google.cost) } } : {}),
  };
}
