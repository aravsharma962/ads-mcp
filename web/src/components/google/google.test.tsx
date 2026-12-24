// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import ReportDocument from "@/components/reports/ReportDocument";
import type { GoogleResults, GoogleStatus } from "@/lib/google/types";
import { readSnapshot } from "@/lib/reports/snapshot";
import GoogleAccounts from "./GoogleAccounts";
import GoogleView from "./GoogleView";

let answers: Record<string, { status?: number; body: unknown }>;
const calls: { key: string; body: any }[] = [];
beforeEach(() => {
  answers = {}; calls.length = 0;
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    const key = `${init?.method ?? "GET"} ${url.replace(/\?from=.*/, "")}`;
    calls.push({ key, body: init?.body ? JSON.parse(String(init.body)) : undefined });
    const a = answers[key];
    if (!a) throw new Error(`unexpected ${key}`);
    return new Response(JSON.stringify(a.body), { status: a.status ?? 200 });
  });
});
afterEach(() => vi.unstubAllGlobals());

const BASE = "/api/clients/c1/google";
const R: GoogleResults = {
  currency: "INR", result_label: "lead", range: { from: "2026-12-17", to: "2026-12-23" }, limit: 400, roas_target: null, google: { spend: 9000, results: 10.5, cost: 857, clicks: 200 },
  meta: { spend: 12000, results: 40, cost: 300 }, meta_failed: false, wasted_total: 900, cut_off: false, wasted: [{ term: "free implants", spend: 900, clicks: 9, campaigns: ["Implants"] }],
  campaigns: [{ id: "1", name: "Implants", type: "SEARCH", status: "ENABLED", spend: 6000, clicks: 150, conversions: 10.5, cost: 571 }, { id: "2", name: "Smile", type: "PERFORMANCE_MAX", status: "PAUSED", spend: 3000, clicks: 50, conversions: 0, cost: null }],
};
const show = (o: Partial<GoogleResults> | null) => { answers[`GET ${BASE}/results`] = { body: { results: o && { ...R, ...o } } }; render(<GoogleView clientId="c1" />); };

describe("GoogleView", () => {
  it("leads with cost against the target, shows Meta beside it without a total, and offers negative keywords", async () => {
    const write = vi.fn(async () => {});
    vi.stubGlobal("navigator", { clipboard: { writeText: write } });
    show({});
    expect(await screen.findByRole("heading", { name: "₹857 per conversion on Google. You wanted ₹400." })).toBeInTheDocument();
    expect(screen.getByText("Target ₹400")).toBeInTheDocument(); expect(screen.getByText("Performance Max, Paused")).toBeInTheDocument();
    const both = within(screen.getByRole("region", { name: "Google next to Meta" }));
    expect(both.getByText("40 leads")).toBeInTheDocument(); expect(both.getByText(/may both count the same person/)).toBeInTheDocument();
    expect(document.body.textContent).not.toContain("₹21,000");
    fireEvent.click(screen.getByRole("button", { name: "Copy as negative keywords" }));
    await waitFor(() => expect(write).toHaveBeenCalledWith("[free implants]"));
    expect(screen.getByText(/only reads Google Ads/)).toBeInTheDocument();
  });
  it("asks for a target, says when nothing is wasted, and when Meta is missing", async () => {
    show({ limit: null, wasted: null, meta: null, meta_failed: true });
    expect((await screen.findAllByRole("link", { name: "Set a target" })).length).toBeGreaterThan(0);
    expect(screen.getByText(/Meta numbers for these days could not be loaded/)).toBeInTheDocument();
  });
  it("without an account it says what to do; an error leads to Accounts", async () => {
    show(null);
    expect(await screen.findByRole("link", { name: "Open Accounts" })).toHaveAttribute("href", "/clients/c1/accounts");
  });
  it("shows the plain error", async () => {
    answers[`GET ${BASE}/results`] = { status: 409, body: { error: "Google has ended this connection." } };
    render(<GoogleView clientId="c1" />);
    expect(await screen.findByRole("alert")).toHaveTextContent("Google has ended this connection.");
  });
});

