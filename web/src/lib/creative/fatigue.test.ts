import { describe, it, expect } from "vitest";
import { computeFatigue } from "./fatigue";
import type { AdAction } from "@/lib/actions/types";

const base = { thumbnail_url: null, campaign_id: "c", adset_id: "s", suggestion: "", previous: { spend: 0, impressions: 0, link_clicks: 0, results: 0, frequency: null, ctr: null, cost_per_result: null } };
const ad = (id: string, o: { verdict?: AdAction["verdict"]; confidence?: AdAction["confidence"]; signals?: Partial<AdAction["signals"]>; spend?: number } = {}): AdAction => ({
  ...base, ad_id: id, name: `Ad ${id}`, verdict: o.verdict ?? "keep_watch", confidence: o.confidence ?? "high",
  reasons: [`reason ${id}`], signals: { frequency: false, ctr_drop: false, cost_rise: false, ...o.signals },
  recent: { spend: o.spend ?? 100, impressions: 10000, link_clicks: 100, results: 5, frequency: 2, ctr: 1, cost_per_result: 20 },
});

describe("computeFatigue", () => {
  it("none, watch and fatigued follow the number of signals", () => {
    const r = computeFatigue([
      ad("a"), ad("b", { signals: { frequency: true } }), ad("c", { signals: { frequency: true, ctr_drop: true } }),
      ad("d", { signals: { frequency: true, ctr_drop: true, cost_rise: true } }),
    ]);
    const by = Object.fromEntries(r.map((x) => [x.ad_id, x.level]));
    expect(by).toEqual({ a: "none", b: "watch", c: "fatigued", d: "fatigued" });
  });
  it("two signals on low confidence only count as watch", () => {
    const [x] = computeFatigue([ad("a", { confidence: "low", signals: { frequency: true, ctr_drop: true } })]);
    expect(x.level).toBe("watch");
  });
  it("an ad that is too early to judge is never fatigued", () => {
    const [x] = computeFatigue([ad("a", { verdict: "too_early", confidence: "low", signals: { frequency: true, ctr_drop: true, cost_rise: true } })]);
    expect(x.level).toBe("none");
    expect(x.suggestion).toMatch(/too early/i);
  });
  it("lists the signals in plain words and keeps the ad id for linking", () => {
    const [x] = computeFatigue([ad("a1", { signals: { frequency: true, cost_rise: true } })]);
    expect(x.ad_id).toBe("a1");
    expect(x.signals).toEqual(["Frequency is high", "Cost per result is rising"]);
    expect(x.reasons).toEqual(["reason a1"]);
  });
  it("suggests a new original concept for fatigued ads, never a copy of a competitor", () => {
    const [x] = computeFatigue([ad("a", { signals: { frequency: true, ctr_drop: true } })]);
    expect(x.suggestion).toMatch(/new original concept/i);
    expect(x.suggestion).not.toMatch(/competitor/i);
  });
  it("orders fatigued first, then watch, then none, and by spend within a level", () => {
    const r = computeFatigue([
      ad("n", { spend: 900 }), ad("w", { signals: { frequency: true }, spend: 50 }),
      ad("f1", { signals: { frequency: true, ctr_drop: true }, spend: 10 }), ad("f2", { signals: { frequency: true, ctr_drop: true }, spend: 500 }),
    ]);
    expect(r.map((x) => x.ad_id)).toEqual(["f2", "f1", "w", "n"]);
  });
  it("handles an empty list and does not change its input", () => {
    expect(computeFatigue([])).toEqual([]);
    const input = [ad("a", { signals: { frequency: true } })];
    const copy = JSON.stringify(input);
    computeFatigue(input);
    expect(JSON.stringify(input)).toBe(copy);
  });
});
