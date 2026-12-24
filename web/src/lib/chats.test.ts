import { describe, expect, it } from "vitest";
import { computeActions } from "@/lib/actions/verdicts";
import { DEFAULT_ACTION_RULES } from "@/lib/actions/types";
import type { BusinessType } from "@/lib/metrics";
import { normalizeRow, sumRows } from "./performance";

const raw = (o: object = {}) => ({ id: "w", ad_id: "w", name: "WhatsApp ad", spend: 3000, impressions: 20000, link_clicks: 300, reach: 12000, frequency: 1.6, leads: 12, lead_source: "chats", ...o });
const src = (type: BusinessType, tracking = false) => ({ type, tracking, roasSource: "meta" });
const FORM = raw({ id: "f", ad_id: "f", leads: 10, lead_source: "leads" });

describe("WhatsApp chats as results", () => {
  it("a chat ad that works is not suggested for a pause, with or without website tracking", () => {
    for (const tracking of [false, true]) {
      const row = normalizeRow(raw(), src("lead_gen", tracking));
      expect(row).toMatchObject({ leads: 12, lead_source: "chats" });
      const [a] = computeActions({ type: "lead_gen", recent: [row], previous: [row], rules: DEFAULT_ACTION_RULES, targets: { cpl: { min: null, max: 400 } }, currency: "INR" });
      expect(a).toMatchObject({ verdict: "scale", chats: true });
    }
  });
  it("tracked leads win over chats on the same ad, and totals equal the sum of the rows", () => {
    const s = src("lead_gen", true);
    const rows = [normalizeRow(raw(), s), normalizeRow(raw({ id: "x", ad_id: "x", lead_sessions: 5 }), s), normalizeRow(FORM, s)];
    expect(rows.map((r) => r.leads)).toEqual([12, 5, 0]);
    expect(sumRows(rows, s).leads).toBe(17);
    expect(sumRows([normalizeRow(raw(), src("lead_gen")), normalizeRow(FORM, src("lead_gen"))], src("lead_gen")).leads).toBe(22);
  });
  it("a chat is not a signup or a purchase", () => {
    for (const t of ["saas_b2b", "ecommerce"] as const) expect(normalizeRow(raw(), src(t))).toMatchObject({ meta_leads: 0, signups: 0, lead_source: null });
    expect(normalizeRow(FORM, src("saas_b2b")).signups).toBe(10);
  });
  it("a row from an older hub without lead_source still counts its leads", () => {
    expect(normalizeRow(raw({ lead_source: undefined }), src("lead_gen"))).toMatchObject({ leads: 12, lead_source: "leads" });
  });
});