describe("GoogleAccounts", () => {
  const S: GoogleStatus = { set_up: true, configured: true, connected: true, connected_at: "2026-12-20", can_manage: true, accounts: [] };
  const open = (o: Partial<GoogleStatus>, notice: any = null) => { answers[`GET ${BASE}`] = { body: { ...S, ...o } }; render(<GoogleAccounts clientId="c1" currency="INR" notice={notice} />); };
  it("explains each state that cannot connect", async () => {
    open({ connected: false, configured: false });
    expect(await screen.findByText(/not switched on for this platform yet/)).toBeInTheDocument(); expect(screen.queryByRole("button")).toBeNull();
  });
  it("says when the database update is missing, and members cannot connect", async () => {
    open({ set_up: false, connected: false }); expect(await screen.findByText(/022_google_ads\.sql/)).toBeInTheDocument();
  });
  it("a member sees no buttons", async () => {
    open({ connected: false, configured: null, can_manage: false }); expect(await screen.findByText(/Only the agency owner/)).toBeInTheDocument(); expect(screen.queryByRole("button")).toBeNull();
  });
  it("goes to Google's page, and shows what went wrong last time", async () => {
    const assign = vi.fn();
    vi.stubGlobal("location", { ...window.location, assign });
    answers[`POST ${BASE}/connect`] = { body: { url: "https://accounts.google.com/x" } };
    open({ connected: false }, "no_permission");
    expect(await screen.findByRole("alert")).toHaveTextContent("leave the Google Ads box ticked");
    fireEvent.click(await screen.findByRole("button", { name: "Connect Google Ads" }));
    await waitFor(() => expect(assign).toHaveBeenCalledWith("https://accounts.google.com/x"));
  });
  it("picks an account; one in another currency cannot be picked", async () => {
    answers[`GET ${BASE}/accounts`] = { body: { incomplete: false, accounts: [
      { customer_id: "1112223334", name: "Clinic", currency: "INR", test: false, linked: false, currency_ok: true }, { customer_id: "5556667778", name: "US shop", currency: "USD", test: false, linked: false, currency_ok: false }] } };
    answers[`POST ${BASE}/accounts`] = { status: 201, body: {} };
    open({}, "connected");
    fireEvent.click(await screen.findByRole("button", { name: "Choose an account" }));
    expect(await screen.findByRole("radio", { name: /US shop/ })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Connect this account" })).toBeDisabled();
    fireEvent.click(screen.getByRole("radio", { name: /Clinic/ }));
    fireEvent.click(screen.getByRole("button", { name: "Connect this account" }));
    expect(await screen.findByText("The account is connected to this client.")).toBeInTheDocument();
    expect(calls.find((c) => c.key === `POST ${BASE}/accounts`)?.body).toEqual({ customer_id: "1112223334" });
  });
  it("asks before disconnecting for every client", async () => {
    answers[`DELETE ${BASE}/connect`] = { body: { ok: true, ended_at_google: false } };
    open({ accounts: [{ customer_id: "1112223334", name: "Clinic", currency: "INR" }] });
    fireEvent.click(await screen.findByRole("button", { name: "Disconnect Google Ads" }));
    expect(screen.getByText(/for every client of your agency/)).toBeInTheDocument(); expect(calls.some((c) => c.key.startsWith("DELETE"))).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "Disconnect for all clients" }));
    expect(await screen.findByText(/remove this app there too/)).toBeInTheDocument();
  });
});

describe("report", () => {
  const OLD = {
    v: 1, client_name: "Acme", currency: "INR", result_label: "lead", period: { from: "2026-12-17", to: "2026-12-23" }, previous: { from: "2026-12-10", to: "2026-12-16" }, outcome: "hit", headline: "Target met.", goal: null,
    spend: { now: 1, before: 1 }, results: { now: 1, before: 1 }, cost: { now: 1, before: 1 }, best: [], worst: [], changes: [], next_steps: [], branding: { name: null, accent: "#0b5475", logo: null, contact: null },
  };
  it("a link made before Google existed still opens and shows no Google part", () => {
    render(<ReportDocument report={readSnapshot(OLD)!} />);
    expect(screen.queryByText("Google Ads")).toBeNull(); expect(screen.queryByText("Meta ads")).toBeNull();
  });
  it("shows Google apart from Meta", () => {
    render(<ReportDocument report={readSnapshot({ ...OLD, google: { spend: 9000, conversions: 10, cost: 900 } })!} />);
    expect(within(screen.getByRole("region", { name: "Google Ads" })).getByText("₹900")).toBeInTheDocument(); expect(screen.getByRole("heading", { name: "Meta ads" })).toBeInTheDocument();
    expect(readSnapshot({ ...OLD, google: { spend: 1, conversions: 1, cost: 1, account: "x" } })).toBeNull();
  });
});
