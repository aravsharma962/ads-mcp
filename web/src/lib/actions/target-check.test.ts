import { describe, expect, it } from "vitest";
import { normalizeRow } from "@/lib/performance";
import { recommend } from "@/lib/recommendations/recommend";
import type { BusinessType, Targets } from "@/lib/metrics";
import { computeActions } from "./verdicts";
import { DEFAULT_ACTION_RULES } from "./types";

const row = (id: string, spend: number, results: number, o: Record<string, unknown> = {}, type: BusinessType = "lead_gen") =>
  normalizeRow({ id, ad_id: id, name: id, spend, impressions: 40000, link_clicks: 600, leads: results, purchases: results, frequency: 1.8, reach: 22000, ...o }, { tracking: false, roasSource: "meta", type });
type Row = ReturnType<typeof row>;
const run = (recent: Row[], previous: Row[] = [], type: BusinessType = "lead_gen", targets: Targets = { cpl: { min: null, max: 400 } }) => {
  const actions = computeActions({ type, recent, previous, rules: DEFAULT_ACTION_RULES, targets, currency: "INR" });
  const recs = recommend({ actions, rules: DEFAULT_ACTION_RULES, touched: new Map(), now: Date.now() }).recommendations;
  return (id: string) => ({ ...actions.find((a) => a.ad_id === id)!, rec: recs.find((r) => r.ad_id === id)! });
};
const good = row("good", 9000, 30);   // 300 per lead

describe("target of 400 per lead", () => {
  it("the case that used to be held: expensive and empty ads are now suggested for pausing", () => {
    const at = run([row("costly", 15000, 15), row("empty", 12000, 0), good]);
    expect(at("costly").rec.action).toBe("pause");
    expect(at("costly").reasons[0]).toContain("2.5 times your target of INR 400");
    expect(at("empty").rec.action).toBe("pause");
    expect(at("empty").reasons[0]).toContain("no leads");
    expect(at("good").rec.action).toBe("scale");
  });
  it("no leads: waits below 2x, warns from 2x, suggests a pause from 3x", () => {
    const state = (spend: number) => run([row("x", spend, 0), good])("x");
    expect(state(799).target!.state).toBe("waiting");
    expect(state(800).target!.state).toBe("warning");
    expect(state(800).rec.action).toBe("hold");
    expect(state(800).rec.hold_reason).toContain("INR 1,200");
    expect(state(1199).rec.action).toBe("hold");
    expect(state(1200).rec.action).toBe("pause");
  });
  it("a slow spender adds up over both windows, but not when the earlier one had leads", () => {
    const both = run([row("x", 700, 0), good], [row("x", 700, 0)])("x");
    expect(both.rec.action).toBe("pause");
    expect(both.reasons[0]).toContain("INR 1,400 over this period and the one before");
    expect(run([row("x", 700, 0), good], [row("x", 700, 2)])("x").target!.state).toBe("waiting");
  });
  it("too costly: needs 1.5x and 8 leads", () => {
    expect(run([row("x", 4800, 8), good])("x").rec.action).toBe("pause");       // 600
    expect(run([row("x", 4200, 7), good])("x").target!.state).toBe("over_unsure"); // 600 but 7 leads
    expect(run([row("x", 4200, 7), good])("x").rec.hold_reason).toContain("only 7");
    expect(run([row("x", 8400, 20), good])("x").rec.action).toBe("hold");       // 420
  });
  it("no leads anywhere points at tracking and never suggests a pause", () => {
    const at = run([row("a", 9000, 0), row("b", 8000, 0)]);
    for (const id of ["a", "b"]) { expect(at(id).rec.action).toBe("hold"); expect(at(id).rec.hold_reason).toContain("tracking"); }
  });
  it("too few impressions is still too early", () => {
    expect(run([row("x", 5000, 0, { impressions: 500, link_clicks: 5 }), good])("x").verdict).toBe("too_early");
  });
  it("three warning signs but still on target: new creative, not a pause", () => {
    const at = run([row("x", 7000, 20, { frequency: 3.4, link_clicks: 300 })], [row("x", 4000, 20)]);   // 200 -> 350 per lead
    expect(at("x").signals).toEqual({ frequency: true, ctr_drop: true, cost_rise: true });
    expect(at("x").verdict).toBe("refresh_creative");
    expect(at("x").rec.action).toBe("hold");
  });
  it("without a target nothing changes", () => {
    const x = run([row("x", 12000, 0), good], [], "lead_gen", {})("x");
    expect(x.target).toBeUndefined();
    expect(x.rec.action).toBe("hold");
  });
});

describe("e-commerce uses the ROAS target", () => {
  const t: Targets = { roas: { min: 4, max: null } };
  const sale = (id: string, spend: number, n: number, value: number) => row(id, spend, n, { purchase_value: value }, "ecommerce");
  it("turns ROAS into the most a sale can cost", () => {
    // 2,000 average sale at ROAS 4 = 500 per sale
    const at = run([sale("good", 5000, 20, 40000), sale("empty", 1500, 0, 0), sale("ok", 1400, 0, 0)], [], "ecommerce", t);
    expect(at("empty").target!.limit).toBeCloseTo(500);
    expect(at("empty").rec.action).toBe("pause");
    expect(at("empty").reasons[0]).toContain("ROAS target");
    expect(at("ok").rec.action).toBe("hold");
  });
  it("no sale value known: no target check, no pause", () => {
    const x = run([sale("x", 9000, 0, 0)], [], "ecommerce", t)("x");
    expect(x.target).toBeUndefined();
    expect(x.rec.action).toBe("hold");
  });
});
