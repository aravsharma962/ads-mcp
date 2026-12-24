import { describe, it, expect } from "vitest";
import { computeQuality, qualityNote, qualityVerdict, type MarkedLead, type QualityEvent } from "./quality";

let n = 0;
const ev = (event_name: QualityEvent["event_name"], ad_id: string | null, lead_ref: string | null = null, o: Partial<QualityEvent> = {}): QualityEvent =>
  ({ dedup_key: `k${++n}`, lead_ref, ad_id, event_name, event_time: new Date(Date.UTC(2026, 11, 1, 0, n)).toISOString(), ...o });
const many = (count: number, f: (i: number) => QualityEvent) => Array.from({ length: count }, (_, i) => f(i));
const mark = (ad_id: string | null, status: MarkedLead["status"]): MarkedLead => ({ ad_id, status });
const ads = [{ ad_id: "A", name: "Offer banner", spend: 1000 }, { ad_id: "B", name: "Doctor video", spend: 1000 }];
const run = (events: QualityEvent[], marks: MarkedLead[] = [], limit: number | null = null, list = ads) => computeQuality({ ads: list, events, marks, limit });
const row = (r: ReturnType<typeof run>, id: string) => r.rows.find((x) => x.ad_id === id)!;

describe("counting people once", () => {
  it("one person's lead, qualified, appointment and sale events are one lead, one qualified lead and one sale", () => {
    const r = row(run([ev("lead", "A", "p1"), ev("qualified", "A", "p1"), ev("appointment", "A", "p1"), ev("sale", "A", "p1"), ev("lead", "A", "p2")]), "A");
    expect(r).toMatchObject({ leads: 2, qualified: 1, sales: 1, qualified_rate: 0.5, cost_per_lead: 500, cost_per_qualified_lead: 1000, cost_per_sale: 1000, source: "entylo" });
  });

  it("a sale with no qualified event still counts as qualified", () => {
    expect(row(run([ev("sale", "A", "p1")]), "A")).toMatchObject({ leads: 1, qualified: 1, sales: 1 });
  });

  it("a second sale to the same person is not a second qualified lead or buyer", () => {
    expect(row(run([ev("sale", "A", "p1"), ev("sale", "A", "p1")]), "A")).toMatchObject({ qualified: 1, sales: 1 });
  });

  it("ENTYLO events and hand marks for the same ad are never added together", () => {
    const r = row(run([ev("lead", "A", "p1"), ev("qualified", "A", "p1")], [mark("A", "qualified"), mark("A", "won"), mark("A", "new")]), "A");
    expect(r).toMatchObject({ source: "entylo", leads: 1, qualified: 1, sales: 0 });
  });

  it("each ad picks its own source: hand marks win when ENTYLO sent only leads for that ad", () => {
    const out = run([ev("lead", "A", "p1"), ev("lead", "B", "p2"), ev("qualified", "B", "p2")], [mark("A", "qualified"), mark("A", "lost"), mark(null, "won")]);
    expect(row(out, "A")).toMatchObject({ source: "marks", leads: 2, qualified: 1, sales: 0 });
    expect(row(out, "B")).toMatchObject({ source: "entylo", leads: 1, qualified: 1 });
  });

  it("events without a lead_ref are not summed across stages", () => {
    const r = row(run([ev("lead", "A"), ev("lead", "A"), ev("qualified", "A"), ev("qualified", "A"), ev("appointment", "A"), ev("sale", "A")]), "A");
    expect(r).toMatchObject({ leads: 2, qualified: 2, sales: 1 });
  });

  it("a person belongs to the first ad named, whatever order events arrive in, and an event without an ad inherits it", () => {
    const first = ev("lead", "A", "p1"), later = ev("qualified", "B", "p1"), none = ev("sale", null, "p1");
    const out = run([none, later, first]);
    expect(row(out, "A")).toMatchObject({ leads: 1, qualified: 1, sales: 1 });
    expect(row(out, "B")).toMatchObject({ leads: 0, qualified: 0, source: "none" });
    expect(out.unmatched).toBe(0);
  });

  it("counts people that match no ad, and never puts them on one", () => {
    const out = run([ev("lead", null, "p1"), ev("qualified", null, "p1"), ev("lead", "GONE"), ev("lead", "A", "p3")]);
    expect(out.unmatched).toBe(2);
    expect(row(out, "A").leads).toBe(1);
  });

  it("no costs without spend or leads, never Infinity or NaN", () => {
    const out = run([ev("qualified", "A", "p1")], [], 100, [{ ad_id: "A", name: "a", spend: 0 }, { ad_id: "B", name: "b", spend: 0 }]);
    for (const r of out.rows) expect([r.cost_per_lead, r.cost_per_qualified_lead, r.cost_per_sale]).toEqual([null, null, null]);
    expect(row(out, "B").qualified_rate).toBeNull();
    expect(JSON.stringify(out)).not.toMatch(/NaN|Infinity/);
  });
});

