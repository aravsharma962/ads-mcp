import type { AdAction, Confidence } from "@/lib/actions/types";

export type FatigueLevel = "none" | "watch" | "fatigued";
export type FatigueRow = {
  ad_id: string; name: string; level: FatigueLevel; confidence: Confidence;
  signals: string[]; reasons: string[]; suggestion: string; spend: number;
};

const SIGNAL_TEXT = { frequency: "Frequency is high", ctr_drop: "Click rate is falling", cost_rise: "Cost per result is rising" } as const;
const ORDER: Record<FatigueLevel, number> = { fatigued: 0, watch: 1, none: 2 };

/** Pure read of the Actions signals. It never changes anything; it only says which ads look tired. */
export function computeFatigue(actions: AdAction[]): FatigueRow[] {
  const rows = actions.map((a): FatigueRow => {
    const signals = (Object.keys(SIGNAL_TEXT) as (keyof typeof SIGNAL_TEXT)[]).filter((k) => a.signals[k]).map((k) => SIGNAL_TEXT[k]);
    let level: FatigueLevel = signals.length >= 2 ? "fatigued" : signals.length === 1 ? "watch" : "none";
    if (level === "fatigued" && a.confidence === "low") level = "watch";
    let suggestion: string;
    if (a.verdict === "too_early") { level = "none"; suggestion = "Too early to judge this ad. Give it more time and budget first."; }
    else if (level === "fatigued") suggestion = "Refresh with a NEW original concept (new hook and visual). Do not just reword this ad.";
    else if (level === "watch") suggestion = "Keep it running, prepare a fresh concept, and check again in 2 to 3 days.";
    else suggestion = "No signs of fatigue.";
    return { ad_id: a.ad_id, name: a.name, level, confidence: a.confidence, signals, reasons: [...a.reasons], suggestion, spend: a.recent.spend };
  });
  return rows.sort((x, y) => ORDER[x.level] - ORDER[y.level] || y.spend - x.spend);
}
