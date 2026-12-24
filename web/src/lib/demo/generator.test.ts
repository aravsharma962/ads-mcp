import { describe, expect, it } from "vitest";
import { computeWindows } from "@/lib/actions/data";
import { computeActions } from "@/lib/actions/verdicts";
import { DEFAULT_ACTION_RULES } from "@/lib/actions/types";
import { normalizeRow } from "@/lib/performance";
import { recommend } from "@/lib/recommendations/recommend";
import { DEMO_ADS, demoOutcomes, demoRows, type DemoChange } from "./generator";

const ID = "de000000-0000-4000-8000-000000000001";
const DAY0 = "2026-12-24";
const add = (d: string, n: number) => new Date(Date.parse(d) + n * 86_400_000).toISOString().slice(0, 10);
const rows = (from: string, to: string, level: "campaign" | "adset" | "ad" = "ad", changes: DemoChange[] = [], today = DAY0, clientId = ID) =>
  demoRows({ clientId, anchor: DAY0, today, from, to, level, changes });
const F = ["spend", "impressions", "link_clicks", "landing_page_views", "leads", "reach"] as const;
const total = (rs: ReturnType<typeof rows>, f: (typeof F)[number]) => rs.reduce((s, r) => s + r[f], 0);
const verdicts = (clientId: string) => {
  const w = computeWindows(7, DAY0);
  const src = { tracking: false, roasSource: "meta", type: "lead_gen" as const };
  const get = (r: { from: string; to: string }) => rows(r.from, r.to, "ad", [], DAY0, clientId).map((x) => normalizeRow(x, src));
  const actions = computeActions({ type: "lead_gen", recent: get(w.recent), previous: get(w.previous), rules: DEFAULT_ACTION_RULES, targets: { cpl: { min: null, max: 400 } }, currency: "INR" });
  const { recommendations } = recommend({ actions, rules: DEFAULT_ACTION_RULES, touched: new Map(), now: Date.parse(DAY0) });
  return { actions: new Map(actions.map((a) => [a.ad_id, a])), rec: Object.fromEntries(recommendations.map((r) => [r.ad_id, r.action])) };
};

describe("demo numbers", () => {
  it("are the same every time and differ between clients", () => {
    expect(rows("2026-12-01", "2026-12-20")).toEqual(rows("2026-12-01", "2026-12-20"));
    expect(rows("2026-12-01", "2026-12-20", "ad", [], DAY0, "other")).not.toEqual(rows("2026-12-01", "2026-12-20"));
  });
  it("a past day never changes later on", () => {
    expect(rows("2026-12-10", "2026-12-16", "ad", [], "2027-03-01")).toEqual(rows("2026-12-10", "2026-12-16"));
  });
  it("add up across ad, ad set and campaign level", () => {
    for (const [a, b] of [["2026-12-17", "2026-12-23"], ["2026-10-01", "2026-12-24"], ["2026-12-23", "2026-12-23"]]) {
      const ad = rows(a, b), adset = rows(a, b, "adset"), camp = rows(a, b, "campaign");
      for (const f of F) { expect(total(adset, f)).toBe(total(ad, f)); expect(total(camp, f)).toBe(total(ad, f)); }
      for (const s of adset) expect(s.spend).toBe(ad.filter((r) => r.adset_id === s.id).reduce((x, r) => x + r.spend, 0));
    }
  });
  it("a range is the sum of its days, and nothing exists in the future or before the history", () => {
    const week = rows("2026-12-17", "2026-12-23");
    for (const f of F.filter((x) => x !== "reach")) {
      let s = 0;
      for (let d = 17; d <= 23; d++) s += total(rows(`2026-12-${d}`, `2026-12-${d}`), f);
      expect(s).toBe(total(week, f));
    }
    expect(rows("2026-12-25", "2027-01-30")).toEqual([]);
    expect(rows("2025-01-01", "2025-06-01")).toEqual([]);
  });
  it("are possible: leads <= visits <= clicks <= impressions, reach <= impressions, ids can never be Meta ids", () => {
    for (const r of rows("2026-09-01", "2026-12-24")) {
      expect(r.leads).toBeLessThanOrEqual(r.landing_page_views);
      expect(r.landing_page_views).toBeLessThanOrEqual(r.link_clicks);
      expect(r.link_clicks).toBeLessThan(r.impressions);
      expect(r.reach).toBeLessThanOrEqual(r.impressions);
      expect(r.id).toMatch(/^demo-/);
    }
  });
  it("tell the same story for every agency: one wasteful, one expensive, one winner, one tiring, one new", () => {
    for (let n = 0; n < 200; n++) {
      const { actions, rec } = verdicts(`client-${n}`);
      expect(rec, `client-${n}`).toEqual({ "demo-ad-1": "scale", "demo-ad-2": "pause", "demo-ad-3": "pause", "demo-ad-4": "reduce", "demo-ad-5": "hold", "demo-ad-6": "hold", "demo-ad-7": "hold" });
      expect(actions.get("demo-ad-3")!.target!.state).toBe("wasted");
      expect(actions.get("demo-ad-2")!.target!.state).toBe("over_far");
      expect(actions.get("demo-ad-4")!.verdict).toBe("refresh_creative");
      expect(actions.get("demo-ad-7")!.verdict).toBe("too_early");
    }
  });
});

