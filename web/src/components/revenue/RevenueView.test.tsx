// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, waitFor, fireEvent, within } from "@testing-library/react";
import RevenueView, { PRIVACY_NOTICE } from "./RevenueView";
import type { RevenueResponse, RevenueSettingsResponse } from "@/lib/revenue/types";

const fetchMock = vi.fn();
beforeEach(() => { fetchMock.mockReset(); vi.stubGlobal("fetch", fetchMock); });
afterEach(() => vi.unstubAllGlobals());
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

const row = (o: Record<string, unknown> = {}) => ({ campaign_id: "C1", name: "Winter sale", spend: 1000, leads: 5, qualified: 3, appointments: 2, sales: 2, revenue: 8000, cpl: 200, cost_per_qualified_lead: 333, cost_per_sale: 500, roas: 8, rank: 1, ...o });
const data = (o: Partial<RevenueResponse> = {}): RevenueResponse => ({
  currency: "INR", window: { from: "2026-12-01", to: "2026-12-07" }, ad_account: true, basis: "cost_per_sale", min_sales: 5,
  totals: { spend: 2000, leads: 10, qualified: 6, appointments: 4, sales: 7, revenue: 20000, cpl: 200, cost_per_qualified_lead: 333, cost_per_sale: 285, roas: 10 },
  rows: [row() as never, row({ campaign_id: "C2", name: "Summer", rank: 2, cost_per_sale: 900 }) as never],
  reconcile: { total_events: 12, attributed_events: 9, unattributed_events: 3, unattributed_revenue: 1500, unattributed_share: 0.25 },
  warnings: ["3 of 12 events could not be matched to an ad. Ask ENTYLO to send the ad id with every event."], truncated: false, ...o,
});
const settings = (o: Partial<RevenueSettingsResponse> = {}): RevenueSettingsResponse => ({ enabled: false, secret_version: 1, webhook_url: "https://app.example.com/api/webhooks/entylo", secret: "s3cr3t-value-abc", configured: true, ...o });

function serve(opts: { revenue?: RevenueResponse | Response; settings?: RevenueSettingsResponse; put?: () => Response } = {}) {
  fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
    const u = String(url);
    if (u.includes("/revenue/settings")) {
      if (init?.method === "PUT") return opts.put ? opts.put() : json({ enabled: true, secret_version: 1 });
      return json(opts.settings ?? settings());
    }
    if (u.includes("/revenue?")) return opts.revenue instanceof Response ? opts.revenue : json(opts.revenue ?? data());
    return json({}, 404);
  });
}
const puts = () => fetchMock.mock.calls.filter((c) => c[1]?.method === "PUT");

describe("RevenueView", () => {
  it("shows the privacy notice, cards, the basis label, the ranking and the reconcile line", async () => {
    serve();
    render(<RevenueView clientId="c1" isOwner={false} />);
    await screen.findByText("Winter sale");
    expect(screen.getByTestId("privacy").textContent).toBe(PRIVACY_NOTICE);
    expect(PRIVACY_NOTICE).toMatch(/health information are refused/);
    expect(screen.getByTestId("sales").textContent).toBe("7");
    expect(screen.getByTestId("roas").textContent).toBe("10.00x");
    expect(screen.getByTestId("basis").textContent).toMatch(/cost per sale \(verified sales\)/);
    expect(screen.getByTestId("reconcile").textContent).toMatch(/9 of 12 events matched to an ad\. 3 could not be matched/);
    expect(screen.getByText(/could not be matched to an ad\. Ask ENTYLO/)).toBeTruthy();
    const rows = screen.getAllByRole("row").slice(1);
    expect(within(rows[0]).getByText("Winter sale")).toBeTruthy();
    expect(within(rows[0]).getByText("1")).toBeTruthy();
  });

  it("says unranked campaigns have no rank and never prints NaN or Infinity", async () => {
    serve({ revenue: data({ rows: [row({ rank: null, cpl: null, cost_per_sale: null, roas: null, sales: 0, revenue: 0 }) as never], basis: "none" }) });
    render(<RevenueView clientId="c1" isOwner={false} />);
    await screen.findByText("Winter sale");
    expect(screen.getByTestId("basis").textContent).toMatch(/Not ranked yet/);
    expect(document.body.textContent).not.toMatch(/NaN|Infinity|undefined|null/);
    expect(screen.getAllByText("no data").length).toBeGreaterThan(0);
  });

  it("shows an empty state when there are no events", async () => {
    serve({ revenue: data({ rows: [], warnings: [], reconcile: { total_events: 0, attributed_events: 0, unattributed_events: 0, unattributed_revenue: 0, unattributed_share: null } }) });
    render(<RevenueView clientId="c1" isOwner={false} />);
    expect(await screen.findByText(/No events from ENTYLO in this date range yet/)).toBeTruthy();
    expect(screen.queryByRole("table")).toBeNull();
  });

  it("shows the server error text", async () => {
    serve({ revenue: json({ error: "Could not load performance data right now. Try again in a moment." }, 502) });
    render(<RevenueView clientId="c1" isOwner={false} />);
    expect((await screen.findByRole("alert")).textContent).toMatch(/Could not load performance data/);
  });

  it("refetches when the dates change", async () => {
    serve();
    render(<RevenueView clientId="c1" isOwner={false} />);
    await screen.findByText("Winter sale");
    const before = fetchMock.mock.calls.length;
    fireEvent.click(screen.getByRole("button", { name: "Last 7 days" }));
    await waitFor(() => expect(fetchMock.mock.calls.length).toBeGreaterThan(before));
    expect(String(fetchMock.mock.calls.at(-1)![0])).toMatch(/revenue\?from=\d{4}-\d{2}-\d{2}&to=\d{4}-\d{2}-\d{2}/);
  });

  it("members see a note and never request the setup (so no secret is fetched)", async () => {
    serve();
    render(<RevenueView clientId="c1" isOwner={false} />);
    await screen.findByText("Winter sale");
    expect(screen.getByText(/Only the agency owner can set up/)).toBeTruthy();
    expect(screen.queryByLabelText("ENTYLO setup")).toBeNull();
    expect(fetchMock.mock.calls.some((c) => String(c[0]).includes("/revenue/settings"))).toBe(false);
  });
});

