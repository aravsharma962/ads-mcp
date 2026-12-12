import { describe, it, expect } from "vitest";
import { computeRevenue, rankRows, MIN_SALES_EVIDENCE } from "./analytics";
import type { EventRow, EventName, RevenueRow } from "./types";

const ev = (event_name: EventName, o: Partial<EventRow> = {}): EventRow => ({
  campaign_id: null, adset_id: null, ad_id: null, event_name, event_time: "2026-12-05T10:00:00Z", revenue: null, currency: null, ...o,
});
const times = (n: number, make: () => EventRow) => Array.from({ length: n }, make);
const base = {
  currency: "INR",
  campaigns: [{ id: "A", name: "Campaign A", spend: 1000 }, { id: "B", name: "Campaign B", spend: 1000 }],
  adToCampaign: new Map([["a1", "A"], ["b1", "B"]]),
};
const run = (events: EventRow[], o: Partial<Parameters<typeof computeRevenue>[0]> = {}) => computeRevenue({ ...base, events, ...o });

describe("computeRevenue", () => {
  it("PRD example: A has CPL 100 but 2 sales, B has CPL 200 but 10 sales at equal spend → B ranks better", () => {
    const events = [
      ...times(10, () => ev("lead", { ad_id: "a1" })), ...times(2, () => ev("sale", { ad_id: "a1", revenue: 5000, currency: "INR" })),
      ...times(5, () => ev("lead", { ad_id: "b1" })), ...times(10, () => ev("sale", { ad_id: "b1", revenue: 5000, currency: "INR" })),
    ];
    const r = run(events);
    const a = r.rows.find((x) => x.campaign_id === "A")!, b = r.rows.find((x) => x.campaign_id === "B")!;
    expect(a.cpl).toBe(100);
    expect(b.cpl).toBe(200);
    expect(a.cost_per_sale).toBe(500);
    expect(b.cost_per_sale).toBe(100);
    expect(r.basis).toBe("cost_per_sale");
    expect(b.rank).toBe(1);
    expect(a.rank).toBe(2);
    expect(r.rows[0].campaign_id).toBe("B");
    expect(b.roas).toBe(50);
  });

  it("only sales carry revenue: an appointment's quoted value is not added on top of the sale", () => {
    const r = run([
      ev("appointment", { ad_id: "a1", revenue: 5000, currency: "INR" }), ev("qualified", { ad_id: "a1", revenue: 777, currency: "INR" }),
      ev("lead", { ad_id: "a1", revenue: 1, currency: "USD" }), ev("sale", { ad_id: "a1", revenue: 5000, currency: "INR" }),
    ]);
    const a = r.rows.find((x) => x.campaign_id === "A")!;
    expect(a.revenue).toBe(5000);
    expect(a.roas).toBe(5);
    expect(r.totals.revenue).toBe(5000);
    expect([a.leads, a.qualified, a.appointments, a.sales]).toEqual([1, 1, 1, 1]);
    expect(r.warnings.join(" ")).not.toMatch(/currency/i);   // ignored non-sale money is not a currency problem either
  });

  it("counts every event type and sums revenue per campaign", () => {
    const r = run([ev("lead", { ad_id: "a1" }), ev("qualified", { ad_id: "a1" }), ev("appointment", { ad_id: "a1" }), ev("sale", { ad_id: "a1", revenue: 300, currency: "INR" }), ev("sale", { ad_id: "a1", revenue: 200, currency: "inr" })]);
    const a = r.rows.find((x) => x.campaign_id === "A")!;
    expect([a.leads, a.qualified, a.appointments, a.sales, a.revenue]).toEqual([1, 1, 1, 2, 500]);
    expect(r.totals.revenue).toBe(500);
    expect(r.totals.spend).toBe(2000);
  });

  it("ad id wins over a campaign id; a campaign id alone works; unknown ids are unattributed", () => {
    const r = run([
      ev("lead", { ad_id: "b1", campaign_id: "A" }),        // ad says B
      ev("lead", { campaign_id: "A" }),                      // campaign only
      ev("lead", { ad_id: "zzz" }),                          // unknown ad
      ev("lead", { campaign_id: "Q" }),                      // unknown campaign
      ev("lead"),                                            // nothing
    ]);
    expect(r.rows.find((x) => x.campaign_id === "B")!.leads).toBe(1);
    expect(r.rows.find((x) => x.campaign_id === "A")!.leads).toBe(1);
    expect(r.reconcile).toMatchObject({ total_events: 5, attributed_events: 2, unattributed_events: 3 });
    expect(r.reconcile.unattributed_share).toBeCloseTo(0.6);
    expect(r.totals.leads).toBe(5);                           // totals include unattributed events
  });

  it("reports unattributed revenue and warns when the share is high", () => {
    const r = run([ev("sale", { ad_id: "nope", revenue: 900, currency: "INR" }), ev("sale", { ad_id: "a1", revenue: 100, currency: "INR" })]);
    expect(r.reconcile.unattributed_revenue).toBe(900);
    expect(r.warnings.join(" ")).toMatch(/could not be matched to an ad/i);
  });

  it("leaves events in another currency out of revenue and counts them in a warning, but still counts the event", () => {
    const r = run([ev("sale", { ad_id: "a1", revenue: 100, currency: "USD" }), ev("sale", { ad_id: "a1", revenue: 200, currency: "INR" }), ev("sale", { ad_id: "a1", revenue: 50, currency: null })]);
    const a = r.rows.find((x) => x.campaign_id === "A")!;
    expect(a.revenue).toBe(200);
    expect(a.sales).toBe(3);
    expect(r.warnings.join(" ")).toMatch(/2 events.*currency/i);
  });

  it("zero denominators are unavailable (null), never 0 or Infinity", () => {
    const r = run([ev("lead", { ad_id: "a1" }), ev("sale", { ad_id: "a1", revenue: 10, currency: "INR" })], { campaigns: [{ id: "A", name: "A", spend: 0 }], adToCampaign: new Map([["a1", "A"]]) });
    const a = r.rows[0];
    expect([a.cpl, a.cost_per_sale, a.roas]).toEqual([null, null, null]);     // no spend: no cost or return can be stated
    expect(r.totals.roas).toBeNull();
  });

  it("no leads, no sales, no spend: everything null and basis none", () => {
    const r = run([], { campaigns: [{ id: "A", name: "A", spend: 100 }] });
    const a = r.rows[0];
    expect([a.cpl, a.cost_per_qualified_lead, a.cost_per_sale, a.roas]).toEqual([null, null, null, null]);
    expect(r.basis).toBe("none");
    expect(r.rows[0].rank).toBeNull();
    expect(r.reconcile.unattributed_share).toBeNull();
  });

  it("works with no campaigns at all (no ad account): every event is unattributed", () => {
    const r = run([ev("lead", { ad_id: "a1" })], { campaigns: [], adToCampaign: new Map() });
    expect(r.rows).toEqual([]);
    expect(r.reconcile.unattributed_events).toBe(1);
    expect(r.totals.cpl).toBeNull();
  });
});

