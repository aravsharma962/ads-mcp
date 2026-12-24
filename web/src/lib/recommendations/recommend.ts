import type { ActionRules, AdAction } from "@/lib/actions/types";
import { REC_ACTIONS, type RecAction, type Recommendation, type RecommendationsResponse, type TouchedMap } from "./types";

/** Hard limits. A recommendation never proposes more than this, and a run never proposes more changes than this. */
export const MAX_SCALE_PCT = 20;
export const REDUCE_PCT = 20;
export const MAX_SCALES = 3;
export const MAX_REDUCES = 3;
export const MAX_PAUSES = 3;
/** Same cooldown as the Apply endpoint (COOLDOWN_DAYS in lib/actions/apply.ts). */
const SCALE_COOLDOWN_DAYS = 3;
const PAUSE_RESUME_COOLDOWN_DAYS = 7;
/** Do not raise budget when frequency is already within 20% of the fatigue limit. */
const FREQUENCY_HEADROOM = 0.8;
const DAY = 86_400_000;

const ORDER: Record<RecAction, number> = { pause: 0, reduce: 1, scale: 2, hold: 3 };

const rec = (a: AdAction, action: RecAction, change_pct: number | null, hold_reason: string | null): Recommendation => ({
  ad_id: a.ad_id, name: a.name, action, change_pct, confidence: a.confidence, verdict: a.verdict, reasons: [...a.reasons], hold_reason,
});
const hold = (a: AdAction, why: string) => rec(a, "hold", null, why);

/** Why an ad with no action is left alone, in terms of the client's target. */
function targetHold(a: AdAction): string {
  switch (a.target?.state) {
    case "no_tracking": case "warning": return a.reasons[0] ?? "No change needed right now.";
    case "over": return "A little over your target. That much moves up and down by itself, so wait before changing it.";
    case "over_unsure": return `Over your target, but only ${a.target.results} results so far. It is judged on cost once it has 8.`;
    case "waiting": return "No results yet, but it has not spent enough to judge.";
    case "on_target": return "On target. Leave it running.";
    default: return "No change needed right now.";
  }
}

/**
 * Is a budget cut the right size of step for this ad? Medium-confidence pauses and tiring ads that miss the target.
 * Shared with Approvals and the apply path, which check it again on fresh numbers.
 */
export function isReduceCandidate(a: AdAction): boolean {
  if (a.recent.spend <= 0) return false;
  if (a.verdict === "pause") return a.confidence === "medium";
  return a.verdict === "refresh_creative" && a.confidence !== "low" && a.target?.state !== "on_target";
}

/**
 * Turns the Actions verdicts into scale / hold / reduce / pause proposals. Pure and dry run: it only describes
 * what could be done. Applying anything still goes through Approvals, which re-checks every rule.
 */
export function recommend(input: { actions: AdAction[]; rules: ActionRules; touched: TouchedMap; now: number }): RecommendationsResponse {
  const { rules, touched, now } = input;

  const first = input.actions.map((a): Recommendation => {
    if (a.recent.spend <= 0) return hold(a, "No spend in this period, so there is nothing to judge.");
    if (a.verdict === "too_early") return hold(a, "Not enough data yet to judge this ad.");
    const t = touched.get(a.ad_id);
    if (t) {
      const age = now - t.at;
      if ((t.action === "pause" || t.action === "resume") && age < PAUSE_RESUME_COOLDOWN_DAYS * DAY) {
        return hold(a, `This ad was ${t.action === "pause" ? "paused" : "resumed"} in the last ${PAUSE_RESUME_COOLDOWN_DAYS} days. Leave it alone.`);
      }
      // A pause may follow a budget change at once. Another budget change may not.
      if ((t.action === "scale" || t.action === "reduce") && age < SCALE_COOLDOWN_DAYS * DAY && (a.verdict !== "pause" || isReduceCandidate(a))) {
        return hold(a, `The budget was changed in the last ${SCALE_COOLDOWN_DAYS} days. Wait before changing it again.`);
      }
    }
    switch (a.verdict) {
      case "pause":
        if (a.confidence === "high") return rec(a, "pause", null, null);
        if (isReduceCandidate(a)) return rec(a, "reduce", -REDUCE_PCT, null);
        return hold(a, "Low confidence: too little data to pause this ad.");
      case "refresh_creative":
        if (a.target?.state === "on_target") return hold(a, "Still on target, but people are tiring of it. Prepare a new creative and leave the budget alone.");
        return a.confidence === "low" ? hold(a, "Low confidence: too little data to cut the budget.") : rec(a, "reduce", -REDUCE_PCT, null);
      case "scale":
        if (a.confidence === "low") return hold(a, "Low confidence: too little data to raise the budget.");
        if (a.recent.frequency !== null && a.recent.frequency >= rules.frequency_max * FREQUENCY_HEADROOM) {
          return hold(a, `Frequency ${a.recent.frequency.toFixed(1)} is close to the limit of ${rules.frequency_max}. Raising the budget would tire the audience.`);
        }
        return rec(a, "scale", MAX_SCALE_PCT, null);
      default:
        return hold(a, targetHold(a));
    }
  });

  // Per-run limits: keep the strongest candidates, put the rest on hold.
  const spendOf = new Map(input.actions.map((a) => [a.ad_id, a.recent.spend]));
  const costOf = new Map(input.actions.map((a) => [a.ad_id, a.recent.cost_per_result ?? Infinity]));
  const limit = (action: RecAction, max: number, better: (x: Recommendation, y: Recommendation) => number) => {
    const picked = first.filter((r) => r.action === action).sort(better);
    for (const r of picked.slice(max)) {
      const i = first.indexOf(r);
      first[i] = hold(input.actions[i], `Limit of ${max} ${action === "scale" ? "budget raises" : action === "reduce" ? "budget cuts" : "pauses"} per run reached. Handle the stronger ones first.`);
    }
  };
  const bySpend = (x: Recommendation, y: Recommendation) => (spendOf.get(y.ad_id) ?? 0) - (spendOf.get(x.ad_id) ?? 0);
  limit("pause", MAX_PAUSES, bySpend);
  limit("reduce", MAX_REDUCES, bySpend);
  limit("scale", MAX_SCALES, (x, y) => (costOf.get(x.ad_id) ?? Infinity) - (costOf.get(y.ad_id) ?? Infinity));

  const recommendations = [...first].sort((x, y) =>
    ORDER[x.action] - ORDER[y.action] ||
    (x.action === "scale" ? (costOf.get(x.ad_id) ?? Infinity) - (costOf.get(y.ad_id) ?? Infinity) : 0) ||
    (spendOf.get(y.ad_id) ?? 0) - (spendOf.get(x.ad_id) ?? 0));
  const counts = Object.fromEntries(REC_ACTIONS.map((k) => [k, 0])) as Record<RecAction, number>;
  for (const r of recommendations) counts[r.action]++;
  return {
    dry_run: true, recommendations, counts,
    limits: { max_scale_pct: MAX_SCALE_PCT, reduce_pct: REDUCE_PCT, max_scales: MAX_SCALES, max_reduces: MAX_REDUCES, max_pauses: MAX_PAUSES },
  };
}
