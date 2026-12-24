// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ReportResponse } from "@/lib/actions/types";
import ReportView from "@/components/actions/ReportView";
import BrandingForm from "./BrandingForm";
import DailySummaries from "./DailySummaries";
import ShareLinks from "./ShareLinks";
import WebhookForm from "./WebhookForm";

type Answer = { status?: number; body: unknown };
let answers: Record<string, Answer | ((init?: RequestInit) => Answer)>;
const calls: { url: string; method: string; body: any }[] = [];
beforeEach(() => {
  answers = {}; calls.length = 0;
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    const method = init?.method ?? "GET";
    calls.push({ url, method, body: init?.body ? JSON.parse(String(init.body)) : undefined });
    const a = answers[`${method} ${url}`];
    if (!a) throw new Error(`unexpected ${method} ${url}`);
    const r = typeof a === "function" ? a(init) : a;
    return new Response(JSON.stringify(r.body), { status: r.status ?? 200 });
  });
});
afterEach(() => vi.unstubAllGlobals());

const p = { spend: 12000, impressions: 1, link_clicks: 1, results: 40, frequency: 1, ctr: 1, cost_per_result: 300 };
const REPORT: ReportResponse = {
  currency: "INR", business_type: "lead_gen", client_name: "Acme", windows: { recent: { from: "2026-12-17", to: "2026-12-23" }, previous: { from: "2026-12-10", to: "2026-12-16" } },
  recent: p, previous: p, target_checks: [], top_ads: [], bottom_ads: [], next_actions: ["Pause 2 ads"], whatsapp_text: "x", outcome: "hit", headline: "Target met.", goal: null, changes: [], branding: null, ad_account: true,
};
const LINKS = "/api/clients/c1/reports/links", DAILY = "/api/clients/c1/reports/daily";

describe("ReportView", () => {
  it("keeps suggestions out of the client's report until the agency uses them", async () => {
    answers["GET /api/clients/c1/report"] = { body: REPORT };
    render(<ReportView clientId="c1" />);
    const doc = within(await screen.findByRole("article"));
    expect(doc.getByRole("heading", { name: "Target met." })).toBeInTheDocument();
    expect(doc.queryByText("Pause 2 ads")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Use these as my steps" }));
    expect(doc.getByText("Pause 2 ads")).toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "Share this report" })).toBeNull();      // not an owner
  });
  it("says what to do without an ad account", async () => {
    answers["GET /api/clients/c1/report"] = { body: { ...REPORT, ad_account: false } };
    render(<ReportView clientId="c1" isOwner />);
    expect(await screen.findByRole("link", { name: "Connect an account" })).toHaveAttribute("href", "/clients/c1/accounts");
  });
});

