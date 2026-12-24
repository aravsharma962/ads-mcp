// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { starters } from "@/lib/alerts/rules";
import type { AlertSettingsResponse, AlertsResponse } from "@/lib/alerts/types";
import AlertSettingsForm from "./AlertSettingsForm";
import AlertsView from "./AlertsView";

let data: unknown;
const sent: { url: string; method: string; body: any }[] = [];
let answer: (url: string, method: string) => { status?: number; body: unknown } = () => ({ body: {} });
beforeEach(() => {
  sent.length = 0; answer = () => ({ body: {} });
  vi.stubGlobal("fetch", vi.fn(async (url: string, init: any = {}) => {
    if (!init.method) return new Response(JSON.stringify(data));
    sent.push({ url, method: init.method, body: init.body ? JSON.parse(init.body) : undefined });
    const a = answer(url, init.method);
    return new Response(JSON.stringify(a.body), { status: a.status ?? 200 });
  }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const base: AlertsResponse = {
  set_up: true, can_edit: true, is_owner: true, schedule_ready: false, demo: false, currency: "INR", noun: "lead", timezone: "Asia/Kolkata", has_target: true,
  rules: [{ ...starters(true)[0].rule, id: "r1" }], checked_at: null, problem: null,
  alerts: [{ id: "a1", ad_name: "Reel", whole_account: false, status: "open", text: "₹3,000 spent and no leads.", created_at: new Date().toISOString(), closed_by: null, proposal: "sent", proposal_note: null }],
};

describe("alerts page", () => {
  it("shows alerts and rules, explains the missing schedule, and links a proposal to Approvals", async () => {
    data = base; render(<AlertsView clientId="c1" />);
    expect(await screen.findByRole("heading", { name: "1 new alert" })).toBeTruthy();
    expect(screen.getByText(/once the schedule is set up/)).toBeTruthy();
    expect(screen.getByRole("link", { name: "Open Approvals" }).getAttribute("href")).toBe("/clients/c1/approvals");
    expect(screen.getByText(/When cost per lead is above 1.5 times the target/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Mark as seen: Reel" }));
    await waitFor(() => expect(sent).toEqual([{ url: "/api/clients/c1/alerts/a1", method: "PUT", body: { status: "seen" } }]));
  });
  it("adds a ready-made rule only when asked", async () => {
    data = { ...base, rules: [], alerts: [] }; render(<AlertsView clientId="c1" />);
    fireEvent.click(await screen.findByRole("button", { name: "Add: Ads stopped spending" }));
    await waitFor(() => expect(sent).toEqual([{ url: "/api/clients/c1/alerts/rules", method: "POST", body: starters(true)[3].rule }]));
  });
  it("the sentence builder offers only choices that make sense, and refuses a bad number", async () => {
    data = base; render(<AlertsView clientId="c1" />);
    fireEvent.click(await screen.findByRole("button", { name: "Write a rule" }));
    const form = within(screen.getByRole("form", { name: "Rule" }));
    const options = (label: string | RegExp) => within(form.getByLabelText(label)).getAllByRole("option").map((o) => o.textContent);
    expect(options("over")).not.toContain("today");
    fireEvent.change(form.getByLabelText("When"), { target: { value: "spend" } }); expect(options("over")).toContain("today");
    fireEvent.change(form.getByLabelText("over"), { target: { value: "today" } });
    fireEvent.change(form.getByLabelText("is"), { target: { value: "below" } }); expect((form.getByLabelText("over") as HTMLSelectElement).value).toBe("yesterday");
    expect(options("Then")).toEqual(["tell me"]);
    fireEvent.change(form.getByLabelText("Limit"), { target: { value: "abc" } }); fireEvent.click(form.getByRole("button", { name: "Save rule" }));
    expect(form.getByRole("alert")).toBeTruthy(); expect(sent).toHaveLength(0);
    fireEvent.change(form.getByLabelText("Limit"), { target: { value: "2" } }); fireEvent.click(form.getByRole("button", { name: "Save rule" }));
    await waitFor(() => expect(sent[0]).toMatchObject({ method: "POST", body: { metric: "spend", direction: "below", value: 2, period: "yesterday" } }));
  });
  it("readers can look but not change; a missing database update is explained", async () => {
    data = { ...base, can_edit: false, is_owner: false }; const v = render(<AlertsView clientId="c1" />);
    await screen.findByText("Reel"); expect(screen.queryByRole("button")).toBeNull(); v.unmount();
    data = { ...base, set_up: false, message: "Run 020." }; render(<AlertsView clientId="c1" />);
    expect(await screen.findByText("Run 020.")).toBeTruthy();
  });
});

const settings: AlertSettingsResponse = {
  set_up: true, schedule_ready: true, language: "hinglish", quiet_from: 21, quiet_to: 8,
  telegram: { available: true, linked: false, on: false, last: null }, webhook: { available: false, on: false, last: null },
};
describe("alert settings", () => {
  it("links Telegram with a code, and shows why it did not work", async () => {
    data = settings; answer = (_u, m) => (m === "POST" ? { status: 201, body: { code: "ABCDEFGH23456789", bot: "ads_bot" } } : { status: 404, body: { error: "Not there yet." } });
    render(<AlertSettingsForm />);
    fireEvent.click(await screen.findByRole("button", { name: "Connect Telegram" }));
    expect((await screen.findByRole("link", { name: "Open the bot in Telegram" })).getAttribute("href")).toBe("https://t.me/ads_bot?start=ABCDEFGH23456789");
    fireEvent.click(screen.getByRole("button", { name: "I have sent it" }));
    expect((await screen.findByRole("alert")).textContent).toBe("Not there yet."); expect(screen.getAllByText("ABCDEFGH23456789", { exact: false }).length).toBeGreaterThan(0);
  });
  it("says what the platform still has to set, and saves quiet hours", async () => {
    data = { ...settings, telegram: { ...settings.telegram, available: false } }; render(<AlertSettingsForm />);
    expect(await screen.findByText(/TELEGRAM_BOT_TOKEN/)).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Quiet from"), { target: { value: "22" } });
    await waitFor(() => expect(sent).toEqual([{ url: "/api/alerts/settings", method: "PUT", body: { quiet_from: 22 } }]));
  });
});
