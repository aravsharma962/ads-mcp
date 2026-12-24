import { describe, expect, it } from "vitest";
import { judge } from "@/lib/actions/report";
import type { AdAction, PeriodStats, ReportResponse } from "@/lib/actions/types";
import { CA, CB, TA, TB, UA_OWNER, seedDb } from "@/test/harness";
import { describeChange, loadChanges } from "./changes";
import { cleanText, splitSteps, toClientReport } from "./client-report";
import { DEFAULT_ACCENT, contrastOnWhite, normHex, safeAccent } from "./colour";
import { dailyText, type DailyFacts } from "./daily-text";
import { createLink, hashToken, listLinks, openLink, revokeLink } from "./links";
import { MAX_LOGO_BYTES, checkLogo, decodeLogo, sniffImage } from "./logo";
import { readSnapshot } from "./snapshot";

const ps = (spend: number, results: number): PeriodStats => ({ spend, impressions: 5000, link_clicks: 100, results, frequency: 2, ctr: 2, cost_per_result: results > 0 ? spend / results : null });
const ad = (id: string, name: string, spend: number, results: number): AdAction => ({
  ad_id: id, name, thumbnail_url: "https://x.example/t.jpg", campaign_id: "120200000000001", adset_id: "120200000000002", verdict: "pause", confidence: "high",
  reasons: ["INTERNAL REASON"], signals: { frequency: false, ctr_drop: false, cost_rise: false }, recent: ps(spend, results), previous: ps(0, 0), suggestion: "INTERNAL SUGGESTION",
});
export const RESPONSE: ReportResponse = {
  currency: "INR", business_type: "lead_gen", client_name: "Acme", windows: { recent: { from: "2026-12-17", to: "2026-12-23" }, previous: { from: "2026-12-10", to: "2026-12-16" } },
  recent: ps(12000, 40), previous: ps(10000, 20), target_checks: [], top_ads: [ad("a1", "Reel act_1234567890 one", 3000, 20)], bottom_ads: [ad("a2", "Offer 120209999999999", 900, 0)],
  next_actions: ["Pause 1 ad"], whatsapp_text: "", outcome: "hit", headline: "Target met: ₹300 per lead against ₹400.", goal: "₹400 or less per lead", changes: ['Paused "Old".'], branding: null,
};
const report = () => toClientReport(RESPONSE, ["Two new videos"]);

describe("judge", () => {
  const base = { type: "lead_gen" as const, currency: "INR", roas: null, targets: { cpl: { min: null, max: 400 } }, adAccount: true };
  it("answers whether the target was hit", () => {
    expect(judge({ ...base, recent: ps(12000, 40) })).toMatchObject({ outcome: "hit", headline: "Target met: ₹300 per lead against ₹400." });
    expect(judge({ ...base, recent: ps(4000, 10) }).outcome).toBe("hit");
    expect(judge({ ...base, recent: ps(5350, 10) })).toMatchObject({ outcome: "missed", headline: "Target missed: ₹535 per lead against ₹400." });
  });
  it("says so when there is nothing to judge", () => {
    expect(judge({ ...base, recent: ps(3000, 0) })).toMatchObject({ outcome: "no_results", headline: "₹3,000 spent, no leads in this period." });
    expect(judge({ ...base, recent: ps(0, 0) }).outcome).toBe("no_data");
    expect(judge({ ...base, targets: {}, recent: ps(3000, 10) })).toMatchObject({ outcome: "no_target", headline: "₹300 per lead.", goal: null });
  });
  it("judges e-commerce on ROAS, not on cost", () => {
    const e = { ...base, type: "ecommerce" as const, targets: { roas: { min: 4, max: null } }, recent: ps(1000, 5) };
    expect(judge({ ...e, roas: 5.2 }).outcome).toBe("hit");
    expect(judge({ ...e, roas: 3.9 }).headline).toBe("Target missed: ₹3.90 of sales for every ₹1 spent, against ₹4.");
    expect(judge({ ...e, roas: null }).outcome).toBe("no_target");
  });
});

