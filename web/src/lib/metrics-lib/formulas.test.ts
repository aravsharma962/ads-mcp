import { describe, it, expect } from "vitest";
import { cpl, cpa, roas, marginalCpa, contributionProfit, leadsForBudget } from "./formulas";

const U = { ok: false, reason: "unavailable" };

describe("ratio metrics", () => {
  it("computes cpl, cpa and roas", () => {
    expect(cpl(9000, 25)).toEqual({ ok: true, value: 360 });
    expect(cpa(1000, 4)).toEqual({ ok: true, value: 250 });
    expect(roas(5000, 1000)).toEqual({ ok: true, value: 5 });
  });
  it("zero numerator is a valid 0 (e.g. no revenue)", () => {
    expect(roas(0, 1000)).toEqual({ ok: true, value: 0 });
  });
  it.each([0, -1, NaN, Infinity, null, undefined])("denominator %s is unavailable", (d) => {
    expect(cpl(100, d as number)).toEqual(U);
    expect(cpa(100, d as number)).toEqual(U);
    expect(roas(100, d as number)).toEqual(U);
    expect(marginalCpa(100, d as number)).toEqual(U);
  });
  it.each([NaN, Infinity, -5, null, undefined])("numerator %s is unavailable", (n) => {
    expect(cpl(n as number, 10)).toEqual(U);
  });
  it("huge ratio overflowing to Infinity is unavailable", () => {
    expect(cpl(Number.MAX_VALUE, 1e-300)).toEqual(U);
  });
});

describe("PRD s.12 illustration", () => {
  it("3000/day at 300 CPL = 10 leads, 30000/day at 500 CPL = 60 leads (not 100)", () => {
    expect(leadsForBudget(3000, 300)).toEqual({ ok: true, value: 10 });
    expect(leadsForBudget(30000, 500)).toEqual({ ok: true, value: 60 });
    expect(leadsForBudget(30000, 500)).not.toEqual({ ok: true, value: 100 });
  });
  it("marginal CPA of the scale-up is higher than average CPA", () => {
    // +27000 spend yields +50 leads => 540 per incremental lead
    expect(marginalCpa(27000, 50)).toEqual({ ok: true, value: 540 });
    const avg = cpl(30000, 60);
    expect(avg).toEqual({ ok: true, value: 500 });
  });
  it("marginal CPA is unavailable with no incremental conversions", () => {
    expect(marginalCpa(5000, 0)).toEqual(U);
  });
});

describe("contributionProfit", () => {
  it("revenue * margin - cost", () => {
    expect(contributionProfit(10000, 3000, 0.5)).toEqual({ ok: true, value: 2000 });
  });
  it("can be negative", () => {
    expect(contributionProfit(1000, 3000, 0.5)).toEqual({ ok: true, value: -2500 });
  });
  it("missing or invalid margin blocks a profit claim", () => {
    expect(contributionProfit(10000, 3000)).toEqual(U);
    expect(contributionProfit(10000, 3000, null)).toEqual(U);
    expect(contributionProfit(10000, 3000, 0)).toEqual(U);
    expect(contributionProfit(10000, 3000, 1.2)).toEqual(U);
    expect(contributionProfit(10000, 3000, NaN)).toEqual(U);
  });
  it("invalid revenue or cost is unavailable", () => {
    expect(contributionProfit(NaN, 1, 0.5)).toEqual(U);
    expect(contributionProfit(1, -1, 0.5)).toEqual(U);
    expect(contributionProfit(null, 1, 0.5)).toEqual(U);
  });
});
