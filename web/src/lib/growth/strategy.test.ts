import { describe, it, expect } from "vitest";
import { advise, budgetUnits, TEST_SHARE, type AdviceInput } from "./strategy";
import { buildBaseline, forecast } from "./forecast";
import type { AdAction, Confidence, Verdict } from "@/lib/actions/types";
import type { GrowthConfig } from "./types";

const cfg = (o: Partial<GrowthConfig> = {}): GrowthConfig => ({ multiplier: 2, objective: "qualified_leads", horizon_days: 90, max_spend: 30000, risk: "medium", ...o });
const ad = (id: string, o: { verdict?: Verdict; conf?: Confidence; spend?: number; results?: number; adset?: string | null; camp?: string | null; sig?: Partial<AdAction["signals"]> } = {}): AdAction => {
  const spend = o.spend ?? 1000, results = o.results ?? 10;
  return {
    ad_id: id, name: `Ad ${id}`, thumbnail_url: null, campaign_id: o.camp === undefined ? "c1" : o.camp, adset_id: o.adset === undefined ? `s-${id}` : o.adset,
    verdict: o.verdict ?? "keep_watch", confidence: o.conf ?? "high", reasons: [], signals: { frequency: false, ctr_drop: false, cost_rise: false, ...o.sig }, suggestion: "",
    recent: { spend, impressions: 20000, link_clicks: 300, results, frequency: 1.5, ctr: 1.5, cost_per_result: results > 0 ? spend / results : null },
    previous: { spend, impressions: 20000, link_clicks: 300, results, frequency: 1.5, ctr: 1.5, cost_per_result: results > 0 ? spend / results : null },
  };
};
const baseline = buildBaseline({ spend: 21000, results: 70, revenue: 0, windowDays: 7, currency: "INR" });
const input = (actions: AdAction[], o: Partial<AdviceInput> & { config?: GrowthConfig } = {}): AdviceInput => {
  const config = o.config ?? cfg();
  return { actions, baseline: o.baseline === undefined ? baseline : o.baseline, config, forecast: forecast(o.baseline === undefined ? baseline : o.baseline, config), dataFresh: o.dataFresh ?? true, ...("actions" in o ? {} : {}) };
};
const get = (s: ReturnType<typeof advise>, id: string) => s.find((x) => x.id === id)!;

describe("advise", () => {
  it("always returns the five strategies, advice only", () => {
    const s = advise(input([ad("a")]));
    expect(s.map((x) => x.id).sort()).toEqual(["fatigue", "hold", "horizontal", "reallocation", "vertical"]);
  });
  it("vertical: suggested for a stable scale ad when marginal cost is within the target", () => {
    const s = advise(input([ad("a", { verdict: "scale", spend: 500, results: 10 })], { config: cfg({ target_cpa: 1000 }) }));
    expect(get(s, "vertical").status).toBe("suggested");
    expect(get(s, "vertical").detail).toMatch(/within your target/);
  });
  it("vertical: not now when the marginal cost is above the target", () => {
    const s = advise(input([ad("a", { verdict: "scale" })], { config: cfg({ target_cpa: 310 }) }));
    expect(get(s, "vertical").status).toBe("not_now");
    expect(get(s, "vertical").detail).toMatch(/lose money at the margin/);
  });
  it("vertical: low-confidence scale ads are ignored", () => {
    expect(get(advise(input([ad("a", { verdict: "scale", conf: "low" })])), "vertical").status).toBe("not_now");
  });
  it("vertical: with no target it still asks for small steps", () => {
    const s = get(advise(input([ad("a", { verdict: "scale" })])), "vertical");
    expect(s.status).toBe("suggested");
    expect(s.detail).toMatch(/small steps/);
  });
  it("fatigue: lists ads with frequency or CTR signals", () => {
    const s = get(advise(input([ad("a", { sig: { frequency: true } }), ad("b", { sig: { ctr_drop: true } }), ad("c")])), "fatigue");
    expect(s.status).toBe("suggested");
    expect(s.evidence.join(" ")).toContain("Ad a");
    expect(s.evidence.join(" ")).toContain("Ad b");
    expect(s.evidence.join(" ")).not.toContain("Ad c");
  });
  it("hold: stale data, no baseline, rising costs and near capacity each trigger it", () => {
    expect(get(advise(input([ad("a")], { dataFresh: false })), "hold").status).toBe("suggested");
    expect(get(advise(input([ad("a")], { baseline: null })), "hold").status).toBe("suggested");
    expect(get(advise(input([ad("a", { sig: { cost_rise: true } }), ad("b")])), "hold").evidence.join(" ")).toMatch(/rising/);
    expect(get(advise(input([ad("a")], { config: cfg({ capacity_per_month: 320 }) })), "hold").evidence.join(" ")).toMatch(/fulfil/);
    expect(get(advise(input([ad("a")])), "hold").status).toBe("not_now");
  });
  it("horizontal: uses the risk-based test share and is suggested for big goals", () => {
    const s = get(advise(input([ad("a")], { config: cfg({ multiplier: 10, risk: "high", max_spend: 10000 }) })), "horizontal");
    expect(s.status).toBe("suggested");
    expect(s.detail).toContain(`${(10000 * TEST_SHARE.high).toLocaleString("en-US")}`);
    expect(s.detail).toMatch(/not a universal rule/);
  });
});