describe("ENTYLO setup panel (owner)", () => {
  async function open(s: RevenueSettingsResponse = settings()) {
    serve({ settings: s });
    render(<RevenueView clientId="c1" isOwner />);
    return screen.findByLabelText("ENTYLO setup");
  }

  it("shows the endpoint and headers but hides the secret until asked", async () => {
    const panel = await open();
    await within(panel).findByText("https://app.example.com/api/webhooks/entylo");
    expect(within(panel).getByText("x-entylo-signature")).toBeTruthy();
    expect(panel.textContent).not.toContain("s3cr3t-value-abc");
    fireEvent.click(within(panel).getByRole("button", { name: "Show secret" }));
    expect(panel.textContent).toContain("s3cr3t-value-abc");
    fireEvent.click(within(panel).getByRole("button", { name: "Hide secret" }));
    expect(panel.textContent).not.toContain("s3cr3t-value-abc");
  });

  it("turns the connection on with one PUT", async () => {
    const panel = await open();
    fireEvent.click(await within(panel).findByRole("button", { name: "Turn on" }));
    await waitFor(() => expect(puts()).toHaveLength(1));
    expect(JSON.parse(puts()[0][1].body)).toEqual({ enabled: true });
  });

  it("rotate needs a confirmation: nothing is sent until Rotate now, and Cancel sends nothing", async () => {
    const panel = await open();
    fireEvent.click(await within(panel).findByRole("button", { name: "Rotate secret" }));
    expect(puts()).toHaveLength(0);
    const dlg = screen.getByRole("alertdialog");
    expect(dlg.textContent).toMatch(/stops working immediately/);
    fireEvent.click(within(dlg).getByRole("button", { name: "Cancel" }));
    expect(puts()).toHaveLength(0);
    expect(screen.queryByRole("alertdialog")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Rotate secret" }));
    fireEvent.click(within(screen.getByRole("alertdialog")).getByRole("button", { name: "Rotate now" }));
    await waitFor(() => expect(puts()).toHaveLength(1));
    expect(JSON.parse(puts()[0][1].body)).toEqual({ rotate: true });
  });

  it("shows the server error when saving fails", async () => {
    serve({ put: () => json({ error: "Could not save the revenue settings." }, 500) });
    render(<RevenueView clientId="c1" isOwner />);
    const panel = await screen.findByLabelText("ENTYLO setup");
    fireEvent.click(await within(panel).findByRole("button", { name: "Turn on" }));
    expect((await within(panel).findByRole("alert")).textContent).toMatch(/Could not save/);
  });

  it("without the platform key it explains why and disables turning on and rotating", async () => {
    const panel = await open(settings({ configured: false, secret: null }));
    expect((await within(panel).findByRole("status")).textContent).toMatch(/ENTYLO_WEBHOOK_MASTER_KEY/);
    expect((within(panel).getByRole("button", { name: "Turn on" }) as HTMLButtonElement).disabled).toBe(true);
    expect((within(panel).getByRole("button", { name: "Rotate secret" }) as HTMLButtonElement).disabled).toBe(true);
    expect(within(panel).getByText("Not available.")).toBeTruthy();
  });

  it("shows an error when the setup cannot be loaded", async () => {
    fetchMock.mockImplementation(async (url: string) => String(url).includes("/revenue/settings") ? json({ error: "Only the agency owner can manage revenue feedback." }, 403) : json(data()));
    render(<RevenueView clientId="c1" isOwner />);
    const panel = await screen.findByLabelText("ENTYLO setup");
    expect((await within(panel).findByRole("alert")).textContent).toMatch(/Only the agency owner/);
  });
});
