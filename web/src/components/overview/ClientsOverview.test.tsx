// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { OverviewRow } from "@/lib/overview/types";

const nav = vi.hoisted(() => ({ refresh: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => nav }));
import ClientsOverview from "./ClientsOverview";

const NOW = Date.parse("2026-12-24T06:00:00Z");
const row = (o: Partial<OverviewRow>): OverviewRow => ({
  id: "c1", name: "Smile Clinic", currency: "INR", demo: false, state: "over_target", noun: "lead", spend: 120000, results: 100, cost: 1200, limit: 400, problem: null, open_alerts: 2, checked_at: "2026-12-24T05:48:00Z", ...o,
});
const show = (rows: OverviewRow[], o: object = {}) => render(<ClientsOverview rows={rows} now={NOW} canCheck setUp scheduleReady {...o} />);

describe("clients overview", () => {
  beforeEach(() => { cleanup(); nav.refresh.mockReset(); });
  it("shows each client's numbers in its own currency, its status, alerts and last check, and no total", () => {
    const { container } = show([row({}), row({ id: "c2", name: "US Shop", currency: "USD", state: "on_target", spend: 500, results: 1, cost: 5, limit: 10, open_alerts: 0 })]);
    const [, a, b] = screen.getAllByRole("row");
    expect(a.textContent).toMatch(/₹1,20,000.*100 leads.*₹1,200 per lead, target ₹400.*Over target.*2 alerts.*Checked 12 minutes ago/);
    expect(b.textContent).toMatch(/\$500.*1 lead.*On target.*None/);
    expect(container.textContent).not.toMatch(/total/i);
    expect(screen.getByRole("link", { name: "2 alerts" }).getAttribute("href")).toBe("/clients/c1/alerts");
  });
  it("searches, filters, and says so when nothing matches", () => {
    show([row({}), row({ id: "c2", name: "US Shop", state: "on_target", open_alerts: 0 })]);
    fireEvent.change(screen.getByLabelText("Find a client"), { target: { value: "shop" } });
    expect(screen.queryByText("Smile Clinic")).toBeNull(); expect(screen.getByText("US Shop")).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Show"), { target: { value: "attention" } });
    expect(screen.getByRole("status").textContent).toMatch(/No client matches/);
  });
  it("tells what to do for a client without an account, and keeps old numbers next to a problem", () => {
    show([row({ state: "not_connected", open_alerts: 0 }), row({ id: "c2", name: "B", problem: "read_failed" })]);
    expect(screen.getByRole("link", { name: "Connect an ad account" }).getAttribute("href")).toBe("/clients/c1/accounts");
    expect(screen.getByText(/Could not read the ad account\. These are the last known numbers/)).toBeTruthy();
  });
  it("explains the first check, with or without a schedule; readers get no button", () => {
    const fresh = row({ state: "not_checked", checked_at: null, spend: null, results: null, cost: null, open_alerts: 0 });
    show([fresh]); expect(screen.getByRole("status").textContent).toMatch(/within an hour/); cleanup();
    show([fresh], { scheduleReady: false, canCheck: false });
    expect(screen.getByRole("status").textContent).toMatch(/not set up.*An owner or manager/); expect(screen.queryByRole("button")).toBeNull();
  });
  it("checks one client and reloads the numbers; a failure is shown", async () => {
    const f = vi.fn(async () => new Response(JSON.stringify({ ok: true, new_alerts: 1, proposals: 0 })));
    vi.stubGlobal("fetch", f); show([row({})]);
    fireEvent.click(screen.getByRole("button", { name: "Check Smile Clinic now" }));
    expect(await screen.findByText("Checked. 1 new alert.")).toBeTruthy();
    expect(f).toHaveBeenCalledWith("/api/clients/c1/check", expect.objectContaining({ method: "POST" })); expect(nav.refresh).toHaveBeenCalled();
    f.mockResolvedValue(new Response(JSON.stringify({ error: "Too soon." }), { status: 429 }));
    fireEvent.click(screen.getByRole("button", { name: "Check Smile Clinic now" }));
    await waitFor(() => expect(screen.getByRole("alert").textContent).toBe("Too soon."));
    vi.unstubAllGlobals();
  });
});
