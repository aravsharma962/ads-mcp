// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import GrowthView from "./GrowthView";
import type { GrowthForecastResponse, GrowthResponse } from "@/lib/growth/types";

const fetchMock = vi.fn();
beforeEach(() => { fetchMock.mockReset(); vi.stubGlobal("fetch", fetchMock); });
afterEach(() => vi.unstubAllGlobals());
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const goal = { id: "g1", version: 2, multiplier: 5, objective: "sales", horizon_days: 90, baseline: {}, max_spend: 30000, target_cpa: 400, min_roas: null, risk: "medium", capacity_per_month: null, created_at: "2026-12-01" };
const scen = (key: string, label: string) => ({ key, label, exponent: 0.2, assumptions: [], uncertainty: `${label} uncertainty`, required_daily_spend: 12000, required_within_max: true, cost_per_result_at_required: 450, marginal_cpa_at_required: 500, at_max: { spend: 30000, results: 40, cost_per_result: 500, marginal_cpa: 600, revenue: null, roas: null, reaches_goal: true }, curve: [] });
const fcBody = (o: Partial<GrowthForecastResponse> = {}): GrowthForecastResponse => ({
  goal: goal as never, baseline: null, currency: "INR", ad_account: true,
  forecast: { available: true, target: { multiplier: 5, daily_results: 50, monthly_results: 1500 }, scenarios: [scen("conservative", "Conservative"), scen("expected", "Expected"), scen("optimistic", "Optimistic")] as never, attribution_note: "Results show up late.", disclaimer: "x" },
  feasibility: { achievable: "unknown", reasons: ["It depends on how fast costs rise when spend goes up."] },
  strategies: [{ id: "vertical", title: "Vertical scaling (raise budget)", status: "suggested", detail: "Raise in steps.", evidence: ["Ad one"] }],
  limits: ["Forecasts are scenarios built from your own recent numbers and stated assumptions. They are not promises."], ...o,
});
const serve = (g: GrowthResponse, f: GrowthForecastResponse) => fetchMock.mockImplementation(async (url: string, init?: { method?: string }) => {
  if (init?.method === "PUT") return json({ goal }, 201);
  return String(url).endsWith("/forecast") ? json(f) : json(g);
});

describe("GrowthView", () => {
  it("shows the goal, scenarios, strategies and the honest limits", async () => {
    serve({ goal: goal as never, versions: 2, can_edit: true }, fcBody());
    render(<GrowthView clientId="c1" />);
    await screen.findByText("Scenarios");
    expect((screen.getByLabelText("Target") as HTMLSelectElement).value).toBe("5");
    expect((screen.getByLabelText("Maximum spend per day") as HTMLInputElement).value).toBe("30000");
    expect(screen.getByText("Conservative")).toBeTruthy();
    expect(screen.getByText("Optimistic")).toBeTruthy();
    expect(screen.getByText("Depends on how costs react")).toBeTruthy();
    expect(screen.getByText("Vertical scaling (raise budget)")).toBeTruthy();
    expect(screen.getByLabelText("Honest limits").textContent).toMatch(/not promises/);
    expect(screen.getByText(/Saved version 2/)).toBeTruthy();
  });
  it("saves a new goal with numbers from the form, then reloads", async () => {
    serve({ goal: null, versions: 0, can_edit: true }, fcBody({ goal: null, forecast: null, feasibility: null, strategies: [] }));
    render(<GrowthView clientId="c1" />);
    await screen.findByLabelText("Maximum spend per day");
    fireEvent.change(screen.getByLabelText("Maximum spend per day"), { target: { value: "5000" } });
    fireEvent.change(screen.getByLabelText("Target"), { target: { value: "10" } });
    fireEvent.click(screen.getByRole("button", { name: "Save goal" }));
    await screen.findByText("Saved as a new version.");
    const put = fetchMock.mock.calls.find((c) => c[1]?.method === "PUT")!;
    expect(JSON.parse(put[1].body)).toEqual({ multiplier: 10, objective: "qualified_leads", horizon_days: 90, max_spend: 5000, target_cpa: null, min_roas: null, risk: "medium", capacity_per_month: null });
  });
  it("shows the server error when saving fails", async () => {
    fetchMock.mockImplementation(async (url: string, init?: { method?: string }) => init?.method === "PUT" ? json({ error: "Check the goal." }, 400) : String(url).endsWith("/forecast") ? json(fcBody({ goal: null, forecast: null, feasibility: null, strategies: [] })) : json({ goal: null, versions: 0, can_edit: true }));
    render(<GrowthView clientId="c1" />);
    fireEvent.change(await screen.findByLabelText("Maximum spend per day"), { target: { value: "5000" } });
    fireEvent.click(screen.getByRole("button", { name: "Save goal" }));
    expect((await screen.findByRole("alert")).textContent).toBe("Check the goal.");
  });
  it("members see everything read-only", async () => {
    serve({ goal: goal as never, versions: 2, can_edit: false }, fcBody());
    render(<GrowthView clientId="c1" />);
    await screen.findByText("Scenarios");
    expect((screen.getByLabelText("Maximum spend per day") as HTMLInputElement).disabled).toBe(true);
    expect(screen.queryByRole("button", { name: "Save goal" })).toBeNull();
    expect(screen.getByText(/Only the agency owner or a manager/)).toBeTruthy();
  });
  it("explains when there is no data or no ad account instead of inventing a forecast", async () => {
    serve({ goal: goal as never, versions: 1, can_edit: true }, fcBody({ ad_account: false, forecast: { available: false, reason: "Connect an ad account to build a forecast." }, feasibility: { achievable: "unknown", reasons: ["Connect an ad account to build a forecast."] }, strategies: [] }));
    render(<GrowthView clientId="c1" />);
    await waitFor(() => expect(screen.getAllByText(/Connect an ad account/).length).toBeGreaterThan(0));
    expect(screen.queryByText("Scenarios")).toBeNull();
  });
  it("shows the load error", async () => {
    fetchMock.mockResolvedValue(json({ error: "Could not load the growth goal." }, 500));
    render(<GrowthView clientId="c1" />);
    expect((await screen.findByRole("alert")).textContent).toMatch(/Could not load/);
  });
});
