import { describe, it, expect } from "vitest";
import { recommend, MAX_SCALE_PCT, REDUCE_PCT, MAX_SCALES, MAX_REDUCES, MAX_PAUSES } from "./recommend";
import type { TouchedMap } from "./types";
import type { AdAction, Confidence, Verdict } from "@/lib/actions/types";
import { DEFAULT_ACTION_RULES } from "@/lib/actions/types";

const NOW = Date.parse("2026-12-08T00:00:00Z");
const DAY = 86_400_000;
const stats = (o: Partial<AdAction["recent"]> = {}) => ({ spend: 1000, impressions: 20000, link_clicks: 340, results: 20, frequency: 1.5, ctr: 1.7, cost_per_result: 50, ...o });
function ad(id: string, verdict: Verdict, confidence: Confidence, o: { recent?: Partial<AdAction["recent"]> } = {}): AdAction {
  return {
    ad_id: id, name: `Ad ${id}`, thumbnail_url: null, campaign_id: "c1", adset_id: "s1", verdict, confidence,
    reasons: [`reason for ${id}`], signals: { frequency: false, ctr_drop: false, cost_rise: false },
    recent: stats(o.recent), previous: stats(), suggestion: "x",
  };
}
const run = (actions: AdAction[], touched: TouchedMap = new Map()) => recommend({ actions, rules: DEFAULT_ACTION_RULES, touched, now: NOW });
const one = (a: AdAction, t?: TouchedMap) => run([a], t).recommendations[0];

describe("recommend: single ads", () => {
  it("is always a dry run", () => {
    expect(run([]).dry_run).toBe(true);
  });
  it("scale: high confidence scale verdict proposes +20%", () => {
    const r = one(ad("a", "scale", "high"));
    expect(r.action).toBe("scale");
    expect(r.change_pct).toBe(MAX_SCALE_PCT);
    expect(r.hold_reason).toBeNull();
    expect(r.reasons).toContain("reason for a");
  });
  it("scale: medium confidence still scales", () => {
    expect(one(ad("a", "scale", "medium")).action).toBe("scale");
  });
  it("scale: low confidence holds", () => {
    const r = one(ad("a", "scale", "low"));
    expect(r.action).toBe("hold");
    expect(r.change_pct).toBeNull();
    expect(r.hold_reason).toMatch(/low confidence/i);
  });
  it("scale: frequency near the limit holds", () => {
    const r = one(ad("a", "scale", "high", { recent: { frequency: 2.6 } })); // 0.8 * 3 = 2.4
    expect(r.action).toBe("hold");
    expect(r.hold_reason).toMatch(/frequency/i);
  });
  it("scale: frequency just under the headroom still scales", () => {
    expect(one(ad("a", "scale", "high", { recent: { frequency: 2.3 } })).action).toBe("scale");
  });
  it("pause: high confidence pauses", () => {
    const r = one(ad("a", "pause", "high"));
    expect(r.action).toBe("pause");
    expect(r.change_pct).toBeNull();
  });
  it("pause: medium confidence reduces instead", () => {
    const r = one(ad("a", "pause", "medium"));
    expect(r.action).toBe("reduce");
    expect(r.change_pct).toBe(-REDUCE_PCT);
  });
  it("pause: low confidence holds", () => {
    expect(one(ad("a", "pause", "low")).action).toBe("hold");
  });
  it("refresh_creative: medium/high reduces, low holds", () => {
    expect(one(ad("a", "refresh_creative", "high")).action).toBe("reduce");
    expect(one(ad("a", "refresh_creative", "medium")).action).toBe("reduce");
    expect(one(ad("a", "refresh_creative", "low")).action).toBe("hold");
  });
  it("keep_watch and too_early hold", () => {
    expect(one(ad("a", "keep_watch", "high")).action).toBe("hold");
    const t = one(ad("a", "too_early", "low"));
    expect(t.action).toBe("hold");
    expect(t.hold_reason).toMatch(/not enough data/i);
  });
  it("no spend in the recent window holds, whatever the verdict", () => {
    const r = one(ad("a", "pause", "high", { recent: { spend: 0 } }));
    expect(r.action).toBe("hold");
    expect(r.hold_reason).toMatch(/no spend/i);
  });
});

