import { describe, it, expect } from "vitest";
import { EXPONENTS, buildBaseline, checkFeasibility, costPerResultAt, forecast, requiredSpend, resultsAt } from "./forecast";
import type { Baseline, GrowthConfig } from "./types";

const base = (o: Partial<Baseline> = {}): Baseline => ({ window_days: 7, currency: "INR", daily_spend: 3000, daily_results: 10, cost_per_result: 300, value_per_result: null, data_ok: true, ...o });
const cfg = (o: Partial<GrowthConfig> = {}): GrowthConfig => ({ multiplier: 5, objective: "qualified_leads", horizon_days: 90, max_spend: 30000, risk: "medium", ...o });

describe("cost curve", () => {
  it("matches the PRD example: 3,000/day at 300 per lead -> 30,000/day at about 500 per lead", () => {
    const c = costPerResultAt(300, 3000, 30000, EXPONENTS.expected)!;
    expect(c).toBeGreaterThan(490);
    expect(c).toBeLessThan(510);
    const r = resultsAt(300, 3000, 30000, EXPONENTS.expected)!;
    expect(r).toBeGreaterThan(58);
    expect(r).toBeLessThan(62);   // about 60 leads, not 100
  });
  it("stays at the baseline when spend does not change", () => {
    for (const e of Object.values(EXPONENTS)) expect(costPerResultAt(300, 3000, 3000, e)).toBeCloseTo(300, 9);
  });
  it("property: more spend never gives fewer results, and costs never fall", () => {
    for (const e of Object.values(EXPONENTS)) {
      let prevR = -1, prevC = 0;
      for (let s = 100; s <= 1_000_000; s *= 1.7) {
        const r = resultsAt(300, 3000, s, e)!;
        const c = costPerResultAt(300, 3000, s, e)!;
        expect(r).toBeGreaterThanOrEqual(0);
        expect(r).toBeGreaterThan(prevR);
        expect(c).toBeGreaterThanOrEqual(prevC);
        prevR = r; prevC = c;
      }
    }
  });
  it("is unavailable (null), never NaN or Infinity, on bad input", () => {
    for (const bad of [0, -1, NaN, Infinity]) {
      expect(costPerResultAt(bad, 3000, 5000, 0.2)).toBeNull();
      expect(costPerResultAt(300, bad, 5000, 0.2)).toBeNull();
      expect(requiredSpend(300, 3000, bad, 0.2)).toBeNull();
    }
    expect(costPerResultAt(300, 3000, 0, 0.2)).toBeNull();
    expect(resultsAt(300, 3000, 0, 0.2)).toBe(0);
    expect(requiredSpend(300, 3000, 50, 1)).toBeNull();
  });
  it("requiredSpend inverts resultsAt", () => {
    for (const e of Object.values(EXPONENTS)) {
      const s = requiredSpend(300, 3000, 50, e)!;
      expect(resultsAt(300, 3000, s, e)).toBeCloseTo(50, 6);
    }
  });
});

describe("buildBaseline", () => {
  it("turns window totals into per-day numbers", () => {
    const b = buildBaseline({ spend: 21000, results: 70, revenue: 140000, windowDays: 7, currency: "INR" });
    expect(b).toMatchObject({ daily_spend: 3000, daily_results: 10, cost_per_result: 300, value_per_result: 2000, data_ok: true });
  });
  it("marks zero spend or zero results as unusable with a reason", () => {
    expect(buildBaseline({ spend: 0, results: 0, revenue: 0, windowDays: 7, currency: "INR" })).toMatchObject({ data_ok: false, cost_per_result: null });
    const noRes = buildBaseline({ spend: 500, results: 0, revenue: 0, windowDays: 7, currency: "INR" });
    expect(noRes.data_ok).toBe(false);
    expect(noRes.reason).toMatch(/no results/i);
    expect(buildBaseline({ spend: NaN, results: -3, revenue: Infinity, windowDays: 0, currency: "INR" }).data_ok).toBe(false);
  });
});