describe("toClientReport", () => {
  it("never carries ids, verdicts, reasons or suggestions", () => {
    const text = JSON.stringify(report());
    for (const bad of ["a1", "act_", "1202", "INTERNAL", "pause", "Pause 1 ad", "t.jpg", "confidence"]) expect(text).not.toContain(bad);
    expect(report()).toMatchObject({ best: [{ name: "Reel one", spend: 3000, results: 20, cost: 150 }], worst: [{ name: "Offer", cost: null }], next_steps: ["Two new videos"], changes: ['Paused "Old".'] });
    expect(readSnapshot(report())).toEqual(report());
  });
  it("has no comparison when nothing ran before", () => {
    expect(toClientReport({ ...RESPONSE, previous: ps(0, 0) }, []).spend).toEqual({ now: 12000, before: null });
  });
  it("cleans text without cutting an emoji in half", () => {
    expect(cleanText("aaa😀", 4)).toBe("aaa");
    expect(cleanText("a\u0000b\n c", 20)).toBe("a b c");
  });
  it("reads one step per line and drops list marks", () => { expect(splitSteps("- One\n\n2. Two\n 3 new ads ")).toEqual(["One", "Two", "3 new ads"]); });
});

describe("snapshot", () => {
  it.each([
    ["an unknown field", { ad_account: "act_1" }], ["a script as logo", { branding: { ...report().branding, logo: "data:image/svg+xml;base64,AAAA" } }],
    ["a remote logo", { branding: { ...report().branding, logo: "https://x.example/a.png" } }], ["a pale colour", { branding: { ...report().branding, accent: "#ffff00" } }],
    ["another version", { v: 2 }], ["a negative amount", { spend: { now: -1, before: null } }],
  ])("refuses %s", (_n, o) => { expect(readSnapshot({ ...report(), ...o })).toBeNull(); });
  it("refuses nothing at all", () => { expect(readSnapshot(null)).toBeNull(); expect(readSnapshot({})).toBeNull(); });
});

describe("links", () => {
  const mk = (db: any, o: any = {}) => createLink(db, { tenantId: TA, clientId: CA, userId: UA_OWNER, report: report(), days: 7, ...o }) as Promise<{ token: string; link: any }>;
  it("stores a hash, never the token, and opens the frozen report", async () => {
    const db = seedDb();
    const { token } = await mk(db);
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    const row = db.rows("report_links")[0];
    expect(row.token_hash).toBe(hashToken(token));
    expect(JSON.stringify(row)).not.toContain(token);
    expect(await openLink(db as any, token)).toEqual(report());
  });
  it("wrong, malformed, expired, revoked and damaged all give null", async () => {
    const db = seedDb();
    const { token, link } = await mk(db);
    expect(await openLink(db as any, "A".repeat(43))).toBeNull();
    expect(await openLink(db as any, hashToken(token))).toBeNull();
    expect(await openLink(db as any, token, new Date(Date.now() + 7 * 86_400_000 + 1000))).toBeNull();
    const row = db.rows("report_links")[0], good = row.snapshot;
    row.snapshot = { ...good, extra: 1 };
    expect(await openLink(db as any, token)).toBeNull();
    row.snapshot = good;
    expect(await revokeLink(db as any, TB, CB, link.id)).toBe(false);
    expect(await openLink(db as any, token)).not.toBeNull();
    expect(await revokeLink(db as any, TA, CA, link.id)).toBe(true);
    expect(await openLink(db as any, token)).toBeNull();
    expect(db.rows("report_links")[0].snapshot).toBeNull();
  });
  it("allows 10 working links; the database limit counts too; expired numbers are dropped", async () => {
    const db = seedDb();
    const old = new Date(Date.now() - 8 * 86_400_000);
    await mk(db, { now: old });
    for (let i = 0; i < 10; i++) expect(await mk(db)).not.toBe("limit");
    expect(await mk(db)).toBe("limit");
    expect(await listLinks(db as any, TA, CA)).toHaveLength(10);
    expect(await listLinks(db as any, TB, CB)).toHaveLength(0);
    expect(db.rows("report_links")[0].snapshot).toBeNull();
    const db2 = seedDb();
    db2.hooks.report_links = () => ({ message: "report_links_limit", code: "P0001" });
    expect(await mk(db2)).toBe("limit");
  });
});

