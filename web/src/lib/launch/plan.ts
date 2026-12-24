import { PAUSE_MULTIPLE, WARN_MULTIPLE } from "@/lib/actions/target-check";

/** Meta's own guidance: an ad set settles after about 50 results in a week. */
export const LEARNING_RESULTS_PER_WEEK = 50;

export type Plan = {
  /** Results a week if the target is hit exactly. Never a promise. */
  weekly: number;
  enough_to_learn: boolean;
  /** Daily budget that would bring about 50 results a week at this target, rounded up to the next 100. */
  budget_to_learn: number;
  warn_at: number; pause_at: number;
  fit: "realistic" | "hard" | "unknown";
};

/** null for missing or non-positive numbers. `recentCost` is what the client pays now, or null when unknown. */
export function planTarget(i: { target: number; dailyBudget: number; recentCost: number | null }): Plan | null {
  const { target, dailyBudget, recentCost } = i;
  if (![target, dailyBudget].every((n) => Number.isFinite(n) && n > 0)) return null;
  const weekly = Math.floor((dailyBudget * 7) / target);
  return {
    weekly, enough_to_learn: weekly >= LEARNING_RESULTS_PER_WEEK,
    budget_to_learn: Math.ceil((LEARNING_RESULTS_PER_WEEK * target) / 7 / 100) * 100,
    warn_at: target * WARN_MULTIPLE, pause_at: target * PAUSE_MULTIPLE,
    fit: recentCost === null || !(recentCost > 0) ? "unknown" : target >= recentCost ? "realistic" : "hard",
  };
}
