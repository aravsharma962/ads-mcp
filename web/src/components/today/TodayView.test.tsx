// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, within } from "@testing-library/react";
import type { TodayAd, TodayResponse } from "@/lib/today/types";
import TodayView from "./TodayView";

const fetchMock = vi.fn();
beforeEach(() => { fetchMock.mockReset(); vi.stubGlobal("fetch", fetchMock); });
afterEach(() => vi.unstubAllGlobals());
const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status });
const ad = (o: Partial<TodayAd>): TodayAd => ({ ad_id: "a", name: "Doctor video", spend: 3000, results: 0, cost: null, frequency: 1.4, action: "pause", change_pct: null, why: ["Spent INR 3,000 with no leads"], target: null, decision: null, ...o });
const DATA: TodayResponse = {
  currency: "INR", result_label: "lead", window: { from: "2026-12-17", to: "2026-12-23" }, limit: 400, roas_target: null,
  totals: { spend: 12000, results: 30, cost: 400 * 1.0 + 0, }, idle_ads: 0, ad_account: true, writes_enabled: false,
  ads: [ad({}), ad({ ad_id: "b", name: "Patient reel", spend: 9000, results: 30, cost: 300, action: "scale", change_pct: 20, why: ["Within target"] })],
};
const show = (d: Partial<TodayResponse> = {}, isOwner = true) => { fetchMock.mockResolvedValueOnce(json({ ...DATA, ...d })); render(<TodayView clientId="c1" isOwner={isOwner} />); };

describe("TodayView", () => {
  it("leads with cost against target and groups ads by what to do", async () => {
    show({ totals: { spend: 12000, results: 30, cost: 535 } });
    expect(await screen.findByRole("heading", { name: "₹535 per lead. You wanted ₹400." })).toBeInTheDocument();
    expect(within(screen.getByRole("region", { name: "Pause this one" })).getByText("Doctor video")).toBeInTheDocument();
    expect(within(screen.getByRole("region", { name: "Give this one more budget" })).getByText("Patient reel")).toBeInTheDocument();
    expect(screen.getByText(/One ad took ₹3,000 of your ₹12,000 and brought 0 of 30 leads\. The rest are at ₹300 per lead\./)).toBeInTheDocument();
  });
  it("one click proposes and approves that exact proposal, and says nothing changed in Meta", async () => {
    show();
    fetchMock.mockResolvedValueOnce(json({ decision: { id: "d1", status: "pending", payload_hash: "h1" } }, 201)).mockResolvedValueOnce(json({ decision: { id: "d1", status: "approved" } }));
    fireEvent.click(await screen.findByRole("button", { name: "Approve pause" }));
    expect(await screen.findByText(/switched off, so nothing happens to your ads yet/)).toBeInTheDocument();
    expect(fetchMock.mock.calls[1][0]).toBe("/api/clients/c1/recommendations/propose");
    expect(JSON.parse(fetchMock.mock.calls[1][1].body)).toEqual({ ad_id: "a", action: "pause" });
    expect(fetchMock.mock.calls[2][0]).toBe("/api/clients/c1/decisions/d1/approve");
    expect(JSON.parse(fetchMock.mock.calls[2][1].body)).toEqual({ payload_hash: "h1" });
    expect(fetchMock.mock.calls.some((c) => String(c[0]).includes("execute"))).toBe(false);
  });
  it("shows the server's reason when a suggestion no longer holds, and does not say approved", async () => {
    show();
    fetchMock.mockResolvedValueOnce(json({ error: "This ad is no longer suggested for pausing. Refresh the list." }, 409));
    fireEvent.click(await screen.findByRole("button", { name: "Approve pause" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("no longer suggested");
    expect(screen.queryByText("Approved")).toBeNull();
  });
  it("choosing another ad shows its details", async () => {
    show();
    fireEvent.click(await screen.findByRole("button", { name: /Patient reel/ }));
    expect(screen.getByRole("button", { name: "Approve 20% raise" })).toBeInTheDocument();
  });
  it("a budget cut can be approved here, and says what it applies to", async () => {
    show({ ads: [ad({ action: "reduce", change_pct: -20, why: ["CTR fell 30%"] })] });
    fetchMock.mockResolvedValueOnce(json({ decision: { id: "d1", status: "pending", payload_hash: "h1" } }, 201)).mockResolvedValueOnce(json({ decision: { id: "d1", status: "approved" } }));
    expect(await screen.findByText(/applies to the whole ad set/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Approve 20% cut" }));
    expect(await screen.findByText("Approved")).toBeInTheDocument();
    expect(JSON.parse(fetchMock.mock.calls[1][1].body)).toEqual({ ad_id: "a", action: "reduce" });
  });
  it("a stuck change asks to check Meta and offers no second approval", async () => {
    show({ ads: [ad({ decision: { status: "executing", check_meta: true } })] });
    expect(await screen.findByText("Check Meta")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Approve/ })).toBeNull();
    expect(screen.queryByText("Approved")).toBeNull();
  });
  it("counts chats as chats", async () => {
    show({ ads: [ad({ results: 12, cost: 250, chats: true, action: "hold" })] });
    expect(await screen.findByText(/12 chats/)).toBeInTheDocument();
    expect(screen.getByText("Chats started")).toBeInTheDocument();
  });
  it("on the demo client an approval says nothing is sent to Meta", async () => {
    show({ demo: true, writes_enabled: true, ads: [ad({ decision: { status: "approved" } })] });
    expect(await screen.findByText(/nothing is sent to Meta/)).toBeInTheDocument();
  });
  it("non-owners cannot approve", async () => {
    show({}, false);
    expect(await screen.findByText("Only the agency owner can approve this.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Approve/ })).toBeNull();
  });
  it("an already approved ad has no approve button", async () => {
    show({ ads: [ad({ decision: { status: "approved" } })] });
    expect(await screen.findByText("Approved")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Approve/ })).toBeNull();
  });
  it("asks for a target, an account or data when missing", async () => {
    show({ limit: null });
    expect(await screen.findByRole("link", { name: "Set a target" })).toHaveAttribute("href", "/clients/c1/targets");
  });
  it("asks to connect an account", async () => {
    show({ ad_account: false, ads: [] });
    expect(await screen.findByRole("link", { name: "Connect an account" })).toBeInTheDocument();
  });
});
