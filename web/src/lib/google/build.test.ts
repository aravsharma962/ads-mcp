import { describe, expect, it } from "vitest";
import { buildGoogle, negativeKeywords, readCampaigns, readTerms } from "./build";
import { demoGoogle } from "./demo";
import type { GoogleCampaignRow } from "./types";

const c = (o: Partial<GoogleCampaignRow>): GoogleCampaignRow => ({ id: "1", name: "A", status: "ENABLED", type: "SEARCH", spend: 0, impressions: 1, clicks: 1, conversions: 0, conversion_value: 0, ...o });
const base = { currency: "INR", range: { from: "2026-12-01", to: "2026-12-07" }, meta: null, metaFailed: false, cutOff: false, terms: [] };
const band = (min: number | null, max: number | null) => ({ min, max });

describe("buildGoogle", () => {
  it("a shop's limit is its average sale value on Google divided by its ROAS target", () => {
    const r = buildGoogle({ ...base, type: "ecommerce", targets: { roas: band(4, null) }, campaigns: [c({ spend: 5000, conversions: 10, conversion_value: 20000 })] });
    expect(r.limit).toBe(500); expect(r.google.cost).toBe(500); expect(r.roas_target).toBe(4);
    expect(buildGoogle({ ...base, type: "ecommerce", targets: { roas: band(4, null) }, campaigns: [c({ spend: 5000, conversions: 10 })] }).limit).toBeNull();
  });
  it("a search that brought a result in one account is not wasted in the other", () => {
    const t = (spend: number, conversions: number) => ({ name: "implant", campaigns: ["A"], excluded: false, spend, clicks: 1, conversions });
    const make = (terms: any[]) => buildGoogle({ ...base, type: "lead_gen", targets: { cpl: band(null, 400) }, campaigns: [], terms }).wasted;
    expect(make([t(300, 0), t(300, 0)])).toMatchObject([{ term: "implant", spend: 600 }]);
    expect(make([t(900, 0), t(10, 1)])).toEqual([]);
  });
  it("reads odd rows safely", () => {
    expect(readCampaigns([{ spend: "5", conversions: NaN, name: "a\u0000b" }, null])[0]).toMatchObject({ spend: 0, conversions: 0, name: "a b" });
    expect(readCampaigns("x")).toEqual([]); expect(readTerms([{ name: "" }, { spend: 1 }])).toEqual([]);
  });
});

describe("negativeKeywords", () => {
  it("writes one exact-match keyword per line and leaves out what Google refuses", () => {
    expect(negativeKeywords(["free dental implants", "free  dental implants", "\"cheap\" [x] +dentist, delhi", "दंत चिकित्सक", "a b c d e f g h i j k", "x".repeat(81), "?!"]))
      .toEqual({ text: "[free dental implants]\n[cheap x dentist delhi]\n[दंत चिकित्सक]", left_out: 3 });
    expect(negativeKeywords(["one]\n[two"]).text.split("\n")).toHaveLength(1);
  });
});

describe("demoGoogle", () => {
  const week = { from: "2026-12-17", to: "2026-12-23" };
  it("is the same every time, adds up over days, has no future, and shows wasted searches", () => {
    expect(demoGoogle(week, "2026-12-24")).toEqual(demoGoogle(week, "2026-12-24"));
    const sum = (r: { from: string; to: string }) => demoGoogle(r, "2026-12-24").campaigns.reduce((s, x) => s + x.spend, 0);
    expect(sum({ from: "2026-12-17", to: "2026-12-19" }) + sum({ from: "2026-12-20", to: "2026-12-23" })).toBe(sum(week));
    expect(demoGoogle({ from: "2026-12-26", to: "2026-12-28" }, "2026-12-24")).toEqual({ campaigns: [], terms: [] });
    const d = demoGoogle(week, "2026-12-24");
    const r = buildGoogle({ ...base, range: week, type: "lead_gen", targets: { cpl: band(null, 400) }, ...d });
    expect(r.wasted!.length).toBeGreaterThanOrEqual(2); expect(r.wasted!.map((w) => w.term)).toContain("free dental implants");
    expect(d.terms.reduce((s, t) => s + t.spend, 0)).toBeLessThan(r.google.spend);
  });
});
