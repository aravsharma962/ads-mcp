// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import RecommendationsPanel from "./RecommendationsPanel";
import type { RecommendationsResponse } from "@/lib/recommendations/types";

const fetchMock = vi.fn();
beforeEach(() => { fetchMock.mockReset(); vi.stubGlobal("fetch", fetchMock); });
afterEach(() => vi.unstubAllGlobals());
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const rec = (o: Record<string, unknown>) => ({ ad_id: "a", name: "Ad", action: "hold", change_pct: null, confidence: "high", verdict: "keep_watch", reasons: [], hold_reason: null, ...o });
const base = (o: Partial<RecommendationsResponse> = {}): RecommendationsResponse => ({
  dry_run: true, counts: { scale: 1, reduce: 1, pause: 1, hold: 1 },
  limits: { max_scale_pct: 20, reduce_pct: 20, max_scales: 3, max_reduces: 3, max_pauses: 3 },
  recommendations: [
    rec({ ad_id: "p", name: "Bad ad", action: "pause", reasons: ["Frequency 3.4 (limit 3)", "CTR fell 29%"] }),
    rec({ ad_id: "r", name: "Tired ad", action: "reduce", change_pct: -20, reasons: ["CTR fell 30%"] }),
    rec({ ad_id: "s", name: "Winner ad", action: "scale", change_pct: 20, reasons: ["Cost per lead is 25% cheaper"] }),
    rec({ ad_id: "h", name: "Quiet ad", action: "hold", hold_reason: "Not enough data yet to judge this ad." }),
  ] as RecommendationsResponse["recommendations"],
  ...o,
});

describe("RecommendationsPanel", () => {
  it("says it is suggestions only and shows each action with its reason", async () => {
    fetchMock.mockResolvedValueOnce(json(base()));
    render(<RecommendationsPanel clientId="c1" />);
    await screen.findByText("Winner ad");
    expect(screen.getByText(/Nothing here changes anything in Meta/i)).toBeTruthy();
    expect(screen.getByText("Scale up +20%")).toBeTruthy();
    expect(screen.getByText("Reduce budget -20%")).toBeTruthy();
    expect(screen.getByText("Pause")).toBeTruthy();
    expect(screen.getByText("Hold")).toBeTruthy();
    expect(screen.getByText(/Not enough data yet/)).toBeTruthy();
    expect(screen.getByText(/Frequency 3.4 \(limit 3\)\. CTR fell 29%/)).toBeTruthy();
    expect(screen.getByLabelText("Summary").textContent).toContain("1 to scale, 1 to reduce, 1 to pause, 1 on hold.");
  });
  it("has no buttons that could change anything", async () => {
    fetchMock.mockResolvedValueOnce(json(base()));
    render(<RecommendationsPanel clientId="c1" />);
    await screen.findByText("Winner ad");
    expect(screen.queryAllByRole("button")).toHaveLength(0);
  });
  it("asks to connect an ad account when there is none", async () => {
    fetchMock.mockResolvedValueOnce(json(base({ ad_account: false, recommendations: [], counts: { scale: 0, reduce: 0, pause: 0, hold: 0 } })));
    render(<RecommendationsPanel clientId="c1" />);
    expect(await screen.findByText(/Connect an ad account/)).toBeTruthy();
  });
  it("shows an empty state", async () => {
    fetchMock.mockResolvedValueOnce(json(base({ recommendations: [], counts: { scale: 0, reduce: 0, pause: 0, hold: 0 } })));
    render(<RecommendationsPanel clientId="c1" />);
    expect(await screen.findByText(/No ads to review/)).toBeTruthy();
  });
  it("shows the server error text", async () => {
    fetchMock.mockResolvedValueOnce(json({ error: "Could not load performance data right now. Try again in a moment." }, 502));
    render(<RecommendationsPanel clientId="c1" />);
    expect((await screen.findByRole("alert")).textContent).toMatch(/Could not load performance data/);
  });

  it("owner sees Send to Approvals only on scale and pause rows", async () => {
    fetchMock.mockResolvedValueOnce(json(base()));
    render(<RecommendationsPanel clientId="c1" isOwner />);
    await screen.findByText("Winner ad");
    expect(screen.getAllByRole("button", { name: "Send to Approvals" })).toHaveLength(2);
  });
  it("sends the ad id and action, then shows success and disables the button", async () => {
    fetchMock.mockResolvedValueOnce(json(base())).mockResolvedValueOnce(json({ decision: { id: "d1" } }, 201));
    render(<RecommendationsPanel clientId="c1" isOwner />);
    await screen.findByText("Winner ad");
    const [first] = screen.getAllByRole("button", { name: "Send to Approvals" });
    fireEvent.click(first);
    await screen.findByText(/Open the Approvals tab/);
    const [url, init] = fetchMock.mock.calls[1];
    expect(url).toBe("/api/clients/c1/recommendations/propose");
    expect(JSON.parse(init.body)).toEqual({ ad_id: "p", action: "pause" });
    expect((first as HTMLButtonElement).disabled).toBe(true);
  });
  it("shows a 409 message and allows trying again", async () => {
    fetchMock.mockResolvedValueOnce(json(base())).mockResolvedValueOnce(json({ error: "This ad is no longer suggested for pausing. Refresh the list." }, 409));
    render(<RecommendationsPanel clientId="c1" isOwner />);
    await screen.findByText("Winner ad");
    const [first] = screen.getAllByRole("button", { name: "Send to Approvals" });
    fireEvent.click(first);
    expect((await screen.findByRole("alert")).textContent).toMatch(/no longer suggested/);
    await waitFor(() => expect((first as HTMLButtonElement).disabled).toBe(false));
  });
});