describe("colour and logo", () => {
  it("falls back when a colour is pale or not a colour", () => {
    expect(contrastOnWhite("#000000")).toBeCloseTo(21);
    expect(safeAccent("#A3301D")).toBe("#a3301d");
    for (const c of ["#ffff00", "red", "#fff", "#0b5475;x", null, 5]) expect(safeAccent(c)).toBe(DEFAULT_ACCENT);
    expect(normHex("#ABCDEF")).toBe("#abcdef");
  });
  const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]), Buffer.from("IHDR"), Buffer.alloc(20)]);
  it("trusts the bytes only", () => {
    expect(sniffImage(png)).toBe("image/png");
    expect(sniffImage(Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(20)]))).toBe("image/jpeg");
    expect(sniffImage(Buffer.from("RIFF1234WEBPVP8 xxxxxxxx"))).toBe("image/webp");
    for (const s of ["<svg xmlns='http://www.w3.org/2000/svg'><script/></svg>", "GIF89a0000000000000000", "RIFF1234WAVExxxxxxxxxxx", "x"]) expect(sniffImage(Buffer.from(s))).toBeNull();
  });
  it("checks size and base64", () => {
    expect(decodeLogo(png.toString("base64"))).toMatchObject({ ok: true, mime: "image/png" });
    expect(checkLogo(Buffer.concat([png, Buffer.alloc(MAX_LOGO_BYTES)])).ok).toBe(false);
    for (const bad of ["not base64!", "data:image/png;base64,AAAA", "AAA"]) expect(decodeLogo(bad).ok).toBe(false);
  });
});

describe("changes", () => {
  it("puts log rows in plain words", () => {
    const r = (action: string, before = {}, after = {}, ad_name: string | null = "Reel") => describeChange({ ad_name, action, before, after });
    expect(r("pause")).toBe('Paused "Reel".');
    expect(r("resume", {}, {}, null)).toBe("Turned one ad back on.");
    expect(r("scale", { daily_budget: 1000 }, { daily_budget: 1200 })).toBe('Raised the budget behind "Reel" by 20%.');
    expect(r("reduce", { daily_budget: 1000 }, { daily_budget: 800 })).toBe('Lowered the budget behind "Reel" by 20%.');
    expect(r("scale")).toBe('Raised the budget behind "Reel".');
    expect(r("other")).toBeNull();
  });
  it("lists only confirmed changes of this client in the period", async () => {
    const db = seedDb();
    const row = (o: object) => db.rows("action_log").push({ client_id: CA, ad_name: "A", action: "pause", status: "ok", before: {}, after: {}, created_at: "2026-12-20T10:00:00.000Z", ...o });
    row({}); row({ ad_name: "Unsure", status: "unknown" }); row({ ad_name: "Other", client_id: CB }); row({ ad_name: "Old", created_at: "2026-12-01T10:00:00.000Z" });
    expect(await loadChanges(db as any, CA, { gte: "2026-12-17T00:00:00.000Z", lte: "2026-12-23T23:59:59.999Z" })).toEqual(['Paused "A".']);
  });
});

describe("dailyText", () => {
  const f: DailyFacts = { clientName: "Acme", day: "2026-12-23", currency: "INR", noun: "lead", spend: 5000, results: 10, limit: 400, decisions: ["A", "B", "C", "D"] };
  it("Hinglish", () => {
    expect(dailyText(f, "hinglish")).toBe("Acme: kal (23 Dec 2026) ka ads update\n\nKharcha: ₹5,000\nLeads: 10\nEk lead ka kharcha: ₹500 (target ₹400 se zyada)\n\n4 ads par faisla lena hai: A, B, C aur 1 aur");
  });
  it("English, within the target", () => {
    expect(dailyText({ ...f, spend: 3000, decisions: ["A"] }, "english")).toBe("Acme: ads update for yesterday (23 Dec 2026)\n\nSpend: ₹3,000\nLeads: 10\nCost per lead: ₹300 (within the target of ₹400)\n\n1 ad needs a decision: A");
  });
  it("no leads, no target and no spend", () => {
    expect(dailyText({ ...f, results: 0, decisions: [] }, "english")).toContain("Leads: 0\nTarget: ₹400 per lead");
    expect(dailyText({ ...f, limit: null }, "english")).toContain("Cost per lead: ₹500\n");
    const none = dailyText({ ...f, spend: 0, results: 0, decisions: [] }, "hinglish");
    expect(none).toContain("Kal ads par koi kharcha nahi hua.");
    expect(none).not.toMatch(/NaN|null|Infinity/);
  });
});