describe("rankRows", () => {
  const row = (id: string, o: Partial<RevenueRow> = {}): RevenueRow => ({
    campaign_id: id, name: id, spend: 1000, leads: 0, qualified: 0, appointments: 0, sales: 0, revenue: 0,
    cpl: null, cost_per_qualified_lead: null, cost_per_sale: null, roas: null, rank: null, ...o,
  });
  it("uses cost per sale only with enough sales evidence", () => {
    expect(MIN_SALES_EVIDENCE).toBe(5);
    const rows = [row("A", { sales: 2, cost_per_sale: 500, leads: 10, cpl: 100, qualified: 1, cost_per_qualified_lead: 1000 }), row("B", { sales: 2, cost_per_sale: 500, leads: 5, cpl: 200, qualified: 8, cost_per_qualified_lead: 125 })];
    const r = rankRows(rows);                      // 4 sales < 5
    expect(r.basis).toBe("cost_per_qualified_lead");
    expect(r.rows[0].campaign_id).toBe("B");
  });
  it("falls back to cost per lead when there are too few sales and qualified leads", () => {
    const r = rankRows([row("A", { leads: 10, cpl: 100 }), row("B", { leads: 5, cpl: 200 })]);
    expect(r.basis).toBe("cost_per_lead");
    expect(r.rows.map((x) => x.campaign_id)).toEqual(["A", "B"]);
    expect(r.rows.map((x) => x.rank)).toEqual([1, 2]);
  });
  it("respects a custom evidence threshold", () => {
    const rows = [row("A", { sales: 2, cost_per_sale: 100 }), row("B", { sales: 1, cost_per_sale: 300 })];
    expect(rankRows(rows, 3).basis).toBe("cost_per_sale");
    expect(rankRows(rows, 4).basis).toBe("none");
  });
  it("rows without a cost on the basis go last, unranked, ordered by spend", () => {
    const rows = [row("A", { sales: 5, cost_per_sale: 200, spend: 1000 }), row("B", { spend: 5000 }), row("C", { spend: 3000 })];
    const r = rankRows(rows);
    expect(r.rows.map((x) => x.campaign_id)).toEqual(["A", "B", "C"]);
    expect(r.rows.map((x) => x.rank)).toEqual([1, null, null]);
  });
  it("breaks ties by higher roas, then higher spend", () => {
    const rows = [row("A", { sales: 5, cost_per_sale: 100, roas: 2, spend: 500 }), row("B", { sales: 5, cost_per_sale: 100, roas: 3, spend: 500 }), row("C", { sales: 5, cost_per_sale: 100, roas: 3, spend: 900 })];
    expect(rankRows(rows).rows.map((x) => x.campaign_id)).toEqual(["C", "B", "A"]);
  });
  it("does not mutate its input", () => {
    const rows = [row("A", { leads: 1, cpl: 1 })];
    rankRows(rows);
    expect(rows[0].rank).toBeNull();
  });
});