describe("verdict against the limit", () => {
  const v = (spend: number, qualified: number, limit: number | null = 100, judged = true) => qualityVerdict({ limit, spend, qualified, judged });
  it("follows the 2x, 3x and 1.5x with 8 results rules", () => {
    expect(v(100, 1)).toBe("good");
    expect(v(140, 1)).toBe("a_little_over");
    expect(v(150 * 7, 7)).toBe("not_enough");
    expect(v(150 * 8, 8)).toBe("too_costly");
    expect(v(149 * 8, 8)).toBe("a_little_over");
    expect(v(200, 0)).toBe("not_enough");
    expect(v(299, 0)).toBe("not_enough");
    expect(v(300, 0)).toBe("too_costly");
  });
  it("no limit, or nobody judging leads, never makes an ad costly", () => {
    expect(v(5000, 0, null)).toBe("no_limit");
    expect(v(5000, 0, 100, false)).toBe("not_enough");
    const only = run([ev("lead", "A", "p1")], [mark("B", "new")], 100, [{ ad_id: "A", name: "a", spend: 9000 }, { ad_id: "B", name: "b", spend: 9000 }]);
    expect(only.rows.map((r) => r.verdict)).toEqual(["not_enough", "not_enough"]);
    expect(only.rows.every((r) => r.qualified_rate === null)).toBe(true);
  });
  it("an ad with ENTYLO leads but none qualified is costly once ENTYLO reports quality elsewhere", () => {
    const out = run([ev("lead", "A", "p1"), ev("qualified", "B", "p2")], [], 100);
    expect(row(out, "A")).toMatchObject({ verdict: "too_costly", qualified_rate: 0 });
  });
  it("an ad with no matched leads at all is not called costly", () => {
    expect(row(run([ev("qualified", "B", "p2")], [], 100), "A").verdict).toBe("not_enough");
  });
});

describe("qualityNote", () => {
  const list = [{ ad_id: "A", name: "Offer banner", spend: 16800 }, { ad_id: "B", name: "Doctor video", spend: 9000 }];
  const events = [
    ...many(80, (i) => ev("lead", "A", `a${i}`)), ...many(8, (i) => ev("qualified", "A", `a${i}`)),
    ...many(10, (i) => ev("qualified", "B", `b${i}`)),
  ];
  it("names the ad that is cheap per lead but costly per qualified lead", () => {
    expect(qualityNote(run(events, [], 900, list).rows, 900, "INR")).toBe("Offer banner is cheap per lead but costs ₹2,100 per qualified lead. Your limit is ₹900.");
  });
  it("says when an ad brought no qualified lead at all", () => {
    const out = run([ev("lead", "A", "x"), ev("qualified", "B", "y")], [], 900, list);
    expect(qualityNote(out.rows, 900, "INR")).toBe("Offer banner spent ₹16,800 and has brought no qualified leads yet. Your limit is ₹900 for one.");
  });
  it("is silent with no limit, no data or no costly ad", () => {
    expect(qualityNote(run(events, [], null, list).rows, null, "INR")).toBeNull();
    expect(qualityNote([], 900, "INR")).toBeNull();
    expect(qualityNote(run(events, [], 5000, list).rows, 5000, "INR")).toBeNull();
  });
});
