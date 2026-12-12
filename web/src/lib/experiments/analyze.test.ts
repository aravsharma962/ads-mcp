import { describe, it, expect } from "vitest";
import { analyzeOutcome, normalCdf, CAVEAT } from "./analyze";

describe("normalCdf", () => {
  it.each([[0, 0.5], [1.96, 0.9750021], [-1.96, 0.0249979], [1.2816, 0.8999], [2.5758, 0.995], [-3, 0.0013499], [6, 1]])("Phi(%s) = %s", (x, want) => {
    expect(normalCdf(x)).toBeCloseTo(want, 3);
  });
});

describe("analyzeOutcome: rate (two-proportion z-test)", () => {
  it("matches the textbook z for 100/1000 vs 130/1000", () => {
    const { analysis: a } = analyzeOutcome({ n: 1000, conversions: 100 }, { n: 1000, conversions: 130 }, 500);
    expect(a.z).toBeCloseTo(2.1028, 3);
    expect(a.p_value).toBeGreaterThan(0.034);
    expect(a.p_value).toBeLessThan(0.037);
    expect(a.control_value).toBeCloseTo(0.1, 9);
    expect(a.treatment_value).toBeCloseTo(0.13, 9);
    expect(a.relative_change_pct).toBeCloseTo(30, 9);
    expect(a.ci_low).toBeGreaterThan(0);
  });
  it("z = 0 and p = 1 when both arms are equal", () => {
    const { analysis: a, verdict } = analyzeOutcome({ n: 1000, conversions: 100 }, { n: 1000, conversions: 100 }, 100);
    expect(a.z).toBeCloseTo(0, 9);
    expect(a.p_value).toBeCloseTo(1, 6);
    expect(verdict).toBe("inconclusive");
  });
  it("positive when the treatment is clearly better and the sample is enough", () => {
    expect(analyzeOutcome({ n: 5000, conversions: 250 }, { n: 5000, conversions: 350 }, 1000).verdict).toBe("positive");
  });
  it("negative when the treatment is clearly worse", () => {
    expect(analyzeOutcome({ n: 5000, conversions: 350 }, { n: 5000, conversions: 250 }, 1000).verdict).toBe("negative");
  });
  it("inconclusive when the effect could be zero", () => {
    const r = analyzeOutcome({ n: 1000, conversions: 100 }, { n: 1000, conversions: 112 }, 500);
    expect(r.verdict).toBe("inconclusive");
    expect(r.analysis.reasons.join(" ")).toMatch(/includes zero/);
  });
  it("inconclusive when either arm is below the minimum sample, even for a huge effect", () => {
    const r = analyzeOutcome({ n: 5000, conversions: 100 }, { n: 400, conversions: 200 }, 1000);
    expect(r.verdict).toBe("inconclusive");
    expect(r.analysis.sample_ok).toBe(false);
    expect(r.analysis.reasons[0]).toMatch(/Not enough data/);
  });
  it("is inconclusive, never NaN, with no conversions at all", () => {
    const r = analyzeOutcome({ n: 1000, conversions: 0 }, { n: 1000, conversions: 0 }, 100);
    expect(r.verdict).toBe("inconclusive");
    expect(r.analysis.z).toBeNull();
    expect(JSON.stringify(r)).not.toMatch(/NaN|Infinity/);
  });
  it("rejects impossible numbers as inconclusive", () => {
    expect(analyzeOutcome({ n: 100, conversions: 150 }, { n: 100, conversions: 10 }, 10).verdict).toBe("inconclusive");
    expect(analyzeOutcome({ n: 0, conversions: 0 }, { n: 0, conversions: 0 }, 0).verdict).toBe("inconclusive");
  });
  it("always carries the causation caveat", () => {
    expect(analyzeOutcome({ n: 1, conversions: 0 }, { n: 1, conversions: 0 }, 0).analysis.caveat).toBe(CAVEAT);
    expect(CAVEAT).toMatch(/correlation is not causation/i);
  });
});