describe("demo changes", () => {
  const on = "2026-12-24", later = "2027-01-05";
  const of = (id: string, from: string, to: string, changes: DemoChange[]) => rows(from, to, "ad", changes, later).find((r) => r.ad_id === id);
  it("a paused ad stops spending from the next day, earlier days stay, and resume brings it back", () => {
    const pause: DemoChange = { action: "pause", object_id: "demo-ad-3", date: on };
    expect(of("demo-ad-3", "2026-12-25", "2027-01-05", [pause])).toBeUndefined();
    expect(of("demo-ad-3", "2026-12-24", "2026-12-24", [pause])).toEqual(of("demo-ad-3", "2026-12-24", "2026-12-24", []));
    const back = [pause, { action: "resume", object_id: "demo-ad-3", date: "2026-12-28" } as DemoChange];
    expect(of("demo-ad-3", "2026-12-25", "2026-12-28", back)).toBeUndefined();
    expect(of("demo-ad-3", "2026-12-29", "2027-01-05", back)!.spend).toBeGreaterThan(0);
  });
  it("a cut or raise moves that ad set's spend by about 20% and leaves others alone", () => {
    const range = ["2026-12-25", "2027-01-05"] as const;
    const base = of("demo-ad-4", ...range, [])!.spend;
    expect(of("demo-ad-4", ...range, [{ action: "reduce", object_id: "demo-adset-3", date: on }])!.spend / base).toBeCloseTo(0.8, 1);
    const winner = of("demo-ad-1", ...range, [])!;
    const up = of("demo-ad-1", ...range, [{ action: "scale", object_id: "demo-adset-1", date: on }])!;
    expect(up.spend / winner.spend).toBeCloseTo(1.2, 1);
    expect(up.leads).toBeGreaterThan(winner.leads);
    expect(of("demo-ad-4", ...range, [{ action: "scale", object_id: "demo-adset-1", date: on }])!.spend).toBe(base);
  });
});

describe("demo outcomes", () => {
  it("match the generated leads, hold no personal data and never lie in the future", () => {
    const out = demoOutcomes(ID, DAY0);
    const leads = total(rows(add(DAY0, -30), add(DAY0, -1)), "leads");
    expect(out.filter((e) => e.event_name === "lead")).toHaveLength(leads);
    expect(out.filter((e) => e.event_name === "sale").length).toBeGreaterThan(4);
    expect(new Set(out.map((e) => `${e.event_name}:${e.dedup_key}`)).size).toBe(out.length);
    for (const e of out) {
      expect(e.event_time < DAY0).toBe(true);
      expect(DEMO_ADS.some((a) => a.id === e.ad_id)).toBe(true);
      expect(Object.keys(e).sort()).toEqual(["ad_id", "adset_id", "campaign_id", "dedup_key", "event_name", "event_time", "revenue"]);
    }
  });
});
