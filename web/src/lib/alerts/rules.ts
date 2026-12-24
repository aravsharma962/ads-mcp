import { z } from "zod";
import { shortMoney } from "@/components/today/money";

/** Own rules, as a sentence. Safe to use in the browser: no server code here. A rule only tells; it never changes Meta. */
export const METRICS = ["cost", "spend", "results", "frequency", "ctr"] as const;
export const DIRECTIONS = ["above", "below"] as const;
export const UNITS = ["number", "x_target"] as const;
export const PERIODS = ["today", "yesterday", "last_3d", "last_7d"] as const;
export const SCOPES = ["ad", "account"] as const;
export const MAX_RULES = 20;
export type Metric = (typeof METRICS)[number];
export type Period = (typeof PERIODS)[number];
export type Noun = "lead" | "signup" | "purchase";

const amount = z.number().finite().positive().max(10_000_000);
export const RuleBody = z.object({
  metric: z.enum(METRICS), direction: z.enum(DIRECTIONS), value: amount, unit: z.enum(UNITS), period: z.enum(PERIODS), scope: z.enum(SCOPES),
  min_spend: amount.nullable(), min_spend_unit: z.enum(UNITS), suggest_pause: z.boolean(), enabled: z.boolean(),
}).strict().superRefine((r, ctx) => {
  const no = (message: string) => ctx.addIssue({ code: "custom", message });
  if (r.period === "today" && !(r.metric === "spend" && r.direction === "above")) no("Today is not over yet, so it can only be used for \"spend is above\". Choose yesterday or a longer time.");
  if (r.unit === "x_target" && r.metric !== "cost" && r.metric !== "spend") no("Only cost and spend can be compared with the target.");
  if (r.unit === "x_target" && r.value > 100) no("Use a number of times from 0.1 to 100.");
  if (r.min_spend !== null && r.min_spend_unit === "x_target" && r.min_spend > 100) no("Use a number of times from 0.1 to 100.");
  if (r.metric === "frequency" && r.scope !== "ad") no("How often people see an ad can only be checked for each ad.");
  if (r.metric === "ctr" && r.value > 100) no("A click rate is a percentage up to 100.");
  if (r.metric === "frequency" && r.value > 50) no("Enter a number of times up to 50.");
  if (r.metric === "results" && !Number.isInteger(r.value)) no("Enter a whole number.");
  if (r.suggest_pause && r.scope !== "ad") no("A pause can only be suggested for one ad. Choose \"each ad\".");
  if (r.suggest_pause && !isBadNews(r)) no("A pause can only be suggested when something goes wrong, for example a cost above a limit.");
});
export type RuleInput = z.infer<typeof RuleBody>;
export type Rule = RuleInput & { id: string };

/** High cost, spend or repetition, or low results and clicks. */
export const isBadNews = (r: { metric: Metric; direction: "above" | "below" }): boolean =>
  r.metric === "results" || r.metric === "ctr" ? r.direction === "below" : r.direction === "above";
export const needsTarget = (r: Pick<RuleInput, "unit" | "min_spend" | "min_spend_unit">): boolean =>
  r.unit === "x_target" || (r.min_spend !== null && r.min_spend_unit === "x_target");

export const PERIOD_TEXT: Record<Period, string> = { today: "today", yesterday: "yesterday", last_3d: "the last 3 days", last_7d: "the last 7 days" };
export const metricText = (m: Metric, noun: Noun): string =>
  ({ cost: `cost per ${noun}`, spend: "spend", results: `number of ${noun}s`, frequency: "times each person saw it", ctr: "click rate" })[m];
const times = (n: number) => `${n} times the target`;

/** The rule in one plain sentence. */
export function ruleSentence(r: RuleInput, noun: Noun, currency: string): string {
  const money = (n: number) => shortMoney(n, currency);
  const value = r.unit === "x_target" ? times(r.value) : r.metric === "cost" || r.metric === "spend" ? money(r.value) : r.metric === "ctr" ? `${r.value}%` : String(r.value);
  const min = r.min_spend === null ? "" : ` and spend is at least ${r.min_spend_unit === "x_target" ? times(r.min_spend) : money(r.min_spend)}`;
  const over = r.period === "today" || r.period === "yesterday" ? PERIOD_TEXT[r.period] : `over ${PERIOD_TEXT[r.period]}`;
  return `When ${metricText(r.metric, noun)} is ${r.direction} ${value} ${over}${min}, tell me${r.suggest_pause ? " and suggest pausing" : ""}. ${r.scope === "ad" ? "Checked for each ad." : "Checked for the whole account."}`;
}

const base: RuleInput = { metric: "cost", direction: "above", value: 1.5, unit: "x_target", period: "last_7d", scope: "ad", min_spend: null, min_spend_unit: "number", suggest_pause: false, enabled: true };
export const EMPTY_RULE: RuleInput = base;
export type Starter = { key: string; title: (noun: Noun) => string; rule: RuleInput };
/** Ready-made rules. Nothing is on until someone adds it. The minimum spend keeps single lucky or unlucky results out. */
export function starters(hasTarget: boolean): Starter[] {
  return [
    { key: "cost_high", title: (n) => `An ad's cost per ${n} is 1.5 times the target`, rule: { ...base, min_spend: 3, min_spend_unit: "x_target" } },
    { key: "no_result", title: (n) => `An ad spent 2 times the target with no ${n}`, rule: { ...base, metric: "results", direction: "below", value: 1, unit: "number", min_spend: 2, min_spend_unit: "x_target" } },
    { key: "no_results_yesterday", title: (n) => `No ${n}s yesterday although ads spent`, rule: { ...base, metric: "results", direction: "below", value: 1, unit: "number", period: "yesterday", scope: "account", min_spend: hasTarget ? 1 : null, min_spend_unit: hasTarget ? "x_target" : "number" } },
    { key: "stopped", title: () => "Ads stopped spending", rule: { ...base, metric: "spend", direction: "below", value: 1, unit: "number", period: "yesterday", scope: "account" } },
    { key: "seen_often", title: () => "People see the same ad too often", rule: { ...base, metric: "frequency", direction: "above", value: 3, unit: "number" } },
  ];
}
export const sameRule = (a: RuleInput, b: RuleInput): boolean =>
  (["metric", "direction", "value", "unit", "period", "scope", "min_spend", "min_spend_unit"] as const).every((k) => a[k] === b[k]);
