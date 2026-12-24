import { resultCount, resultLabel } from "@/lib/actions/verdicts";
import type { BusinessType } from "@/lib/metrics";
import type { PerfRow } from "@/lib/performance";
import { PERIODS, type Metric, type Noun, type Period, type RuleInput } from "./rules";

export type Range = { from: string; to: string };
/** The numbers behind one alert, kept so the text can be written in either language. */
export type Facts = {
  metric: Metric; direction: "above" | "below"; period: Period; /** null: a cost that cannot be worked out because there is no result. */ value: number | null;
  threshold: number; /** Set when the limit is a number of times the target. */ times: number | null; spend: number; results: number; currency: string; noun: Noun;
};
export type Hit = { ad_id: string; ad_name: string | null; spend: number; facts: Facts };

const addDays = (iso: string, n: number) => new Date(Date.parse(iso + "T00:00:00Z") + n * 86_400_000).toISOString().slice(0, 10);
/** Calendar days in the client's time zone. Only "today" includes today. */
export function periodRange(p: Period, today: string): Range {
  if (p === "today") return { from: today, to: today };
  return { from: addDays(today, p === "yesterday" ? -1 : p === "last_3d" ? -3 : -7), to: addDays(today, -1) };
}

type Line = { id: string; name: string | null; spend: number; results: number; impressions: number; clicks: number; frequency: number | null };
const line = (r: PerfRow, type: BusinessType): Line =>
  ({ id: r.ad_id ?? r.id, name: r.name, spend: r.spend, results: resultCount(r, type), impressions: r.impressions, clicks: r.link_clicks, frequency: r.frequency });

function lines(rows: PerfRow[], type: BusinessType, scope: "ad" | "account"): Line[] {
  const all = rows.map((r) => line(r, type));
  if (scope === "ad") return all;
  const t: Line = { id: "", name: null, spend: 0, results: 0, impressions: 0, clicks: 0, frequency: null };
  for (const l of all) { t.spend += l.spend; t.results += l.results; t.impressions += l.impressions; t.clicks += l.clicks; }
  return [t];
}

export type EvalInput = {
  type: BusinessType; currency: string; /** The most one result may cost; null without a target. */ limit: number | null;
  /** Ads shown fewer times than this are too new for click rate and repetition. */ minImpressions: number;
  /** Ad rows per period; a period that could not be read is missing. */ rows: Partial<Record<Period, PerfRow[]>>;
};

/** What the rule matches now, biggest spend first. null when the numbers could not be read, so nothing may be concluded. */
export function evaluateRule(rule: RuleInput, i: EvalInput): Hit[] | null {
  const rows = i.rows[rule.period], week = i.rows.last_7d;
  if (!rows || !week) return null;
  const xTarget = rule.unit === "x_target";
  if ((xTarget || (rule.min_spend !== null && rule.min_spend_unit === "x_target")) && i.limit === null) return [];   // waits for a target
  const threshold = xTarget ? rule.value * i.limit! : rule.value;
  const minSpend = rule.min_spend === null ? 0 : rule.min_spend_unit === "x_target" ? rule.min_spend * i.limit! : rule.min_spend;
  const above = rule.direction === "above";
  let list = lines(rows, i.type, rule.scope);
  if (rule.metric === "spend" && !above) {
    // "Spend is below" is only news for something that did spend in the last 7 days. An ad without spend has no row at all.
    const now = new Map(list.map((l) => [l.id, l]));
    list = lines(week, i.type, rule.scope).filter((l) => l.spend > 0).map((l) => now.get(l.id) ?? { ...l, spend: 0, results: 0 });
  } else list = list.filter((l) => l.spend > 0);

  const beyond = (v: number) => (above ? v > threshold : v < threshold);
  return list.flatMap((l): Hit[] => {
    if (l.spend < minSpend) return [];
    let value: number | null;
    switch (rule.metric) {
      case "spend": value = l.spend; break;
      case "results": value = l.results; break;
      case "frequency": value = l.impressions >= i.minImpressions ? l.frequency : null; break;
      case "ctr": value = l.impressions >= i.minImpressions ? (l.clicks / l.impressions) * 100 : null; break;
      default: value = l.results > 0 ? l.spend / l.results : null;
    }
    // Without a result the cost is at least what was spent, so spend above the limit already breaks an "above" rule.
    const hit = value !== null ? beyond(value) : rule.metric === "cost" && above && l.results === 0 && l.spend > threshold;
    if (!hit) return [];
    return [{ ad_id: l.id.slice(0, 200), ad_name: l.name, spend: l.spend, facts: {
      metric: rule.metric, direction: rule.direction, period: rule.period, value, threshold, times: xTarget ? rule.value : null,
      spend: l.spend, results: l.results, currency: i.currency, noun: resultLabel(i.type) as Noun,
    } }];
  }).sort((a, b) => b.spend - a.spend);
}

export const periodsNeeded = (rules: { period: Period }[]): Period[] => PERIODS.filter((p) => p === "last_7d" || rules.some((r) => r.period === p));
