// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, waitFor, fireEvent } from "@testing-library/react";
import QualityNote from "./QualityNote";
import QualityPanel from "./QualityPanel";
import MetaFeedbackPanel from "./MetaFeedbackPanel";
import { EXAMPLE_BODY, SIGNING_CODE } from "./entylo-example";
import { parseEvent, verifySignature } from "@/lib/revenue/webhook";
import type { QualityResponse } from "@/lib/quality/types";
import type { FeedbackResponse } from "@/lib/revenue/types";

const fetchMock = vi.fn();
beforeEach(() => { fetchMock.mockReset(); vi.stubGlobal("fetch", fetchMock); });
afterEach(() => vi.unstubAllGlobals());
const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status });
const writes = () => fetchMock.mock.calls.filter((c) => c[1]?.method && c[1].method !== "GET");

const q = (o: Partial<QualityResponse> = {}): QualityResponse => ({
  currency: "INR", window: { from: "2026-12-01", to: "2026-12-30" }, ad_account: true, limit: 900, limit_available: true, can_edit: true, unmatched: 0, truncated: false,
  note: "Offer banner is cheap per lead but costs ₹2,100 per qualified lead. Your limit is ₹900.",
  rows: [{ ad_id: "A", name: "Offer banner", spend: 16800, source: "entylo", leads: 80, qualified: 8, sales: 0, qualified_rate: 0.1, cost_per_lead: 210, cost_per_qualified_lead: 2100, cost_per_sale: null, verdict: "too_costly" }], ...o,
});
const f = (o: Partial<FeedbackResponse> = {}): FeedbackResponse => ({
  available: true, platform_on: true, enabled: true, dataset_id: "55555", external_id: "act_111", accounts: ["act_111"], demo: false,
  counts: { sent: 3, waiting: 2, failed: 0, skipped: { no_lead_id: 4, no_consent: 1 }, last_problem: null }, ...o,
});

describe("QualityNote", () => {
  it("shows the sentence", async () => {
    fetchMock.mockResolvedValue(json(q()));
    render(<QualityNote clientId="c1" />);
    expect(await screen.findByText(/cheap per lead but costs ₹2,100/)).toBeTruthy();
    expect(fetchMock.mock.calls[0][0]).toBe("/api/clients/c1/quality");
  });
  it("renders nothing without a note or on an error", async () => {
    for (const r of [json(q({ note: null })), json({ error: "x" }, 502)]) {
      fetchMock.mockReset().mockResolvedValue(r);
      const { container, unmount } = render(<QualityNote clientId="c1" />);
      await waitFor(() => expect(r.bodyUsed).toBe(true));
      await new Promise((ok) => setTimeout(ok, 5));
      expect(container.innerHTML).toBe("");
      unmount();
    }
  });
});

describe("QualityPanel", () => {
  it("shows each ad and saves the limit", async () => {
    fetchMock.mockImplementation(async (_u, i) => json(i?.method === "PUT" ? { limit: 700 } : q()));
    render(<QualityPanel clientId="c1" />);
    expect(await screen.findByText("Too costly")).toBeTruthy();
    expect(screen.getByText("8 (10%)")).toBeTruthy();
    const input = screen.getByLabelText(/Most you want to pay per qualified lead/);
    fireEvent.change(input, { target: { value: "abc" } });
    fireEvent.click(screen.getByRole("button", { name: "Save limit" }));
    expect((await screen.findByRole("alert")).textContent).toMatch(/above 0/);
    expect(writes()).toHaveLength(0);
    fireEvent.change(input, { target: { value: "700" } });
    fireEvent.click(screen.getByRole("button", { name: "Save limit" }));
    await screen.findByText("Saved.");
    expect(JSON.parse(writes()[0][1].body)).toEqual({ max_cost_per_qualified_lead: 700 });
  });
  it("read-only people get no form; empty and not-set-up states explain what to do", async () => {
    fetchMock.mockResolvedValue(json(q({ can_edit: false, rows: [], note: null })));
    const a = render(<QualityPanel clientId="c1" />);
    await screen.findByText(/No ads spent money/);
    expect(screen.queryByRole("textbox")).toBeNull();
    a.unmount();
    fetchMock.mockResolvedValue(json(q({ limit: null, limit_available: false })));
    render(<QualityPanel clientId="c1" />);
    await screen.findByText(/database update 014/);
  });
});

describe("MetaFeedbackPanel", () => {
  it("shows counts, reasons and sends now", async () => {
    fetchMock.mockImplementation(async (_u, i) => json(i?.method === "POST" ? { enabled: true, sent: 2, skipped: 0, failed: 0, left: 0, problem: null } : f()));
    render(<MetaFeedbackPanel clientId="c1" />);
    fireEvent.click(await screen.findByRole("button", { name: "Send now" }));
    expect(await screen.findByText("2 sent.")).toBeTruthy();
    expect(screen.getByText(/No Meta lead id.*: 4/)).toBeTruthy();
    expect(screen.getByText(/did not agree: 1/)).toBeTruthy();
    expect(writes().map((c) => c[0])).toEqual(["/api/clients/c1/revenue/meta/send"]);
  });
  it("turning on needs the id and the confirmation", async () => {
    fetchMock.mockImplementation(async () => json(f({ enabled: false, dataset_id: null, external_id: null })));
    render(<MetaFeedbackPanel clientId="c1" />);
    const on = await screen.findByRole("button", { name: "Turn on" });
    fireEvent.click(on);
    expect((await screen.findByRole("alert")).textContent).toMatch(/dataset id/);
    fireEvent.change(screen.getByLabelText("Dataset id"), { target: { value: "55555" } });
    fireEvent.click(on);
    expect((await screen.findByRole("alert")).textContent).toMatch(/people agreed/);
    expect(writes()).toHaveLength(0);
    fireEvent.click(screen.getByRole("checkbox"));
    fireEvent.click(on);
    await waitFor(() => expect(writes()).toHaveLength(1));
    expect(JSON.parse(writes()[0][1].body)).toEqual({ enabled: true, dataset_id: "55555", external_id: "act_111", people_agreed: true });
  });
  it("says when the platform is off or the update is missing", async () => {
    fetchMock.mockResolvedValue(json(f({ platform_on: false })));
    const a = render(<MetaFeedbackPanel clientId="c1" />);
    await screen.findByText(/not switched on for this platform yet/);
    expect((screen.getByRole("button", { name: "Send now" }) as HTMLButtonElement).disabled).toBe(true);
    a.unmount();
    fetchMock.mockResolvedValue(json(f({ available: false })));
    render(<MetaFeedbackPanel clientId="c1" />);
    await screen.findByText(/database update 014/);
  });
});

describe("the ENTYLO example", () => {
  it("is accepted by our own webhook, and the docs say the same", async () => {
    expect(parseEvent(JSON.parse(EXAMPLE_BODY), Date.parse("2026-12-20T11:00:00Z")).ok).toBe(true);
    const doc = readFileSync(path.resolve(import.meta.dirname, "../../../../docs/entylo-webhook.md"), "utf8");
    expect(doc).toContain(EXAMPLE_BODY);
    expect(doc).toContain(SIGNING_CODE);
    const { createHmac } = await import("node:crypto");
    const make = new Function("require", "fetch", `${SIGNING_CODE}; return sendEvent;`);
    let sent: any;
    await make(() => ({ createHmac }), (_u: string, i: any) => { sent = i; })("u", "c1", "sek", JSON.parse(EXAMPLE_BODY));
    expect(verifySignature("sek", sent.headers["x-entylo-timestamp"], sent.body, sent.headers["x-entylo-signature"])).toBe(true);
  });
});