describe("analyzeOutcome: cost (lower is better)", () => {
  const arm = (spend: number, conversions: number, n = 5000) => ({ n, conversions, spend });
  it("positive when cost per result clearly falls", () => {
    const r = analyzeOutcome(arm(50000, 100), arm(30000, 100), 1000, { kind: "cost" });
    expect(r.analysis.relative_change_pct).toBeCloseTo(-40, 6);
    expect(r.analysis.ci_high!).toBeLessThan(0);
    expect(r.verdict).toBe("positive");
  });
  it("negative when cost per result clearly rises", () => {
    expect(analyzeOutcome(arm(30000, 100), arm(50000, 100), 1000, { kind: "cost" }).verdict).toBe("negative");
  });
  it("inconclusive with few conversions (wide interval)", () => {
    const r = analyzeOutcome(arm(5000, 10), arm(4500, 10), 1000, { kind: "cost" });
    expect(r.verdict).toBe("inconclusive");
    expect(r.analysis.ci_low!).toBeLessThan(0);
    expect(r.analysis.ci_high!).toBeGreaterThan(0);
  });
  it("interval is wider with fewer conversions", () => {
    const wide = analyzeOutcome(arm(5000, 10), arm(4500, 10), 0, { kind: "cost" }).analysis;
    const narrow = analyzeOutcome(arm(50000, 100), arm(45000, 100), 0, { kind: "cost" }).analysis;
    expect(wide.ci_high! - wide.ci_low!).toBeGreaterThan(narrow.ci_high! - narrow.ci_low!);
  });
  it("is inconclusive without spend or conversions", () => {
    expect(analyzeOutcome({ n: 5000, conversions: 0, spend: 100 }, arm(100, 10), 100, { kind: "cost" }).verdict).toBe("inconclusive");
    expect(analyzeOutcome({ n: 5000, conversions: 5 }, arm(100, 10), 100, { kind: "cost" }).verdict).toBe("inconclusive");
  });
});

describe("analyzeOutcome: ratio (ROAS, higher is better)", () => {
  it("positive when ROAS clearly rises", () => {
    const r = analyzeOutcome({ n: 5000, conversions: 100, spend: 10000, value: 30000 }, { n: 5000, conversions: 100, spend: 10000, value: 45000 }, 1000, { kind: "ratio" });
    expect(r.analysis.control_value).toBeCloseTo(3, 9);
    expect(r.analysis.treatment_value).toBeCloseTo(4.5, 9);
    expect(r.verdict).toBe("positive");
  });
  it("needs revenue", () => {
    expect(analyzeOutcome({ n: 5000, conversions: 100, spend: 10000 }, { n: 5000, conversions: 100, spend: 10000 }, 1, { kind: "ratio" }).verdict).toBe("inconclusive");
  });
});

describe("analyzeOutcome: guardrails", () => {
  const win = [{ n: 5000, conversions: 250 }, { n: 5000, conversions: 350 }] as const;
  const g = [{ name: "Frequency", higher_is_better: false, max_worsen_pct: 10 }];
  it("a breached guardrail turns a win into inconclusive", () => {
    const r = analyzeOutcome(win[0], win[1], 1000, { guardrails: g, guardrail_values: [{ name: "Frequency", control: 2, treatment: 2.5 }] });
    expect(r.verdict).toBe("inconclusive");
    expect(r.analysis.guardrail_breaches).toEqual(["Frequency"]);
  });
  it("a guardrail within its limit does not block a win", () => {
    const r = analyzeOutcome(win[0], win[1], 1000, { guardrails: g, guardrail_values: [{ name: "Frequency", control: 2, treatment: 2.1 }] });
    expect(r.verdict).toBe("positive");
  });
  it("a missing guardrail value means the win cannot be trusted", () => {
    const r = analyzeOutcome(win[0], win[1], 1000, { guardrails: g, guardrail_values: [] });
    expect(r.verdict).toBe("inconclusive");
    expect(r.analysis.missing_guardrails).toEqual(["Frequency"]);
  });
  it("a loss stays a loss even when a guardrail is breached", () => {
    const r = analyzeOutcome(win[1], win[0], 1000, { guardrails: g, guardrail_values: [{ name: "Frequency", control: 2, treatment: 3 }] });
    expect(r.verdict).toBe("negative");
  });
  it("higher-is-better guardrails breach when the value falls too far", () => {
    const hg = [{ name: "CTR", higher_is_better: true, max_worsen_pct: 5 }];
    const r = analyzeOutcome(win[0], win[1], 1000, { guardrails: hg, guardrail_values: [{ name: "CTR", control: 2, treatment: 1.8 }] });
    expect(r.analysis.guardrail_breaches).toEqual(["CTR"]);
  });
});
