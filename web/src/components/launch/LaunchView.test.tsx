// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, waitFor, fireEvent } from "@testing-library/react";
import LaunchView from "./LaunchView";

const fetchMock = vi.fn();
beforeEach(() => { fetchMock.mockReset(); vi.stubGlobal("fetch", fetchMock); });
afterEach(() => vi.unstubAllGlobals());
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const accounts = { accounts: [{ platform: "meta", external_id: "act_111" }], currency: "INR" };

describe("LaunchView", () => {
  it("owner flow: campaign first, then the ad set appears; both say paused", async () => {
    fetchMock.mockResolvedValueOnce(json(accounts))
      .mockResolvedValueOnce(json({ ok: true, id: "120200000001", step: "campaign" }, 201))
      .mockResolvedValueOnce(json({ ok: true, id: "120200000002", step: "adset" }, 201));
    render(<LaunchView clientId="c1" isOwner />);
    await screen.findByLabelText("Campaign name");
    expect(screen.queryByLabelText("Ad set name")).toBeNull();
    expect(screen.getByText(/starts/i).textContent).toMatch(/PAUSED/);
    fireEvent.change(screen.getByLabelText("Campaign name"), { target: { value: "Diwali" } });
    fireEvent.change(screen.getByLabelText("Daily budget"), { target: { value: "500" } });
    fireEvent.click(screen.getByRole("button", { name: /create paused campaign/i }));
    await screen.findByText(/Campaign created \(paused\)/);
    const body1 = JSON.parse(fetchMock.mock.calls[1][1].body);
    expect(body1).toEqual({ step: "campaign", account: "act_111", name: "Diwali", daily_budget: 500 });
    fireEvent.change(await screen.findByLabelText("Ad set name"), { target: { value: "India" } });
    fireEvent.click(screen.getByRole("button", { name: /create paused ad set/i }));
    await screen.findByText(/Ad set created \(paused\)/);
    const body2 = JSON.parse(fetchMock.mock.calls[2][1].body);
    expect(body2).toMatchObject({ step: "adset", campaign_id: "120200000001", countries: ["IN"], age_min: 21, age_max: 45, gender: "all" });
  });

  it("shows the server's plain error and creates nothing locally", async () => {
    fetchMock.mockResolvedValueOnce(json(accounts)).mockResolvedValueOnce(json({ error: "Creating campaigns in Meta is not enabled on this platform yet." }, 409));
    render(<LaunchView clientId="c1" isOwner />);
    fireEvent.change(await screen.findByLabelText("Campaign name"), { target: { value: "X" } });
    fireEvent.change(screen.getByLabelText("Daily budget"), { target: { value: "100" } });
    fireEvent.click(screen.getByRole("button", { name: /create paused campaign/i }));
    await waitFor(() => expect(screen.getByRole("alert").textContent).toMatch(/not enabled/));
    expect(screen.queryByLabelText("Ad set name")).toBeNull();
  });

  it("button stays disabled until name and a positive budget are given", async () => {
    fetchMock.mockResolvedValueOnce(json(accounts));
    render(<LaunchView clientId="c1" isOwner />);
    const btn = await screen.findByRole("button", { name: /create paused campaign/i });
    expect((btn as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(screen.getByLabelText("Campaign name"), { target: { value: "X" } });
    fireEvent.change(screen.getByLabelText("Daily budget"), { target: { value: "0" } });
    expect((btn as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(screen.getByLabelText("Daily budget"), { target: { value: "50" } });
    expect((btn as HTMLButtonElement).disabled).toBe(false);
  });

  it("members see no form; no Meta account shows a hint", async () => {
    fetchMock.mockResolvedValueOnce(json(accounts));
    const { unmount } = render(<LaunchView clientId="c1" isOwner={false} />);
    await screen.findByText(/Only the agency owner/);
    expect(screen.queryByLabelText("Campaign name")).toBeNull();
    unmount();
    fetchMock.mockResolvedValueOnce(json({ accounts: [], currency: "INR" }));
    render(<LaunchView clientId="c1" isOwner />);
    await screen.findByText(/Connect a Meta ad account first/);
  });
});