describe("ShareLinks", () => {
  it("makes a link, shows it once, and stops one after a second click", async () => {
    let links = [] as any[];
    const link = { id: "L1", expires_at: "2027-01-23T00:00:00Z", period_from: "2026-12-17", period_to: "2026-12-23" };
    answers[`GET ${LINKS}`] = () => ({ body: { links } });
    answers[`POST ${LINKS}`] = () => { links = [link]; return { status: 201, body: { path: "/r/abc", link } }; };
    answers[`DELETE ${LINKS}/L1`] = () => { links = []; return { body: { ok: true } }; };
    render(<ShareLinks clientId="c1" steps={["A"]} />);
    fireEvent.click(await screen.findByRole("button", { name: "Make a link" }));
    expect(await screen.findByText(`${window.location.origin}/r/abc`)).toBeInTheDocument();
    expect(calls.find((c) => c.method === "POST")!.body).toEqual({ days: 30, next_steps: ["A"] });
    fireEvent.click(await screen.findByRole("button", { name: /^Stop the link/ }));
    expect(calls.some((c) => c.method === "DELETE")).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "Stop it now" }));
    expect(await screen.findByText("No links are working right now.")).toBeInTheDocument();
    expect(screen.queryByText(/\/r\/abc/)).toBeNull();
  });
  it("shows a server message", async () => {
    answers[`GET ${LINKS}`] = { body: { links: [] } };
    answers[`POST ${LINKS}`] = { status: 409, body: { error: "This client already has 10 working links. Stop one first." } };
    render(<ShareLinks clientId="c1" steps={[]} />);
    fireEvent.click(await screen.findByRole("button", { name: "Make a link" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("already has 10");
  });
});

describe("DailySummaries", () => {
  const body = "Acme: kal ka update\nLeads: 10 & ₹5";
  const data = { set_up: true, can_edit: true, schedule_ready: true, settings: { daily_enabled: false, language: "hinglish" }, summaries: [{ id: "1", day: "2026-12-23", body, webhook_status: "off" }] };
  it("opens WhatsApp with the whole text and saves settings", async () => {
    answers[`GET ${DAILY}`] = { body: data }; answers[`PUT ${DAILY}`] = { body: {} };
    render(<DailySummaries clientId="c1" />);
    expect(await screen.findByRole("link", { name: "Open WhatsApp" })).toHaveAttribute("href", `https://wa.me/?text=${encodeURIComponent(body)}`);
    fireEvent.click(screen.getByRole("checkbox", { name: "Write one every morning" }));
    await waitFor(() => expect(calls.find((c) => c.method === "PUT")?.body).toEqual({ daily_enabled: true, language: "hinglish" }));
  });
  it("read-only people get no controls; a missing migration or schedule is explained", async () => {
    answers[`GET ${DAILY}`] = { body: { ...data, can_edit: false } };
    const a = render(<DailySummaries clientId="c1" />);
    await screen.findByText("23 Dec 2026"); expect(screen.queryByRole("checkbox")).toBeNull(); a.unmount();
    answers[`GET ${DAILY}`] = { body: { ...data, set_up: false, message: "Run the migration." } };
    const b = render(<DailySummaries clientId="c1" />);
    expect(await screen.findByText("Run the migration.")).toBeInTheDocument(); b.unmount();
    answers[`GET ${DAILY}`] = { body: { ...data, schedule_ready: false, settings: { daily_enabled: true, language: "english" } } };
    render(<DailySummaries clientId="c1" />);
    expect(await screen.findByText(/morning job is not set up/)).toBeInTheDocument();
  });
});

describe("BrandingForm", () => {
  const data = { set_up: true, display_name: "Bright Ads", accent: "", contact_line: "", logo: null };
  it("warns about a pale colour, refuses SVG, and saves", async () => {
    answers["GET /api/branding"] = { body: data };
    answers["PUT /api/branding"] = (i) => ({ body: { ...data, ...JSON.parse(String(i!.body)), logo: null } });
    render(<BrandingForm />);
    fireEvent.change(await screen.findByLabelText("Colour"), { target: { value: "#ffff00" } });
    expect(screen.getByText(/Too light to read/)).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText(/Choose a file/), { target: { files: [new File(["<svg/>"], "l.svg", { type: "image/svg+xml" })] } });
    expect(screen.getByRole("alert")).toHaveTextContent("PNG, JPEG or WebP");
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(await screen.findByText("Saved.")).toBeInTheDocument();
    expect(calls.find((c) => c.method === "PUT")!.body).toEqual({ display_name: "Bright Ads", contact_line: "", accent: "#ffff00", logo: { kind: "keep" } });
  });
});

describe("WebhookForm", () => {
  it("says it is switched off without the platform key", async () => {
    answers["GET /api/branding/webhook"] = { body: { set_up: true, configured: false, url: "", enabled: false, secret_version: 1, secret: null } };
    render(<WebhookForm />);
    expect(await screen.findByText(/switched off on the platform/)).toBeInTheDocument();
    expect(screen.queryByRole("button")).toBeNull();
  });
  it("hides the secret until asked", async () => {
    answers["GET /api/branding/webhook"] = { body: { set_up: true, configured: true, url: "https://h.example/a", enabled: true, secret_version: 1, secret: "s".repeat(64) } };
    render(<WebhookForm />);
    fireEvent.click(await screen.findByRole("button", { name: "Show secret" }));
    expect(screen.getByText("s".repeat(64))).toBeInTheDocument();
  });
});