describe("forecast", () => {
  it("is unavailable without usable data", () => {
    expect(forecast(null, cfg())).toMatchObject({ available: false });
    expect(forecast(base({ data_ok: false, reason: "No spend" }), cfg())).toEqual({ available: false, reason: "No spend" });
    expect(forecast(base({ cost_per_result: null }), cfg())).toMatchObject({ available: false });
  });
  it("gives three scenarios ordered conservative <= expected <= optimistic in results at max spend", () => {
    const f = forecast(base(), cfg());
    if (!f.available) throw new Error("expected a forecast");
    expect(f.scenarios.map((s) => s.key)).toEqual(["conservative", "expected", "optimistic"]);
    const [c, e, o] = f.scenarios.map((s) => s.at_max.results);
    expect(c).toBeLessThan(e);
    expect(e).toBeLessThan(o);
    expect(f.target).toMatchObject({ multiplier: 5, daily_results: 50, monthly_results: 1500 });
    for (const s of f.scenarios) {
      expect(s.assumptions.length).toBeGreaterThan(0);
      expect(s.uncertainty.length).toBeGreaterThan(0);
    }
    expect(f.attribution_note).toMatch(/attribution/i);
    expect(f.disclaimer).toMatch(/not promises/i);
    expect(JSON.stringify(f)).not.toMatch(/NaN|Infinity/);
  });
  it("has an increasing curve ending at the maximum spend", () => {
    const f = forecast(base(), cfg({ max_spend: 12000 }));
    if (!f.available) throw new Error("expected a forecast");
    const pts = f.scenarios[1].curve;
    expect(pts[0].spend).toBe(3000);
    expect(pts[pts.length - 1].spend).toBe(12000);
    for (let i = 1; i < pts.length; i++) expect(pts[i].results).toBeGreaterThan(pts[i - 1].results);
  });
  it("computes revenue and roas at max spend only when revenue data exists", () => {
    const withValue = forecast(base({ value_per_result: 2000 }), cfg());
    const without = forecast(base(), cfg());
    if (!withValue.available || !without.available) throw new Error("x");
    expect(withValue.scenarios[1].at_max.revenue).toBeGreaterThan(0);
    expect(withValue.scenarios[1].at_max.roas).toBeGreaterThan(0);
    expect(without.scenarios[1].at_max.revenue).toBeNull();
    expect(without.scenarios[1].at_max.roas).toBeNull();
  });
  it("marginal CPA is unavailable when spend is not above baseline", () => {
    const f = forecast(base(), cfg({ max_spend: 3000 }));
    if (!f.available) throw new Error("x");
    expect(f.scenarios[1].at_max.marginal_cpa).toBeNull();
  });
});

describe("checkFeasibility", () => {
  const run = (b: Baseline, c: GrowthConfig) => checkFeasibility(b, c, forecast(b, c));
  it("unknown without data", () => {
    expect(run(base({ data_ok: false, reason: "No spend" }), cfg()).achievable).toBe("unknown");
  });
  it("yes when even the conservative case fits the limits", () => {
    const r = run(base(), cfg({ multiplier: 2, max_spend: 1_000_000 }));
    expect(r.achievable).toBe("yes");
    expect(r.reasons.join(" ")).toMatch(/not a guarantee/i);
  });
  it("no when even the optimistic case needs more than the maximum spend", () => {
    const r = run(base(), cfg({ multiplier: 20, max_spend: 5000 }));
    expect(r.achievable).toBe("no");
    expect(r.reasons.join(" ")).toMatch(/above your maximum/);
  });
  it("unknown when only the conservative or expected case fails", () => {
    const b = base();
    const c = cfg({ multiplier: 5, max_spend: requiredSpendFor(b, 5, "expected") * 1.05 });
    const r = run(b, c);
    expect(r.achievable).toBe("unknown");
  });
  it("no when the target cost per result cannot be met", () => {
    const r = run(base(), cfg({ multiplier: 5, max_spend: 1_000_000, target_cpa: 310 }));
    expect(r.achievable).toBe("no");
    expect(r.reasons.join(" ")).toMatch(/above your target/);
  });
  it("no when the goal exceeds capacity, whatever the spend", () => {
    const r = run(base(), cfg({ multiplier: 5, max_spend: 1_000_000, capacity_per_month: 500 }));
    expect(r.achievable).toBe("no");
    expect(r.reasons[0]).toMatch(/capacity/i);
  });
  it("cannot check ROAS without revenue data, so it never says yes", () => {
    const r = run(base(), cfg({ multiplier: 2, max_spend: 1_000_000, min_roas: 3 }));
    expect(r.achievable).toBe("unknown");
    expect(r.reasons.join(" ")).toMatch(/no revenue data/i);
  });
  it("checks ROAS when revenue data exists", () => {
    const r = run(base({ value_per_result: 400 }), cfg({ multiplier: 5, max_spend: 1_000_000, min_roas: 2 }));
    expect(r.achievable).toBe("no");
    expect(r.reasons.join(" ")).toMatch(/ROAS would be/);
  });
  it("profit goals are unknown until a margin exists", () => {
    const r = run(base(), cfg({ objective: "profit" }));
    expect(r.achievable).toBe("unknown");
    expect(r.reasons[0]).toMatch(/margin/i);
  });
});

function requiredSpendFor(b: Baseline, mult: number, key: keyof typeof EXPONENTS) {
  return requiredSpend(b.cost_per_result!, b.daily_spend, b.daily_results * mult, EXPONENTS[key])!;
}
