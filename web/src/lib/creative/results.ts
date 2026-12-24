import type { ActionsData } from "@/lib/actions/data";
import { accountCostLimit, checkCost } from "@/lib/actions/target-check";
import type { AdAction, PeriodStats } from "@/lib/actions/types";
import { resultLabel } from "@/lib/actions/verdicts";
import type { BusinessType } from "@/lib/metrics";
import { WORKED_MIN_RESULTS } from "./worked";
import type { ConceptResult, ConceptResultsResponse, LinkRow } from "./concept-types";

function add(list: PeriodStats[]): PeriodStats {
  const spend = list.reduce((s, p) => s + p.spend, 0), results = list.reduce((s, p) => s + p.results, 0);
  return {
    spend, results, impressions: list.reduce((s, p) => s + p.impressions, 0), link_clicks: list.reduce((s, p) => s + p.link_clicks, 0),
    frequency: null, ctr: null, cost_per_result: results > 0 ? spend / results : null,
  };
}

/** Adds up the ads of each concept and judges the total with the same rules as a single ad. Pure; changes nothing. */
export function conceptResults(type: BusinessType, d: ActionsData, conceptIds: string[], links: LinkRow[]): Omit<ConceptResultsResponse, "set_up"> {
  const limit = accountCostLimit({ type, targets: d.targets, rows: [...d.recent.rows, ...d.previous.rows] });
  const anyResults = d.actions.some((a) => a.recent.results > 0 || a.previous.results > 0);
  const conceptOf = new Map(links.map((l) => [l.ad_id, l.concept_id]));
  const known = new Set(conceptIds);
  const byConcept = new Map<string, AdAction[]>();
  const unlinked: ConceptResultsResponse["unlinked"] = [];
  for (const a of d.actions) {
    const c = conceptOf.get(a.ad_id);
    if (c && known.has(c)) byConcept.set(c, [...(byConcept.get(c) ?? []), a]);
    else unlinked.push({ ad_id: a.ad_id, name: a.name, spend: a.recent.spend });
  }
  const results: ConceptResult[] = [...byConcept].map(([concept_id, ads]) => {
    const recent = add(ads.map((a) => a.recent)), previous = add(ads.map((a) => a.previous));
    return {
      concept_id, ads: ads.map((a) => ({ ad_id: a.ad_id, name: a.name })), spend: recent.spend, results: recent.results, cost: recent.cost_per_result,
      state: limit === null ? null : checkCost({ limit, recent, previous, anyResults }).state,
    };
  });
  // Cheapest result first, then the ones with no result, biggest spend first.
  results.sort((a, b) => (a.cost ?? Infinity) === (b.cost ?? Infinity) ? b.spend - a.spend : (a.cost ?? Infinity) - (b.cost ?? Infinity));
  unlinked.sort((a, b) => b.spend - a.spend);
  return { ad_account: d.adAccount, currency: d.currency, result_label: resultLabel(type), limit, days: d.rules.window_days, results, unlinked: unlinked.slice(0, 100) };
}

/** Ads and concepts with enough results at or under the target. */
export function whatWorked(d: ActionsData, r: Pick<ConceptResultsResponse, "results">): { conceptIds: string[]; adNames: string[] } {
  return {
    conceptIds: r.results.filter((c) => c.state === "on_target" && c.results >= WORKED_MIN_RESULTS).map((c) => c.concept_id).slice(0, 3),
    adNames: d.actions.filter((a) => a.target?.state === "on_target" && a.recent.results >= WORKED_MIN_RESULTS)
      .sort((a, b) => (a.recent.cost_per_result ?? 0) - (b.recent.cost_per_result ?? 0)).slice(0, 5).map((a) => a.name.slice(0, 150)),
  };
}
