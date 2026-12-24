import { describe, it, expect } from "vitest";
import { DEFAULT_ACTION_RULES, type AdAction, type PeriodStats } from "@/lib/actions/types";
import type { ActionsData } from "@/lib/actions/data";
import { conceptResults, whatWorked } from "./results";

const p = (spend: number, results: number): PeriodStats => ({ spend, results, impressions: 5000, link_clicks: 50, frequency: 1, ctr: 1, cost_per_result: results ? spend / results : null });
const ad = (ad_id: string, spend: number, results: number, state?: string) => ({ ad_id, name: `Ad ${ad_id}`, recent: p(spend, results), previous: p(0, 0), target: state ? { state } : undefined }) as unknown as AdAction;
const data = (actions: AdAction[], cpl: number | null = 400) => ({
  actions, adAccount: true, currency: "INR", rules: DEFAULT_ACTION_RULES, targets: { cpl: { min: null, max: cpl } }, recent: { rows: [] }, previous: { rows: [] },
}) as unknown as ActionsData;
const links = [{ ad_id: "1", concept_id: "a" }, { ad_id: "2", concept_id: "a" }, { ad_id: "3", concept_id: "b" }, { ad_id: "4", concept_id: "gone" }];

describe("conceptResults", () => {
  const d = data([ad("1", 1000, 4), ad("2", 1000, 1), ad("3", 1300, 0), ad("4", 50, 0), ad("5", 90, 0)]);
  const r = conceptResults("lead_gen", d, ["a", "b", "c"], links);
  it("adds up the ads of a concept and judges the total against the target", () => {
    expect(r.results.map((x) => [x.concept_id, x.spend, x.results, x.cost, x.state])).toEqual([["a", 2000, 5, 400, "on_target"], ["b", 1300, 0, null, "wasted"]]);
    expect(r.limit).toBe(400);
  });
  it("lists ads with no concept, or whose concept was removed, biggest spend first", () => {
    expect(r.unlinked.map((u) => u.ad_id)).toEqual(["5", "4"]);
  });
  it("without a target there is a cost but no judgement", () => {
    const n = conceptResults("lead_gen", data([ad("1", 1000, 4)], null), ["a"], links);
    expect(n.limit).toBeNull();
    expect(n.results[0]).toMatchObject({ cost: 250, state: null });
  });
  it("what worked needs enough results within the target", () => {
    const w = whatWorked(data([ad("1", 1000, 8, "on_target"), ad("3", 100, 2, "on_target"), ad("5", 9000, 9, "over_far")]), r);
    expect(w).toEqual({ conceptIds: ["a"], adNames: ["Ad 1"] });
  });
});