describe("recommend: recent changes", () => {
  it("a pause or resume in the last 7 days holds everything", () => {
    for (const action of ["pause", "resume"] as const) {
      const t: TouchedMap = new Map([["a", { action, at: NOW - 6 * DAY }]]);
      const r = one(ad("a", "scale", "high"), t);
      expect(r.action).toBe("hold");
      expect(r.hold_reason).toMatch(/last 7 days/i);
    }
  });
  it("a pause 8 days ago no longer blocks", () => {
    const t: TouchedMap = new Map([["a", { action: "pause", at: NOW - 8 * DAY }]]);
    expect(one(ad("a", "scale", "high"), t).action).toBe("scale");
  });
  it("a scale in the last 3 days holds scale and reduce", () => {
    const t: TouchedMap = new Map([["a", { action: "scale", at: NOW - 2 * DAY }]]);
    expect(one(ad("a", "scale", "high"), t).hold_reason).toMatch(/3 days/i);
    expect(one(ad("a", "refresh_creative", "high"), t).action).toBe("hold");
  });
  it("a scale in the last 3 days does not block a pause of a failing ad", () => {
    const t: TouchedMap = new Map([["a", { action: "scale", at: NOW - 2 * DAY }]]);
    expect(one(ad("a", "pause", "high"), t).action).toBe("pause");
  });
  it("a scale 4 days ago no longer blocks", () => {
    const t: TouchedMap = new Map([["a", { action: "scale", at: NOW - 4 * DAY }]]);
    expect(one(ad("a", "scale", "high"), t).action).toBe("scale");
  });
});

describe("recommend: limits per run", () => {
  it("keeps only the cheapest results among scale ads, the rest hold", () => {
    const ads = Array.from({ length: MAX_SCALES + 2 }, (_, i) => ad(`s${i}`, "scale", "high", { recent: { cost_per_result: 100 - i } }));
    const { recommendations: recs } = run(ads);
    const scaled = recs.filter((r) => r.action === "scale").map((r) => r.ad_id);
    expect(scaled).toHaveLength(MAX_SCALES);
    expect(scaled).toEqual([`s${MAX_SCALES + 1}`, `s${MAX_SCALES}`, `s${MAX_SCALES - 1}`]);
    const held = recs.filter((r) => r.action === "hold");
    expect(held).toHaveLength(2);
    expect(held[0].hold_reason).toMatch(/limit/i);
  });
  it("keeps only the highest-spend ads among reduce ads", () => {
    const ads = Array.from({ length: MAX_REDUCES + 1 }, (_, i) => ad(`r${i}`, "refresh_creative", "high", { recent: { spend: 1000 + i * 100 } }));
    const { recommendations: recs } = run(ads);
    expect(recs.filter((r) => r.action === "reduce")).toHaveLength(MAX_REDUCES);
    expect(recs.find((r) => r.ad_id === "r0")?.action).toBe("hold");
  });
  it("keeps only the highest-spend ads among pause ads", () => {
    const ads = Array.from({ length: MAX_PAUSES + 1 }, (_, i) => ad(`p${i}`, "pause", "high", { recent: { spend: 1000 + i * 100 } }));
    const { recommendations: recs } = run(ads);
    expect(recs.filter((r) => r.action === "pause")).toHaveLength(MAX_PAUSES);
    expect(recs.find((r) => r.ad_id === "p0")?.action).toBe("hold");
  });
  it("ads with no cost sort last among scale ads", () => {
    const ads = [ad("n", "scale", "high", { recent: { cost_per_result: null } }), ...Array.from({ length: MAX_SCALES }, (_, i) => ad(`s${i}`, "scale", "high", { recent: { cost_per_result: 50 + i } }))];
    expect(run(ads).recommendations.find((r) => r.ad_id === "n")?.action).toBe("hold");
  });
});

describe("recommend: output", () => {
  it("counts every action and orders pause, reduce, scale, then hold", () => {
    const out = run([ad("h", "keep_watch", "high"), ad("s", "scale", "high"), ad("r", "refresh_creative", "high"), ad("p", "pause", "high")]);
    expect(out.recommendations.map((r) => r.action)).toEqual(["pause", "reduce", "scale", "hold"]);
    expect(out.counts).toEqual({ pause: 1, reduce: 1, scale: 1, hold: 1 });
  });
  it("never proposes a change larger than the limits", () => {
    const out = run([ad("s", "scale", "high"), ad("r", "refresh_creative", "high")]);
    for (const r of out.recommendations) if (r.change_pct !== null) expect(Math.abs(r.change_pct)).toBeLessThanOrEqual(20);
    expect(out.limits).toEqual({ max_scale_pct: 20, reduce_pct: 20, max_scales: MAX_SCALES, max_reduces: MAX_REDUCES, max_pauses: MAX_PAUSES });
  });
  it("does not mutate its input", () => {
    const a = ad("a", "scale", "high");
    const copy = JSON.stringify(a);
    run([a]);
    expect(JSON.stringify(a)).toBe(copy);
  });
});
