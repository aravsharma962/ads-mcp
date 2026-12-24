// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import type { ClientReport } from "@/lib/reports/client-report";
import { hashToken } from "@/lib/reports/links";
import { FakeDb } from "@/test/fakeDb";

const s = vi.hoisted(() => ({ db: null as any, ip: "1.1.1.1" }));
vi.mock("next/headers", () => ({ headers: async () => new Headers({ "x-forwarded-for": s.ip }) }));
vi.mock("next/navigation", () => ({ notFound: () => { throw new Error("NOT_FOUND"); } }));
vi.mock("@/lib/supabase/service", () => ({ createServiceClient: () => s.db }));
import Page, { metadata } from "./page";

const TOKEN = "t".repeat(43);
const REPORT: ClientReport = {
  v: 1, client_name: "Acme", currency: "INR", result_label: "lead", period: { from: "2026-12-17", to: "2026-12-23" }, previous: { from: "2026-12-10", to: "2026-12-16" },
  outcome: "hit", headline: "Target met: ₹300 per lead against ₹400.", goal: "₹400 or less per lead", spend: { now: 12000, before: 10000 }, results: { now: 40, before: 20 }, cost: { now: 300, before: 500 },
  best: [{ name: "<b>Reel</b>", spend: 3000, results: 20, cost: 150 }], worst: [], changes: ['Paused "Old".'], next_steps: ["Two new videos"],
  branding: { name: "Bright Ads", accent: "#a3301d", logo: "data:image/png;base64,AAAA", contact: "hello@bright.example" },
};
const open = async (token = TOKEN) => render(await Page({ params: Promise.resolve({ token }) }));
beforeEach(() => {
  s.ip = `10.0.0.${Math.floor(Math.random() * 1e6)}`;
  s.db = new FakeDb({ report_links: [{ id: "1", token_hash: hashToken(TOKEN), snapshot: REPORT, expires_at: "2999-01-01T00:00:00+00:00", revoked_at: null }] });
});

describe("shared report page", () => {
  it("shows the stored report with the agency's look, as text", async () => {
    await open();
    expect(screen.getByRole("heading", { level: 1, name: REPORT.headline })).toBeInTheDocument();
    for (const t of ["Bright Ads", "Report for Acme", "<b>Reel</b>", 'Paused "Old".', "Two new videos", "hello@bright.example", "20% more", "100% more", "40% less"]) expect(screen.getByText(t)).toBeInTheDocument();
  });
  it("wrong, expired and revoked links all end the same way", async () => {
    await expect(open("x".repeat(43))).rejects.toThrow("NOT_FOUND");
    const row = s.db.rows("report_links")[0];
    row.expires_at = "2020-01-01T00:00:00+00:00";
    await expect(open()).rejects.toThrow("NOT_FOUND");
    Object.assign(row, { expires_at: "2999-01-01T00:00:00+00:00", revoked_at: "2026-12-01T00:00:00Z" });
    await expect(open()).rejects.toThrow("NOT_FOUND");
  });
  it("limits one address before looking at the token", async () => {
    for (let i = 0; i < 30; i++) await expect(open("x".repeat(43))).rejects.toThrow("NOT_FOUND");
    s.db = null;
    await open();
    expect(screen.getByRole("alert")).toHaveTextContent("Wait a minute");
  });
  it("asks not to be indexed or to leak its address", () => {
    expect(metadata.robots).toMatchObject({ index: false, follow: false }); expect(metadata.referrer).toBe("no-referrer");
  });
});
