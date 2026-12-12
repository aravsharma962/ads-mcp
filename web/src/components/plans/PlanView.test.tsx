// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, within } from "@testing-library/react";
import PlanView, { PAYMENT_NOTE } from "./PlanView";
import { PLANS, PLAN_KEYS, type PlanResponse } from "@/lib/plans/plans";

const fetchMock = vi.fn();
beforeEach(() => { fetchMock.mockReset(); vi.stubGlobal("fetch", fetchMock); });
afterEach(() => vi.unstubAllGlobals());
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

const resp = (o: Partial<PlanResponse> = {}): PlanResponse => ({
  plan: { key: "growth", name: "Growth", price_inr_month: 3999, status: "active", period_end: null, limits: PLANS.growth.limits },
  usage: { ad_accounts: 2, ai_tokens_month: 150_000, brain_sources: 10, competitor_analyses_month: 4 },
  plans: PLAN_KEYS.map((k) => PLANS[k]), enforcement: false, payments_connected: false, ...o,
});
const show = async (r: PlanResponse | Response) => {
  fetchMock.mockResolvedValueOnce(r instanceof Response ? r : json(r));
  render(<PlanView clientId="c1" />);
};

describe("PlanView", () => {
  it("shows the plan, status, usage bars, the price list and the honest payment note", async () => {
    await show(resp());
    await screen.findByTestId("plan-name");
    expect(screen.getByTestId("plan-name").textContent).toBe("Growth");
    expect(screen.getByText("₹3,999 per month")).toBeTruthy();
    expect(screen.getByTestId("plan-status").textContent).toBe("Active");
    const bar = screen.getByRole("progressbar", { name: "Ad accounts" });
    expect(bar.getAttribute("aria-valuenow")).toBe("2");
    expect(bar.getAttribute("aria-valuemax")).toBe("3");
    expect(within(screen.getByTestId("usage-Ad accounts")).getByText("2 of 3")).toBeTruthy();
    expect(screen.getByText("150,000 of 600,000")).toBeTruthy();
    expect(screen.getAllByRole("row")).toHaveLength(5);                 // header + four plans
    expect(screen.getByText("₹19,999")).toBeTruthy();
    expect(screen.getByText("Growth (yours)")).toBeTruthy();
    expect(screen.getByTestId("payment-note").textContent).toBe(PAYMENT_NOTE);
    expect(PAYMENT_NOTE).toMatch(/not connected/i);
  });

  it("says whether limits are enforced", async () => {
    await show(resp());
    expect((await screen.findByTestId("enforcement")).textContent).toMatch(/not enforced yet/);
  });
  it("says limits are enforced when they are", async () => {
    await show(resp({ enforcement: true }));
    expect((await screen.findByTestId("enforcement")).textContent).toMatch(/Plan limits are enforced/);
  });

  it("shows 'Not available' for usage that could not be read, never 0 or NaN", async () => {
    await show(resp({ usage: { ad_accounts: 1, ai_tokens_month: null, brain_sources: null, competitor_analyses_month: null } }));
    await screen.findByTestId("plan-name");
    expect(within(screen.getByTestId("usage-Brain sources")).getByText("Not available")).toBeTruthy();
    expect(screen.queryByRole("progressbar", { name: "Brain sources" })).toBeNull();
    expect(document.body.textContent).not.toMatch(/NaN|Infinity|undefined/);
  });

  it("flags a full or exceeded limit without letting the bar overflow", async () => {
    await show(resp({ usage: { ad_accounts: 5, ai_tokens_month: 1, brain_sources: 1, competitor_analyses_month: 1 } }));
    await screen.findByTestId("plan-name");
    const bar = screen.getByRole("progressbar", { name: "Ad accounts" });
    expect(bar.getAttribute("aria-valuenow")).toBe("3");                 // clamped to the maximum
    expect((bar.firstElementChild as HTMLElement).style.width).toBe("100%");
    expect(screen.getByText("5 of 3").className).toMatch(/red/);
  });

  it("warns on a cancelled or overdue subscription", async () => {
    await show(resp({ plan: { ...resp().plan, status: "cancelled" } }));
    expect((await screen.findByRole("alert")).textContent).toMatch(/cancelled/i);
  });
  it("shows the overdue notice", async () => {
    await show(resp({ plan: { ...resp().plan, status: "past_due" } }));
    await screen.findByTestId("plan-name");
    expect(screen.getByRole("status").textContent).toMatch(/overdue/i);
  });

  it("shows the server error text, and nothing else", async () => {
    await show(json({ error: "Could not load the plan right now." }, 500));
    expect((await screen.findByRole("alert")).textContent).toMatch(/Could not load the plan right now/);
    expect(screen.queryByTestId("plan-name")).toBeNull();
  });
});