describe("reallocation and double counting", () => {
  it("counts each ad set once even with several ads in it", () => {
    const units = budgetUnits([ad("a", { adset: "S1", spend: 400, results: 4 }), ad("b", { adset: "S1", spend: 600, results: 6 }), ad("c", { adset: "S2", spend: 1000, results: 2 })]);
    expect(units).toHaveLength(2);
    const s1 = units.find((u) => u.key === "adset:S1")!;
    expect(s1.spend).toBe(1000);
    expect(s1.results).toBe(10);
    expect(s1.cpr).toBe(100);
  });
  it("falls back to campaign then ad when there is no ad set", () => {
    const u = budgetUnits([ad("a", { adset: null, camp: "C9" }), ad("b", { adset: null, camp: null })]);
    expect(u.map((x) => x.key).sort()).toEqual(["ad:b", "campaign:C9"]);
  });
  it("ignores ads with no spend", () => {
    expect(budgetUnits([ad("a", { spend: 0, results: 0 })])).toEqual([]);
  });
  it("suggests moving money when one ad set is clearly cheaper with enough confidence", () => {
    const s = get(advise(input([ad("a", { adset: "S1", spend: 1000, results: 20 }), ad("b", { adset: "S2", spend: 1000, results: 5 })])), "reallocation");
    expect(s.status).toBe("suggested");
    expect(s.detail).toMatch(/from ad set S2 to ad set S1/);
    expect(s.detail).toMatch(/counted once/);
  });
  it("two ads in the SAME ad set never trigger a move between themselves", () => {
    const s = get(advise(input([ad("a", { adset: "S1", spend: 1000, results: 20 }), ad("b", { adset: "S1", spend: 1000, results: 2 })])), "reallocation");
    expect(s.status).toBe("not_now");
  });
  it("does nothing for a small gap or low confidence", () => {
    expect(get(advise(input([ad("a", { adset: "S1", results: 10 }), ad("b", { adset: "S2", results: 9 })])), "reallocation").status).toBe("not_now");
    expect(get(advise(input([ad("a", { adset: "S1", conf: "low", results: 20 }), ad("b", { adset: "S2", conf: "low", results: 2 })])), "reallocation").status).toBe("not_now");
  });
  it("a unit with spend and no results counts as the worst", () => {
    const s = get(advise(input([ad("a", { adset: "S1", spend: 500, results: 20 }), ad("b", { adset: "S2", spend: 1000, results: 0 })])), "reallocation");
    expect(s.status).toBe("suggested");
    expect(s.evidence.join(" ")).toMatch(/no results/);
  });
});
