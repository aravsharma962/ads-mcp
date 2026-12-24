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
    expect(body1).toEqual({ step: "campaign", account: "act_111", name: "Diwali", daily_budget: 500, objective: "OUTCOME_TRAFFIC" });
    fireEvent.change(await screen.findByLabelText("Ad set name"), { target: { value: "India" } });
    fireEvent.click(screen.getByRole("button", { name: /create paused ad set/i }));
    await screen.findByText(/Ad set created \(paused\)/);
    const body2 = JSON.parse(fetchMock.mock.calls[2][1].body);
    expect(body2).toMatchObject({ step: "adset", campaign_id: "120200000001", countries: ["IN"], age_min: 21, age_max: 45, gender: "all" });
  });

  it("ad step appears only after the ad set and posts the right body", async () => {
    fetchMock.mockResolvedValueOnce(json(accounts))
      .mockResolvedValueOnce(json({ ok: true, id: "120200000001", step: "campaign" }, 201))
      .mockResolvedValueOnce(json({ ok: true, id: "120200000002", step: "adset" }, 201))
      .mockResolvedValueOnce(json({ ok: true, id: "777000222", step: "ad", creative_id: "555000111" }, 201));
    render(<LaunchView clientId="c1" isOwner />);
    await screen.findByLabelText("Campaign name");
    expect(screen.queryByLabelText("Ad name")).toBeNull();
    fireEvent.change(screen.getByLabelText("Campaign name"), { target: { value: "D" } });
    fireEvent.change(screen.getByLabelText("Daily budget"), { target: { value: "500" } });
    fireEvent.click(screen.getByRole("button", { name: /create paused campaign/i }));
    fireEvent.change(await screen.findByLabelText("Ad set name"), { target: { value: "IN" } });
    expect(screen.queryByLabelText("Ad name")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /create paused ad set/i }));
    fireEvent.change(await screen.findByLabelText("Ad name"), { target: { value: "Ad1" } });
    const btn = screen.getByRole("button", { name: /create paused ad$/i });
    expect((btn as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(screen.getByLabelText("Page ID"), { target: { value: "1000000000001" } });
    fireEvent.change(screen.getByLabelText("Image URL"), { target: { value: "https://cdn.example.com/a.jpg" } });
    fireEvent.change(screen.getByLabelText("Website URL"), { target: { value: "https://example.com" } });
    fireEvent.change(screen.getByLabelText("Primary text"), { target: { value: "Sale" } });
    fireEvent.change(screen.getByLabelText("Headline"), { target: { value: "50% off" } });
    fireEvent.change(screen.getByLabelText("Button"), { target: { value: "SHOP_NOW" } });
    fireEvent.click(btn);
    await screen.findByText(/Ad created \(paused\)/);
    expect(JSON.parse(fetchMock.mock.calls[3][1].body)).toEqual({
      step: "ad", account: "act_111", ad_set_id: "120200000002", name: "Ad1", page_id: "1000000000001",
      image_url: "https://cdn.example.com/a.jpg", link_url: "https://example.com", message: "Sale", headline: "50% off", call_to_action_type: "SHOP_NOW",
    });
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

  it("Sales: pixel field with notice, required, and the objective is carried into the ad set step", async () => {
    fetchMock.mockResolvedValueOnce(json(accounts))
      .mockResolvedValueOnce(json({ ok: true, id: "120200000001", step: "campaign" }, 201))
      .mockResolvedValueOnce(json({ ok: true, id: "120200000002", step: "adset" }, 201));
    render(<LaunchView clientId="c1" isOwner />);
    await screen.findByLabelText("Campaign name");
    expect(screen.queryByLabelText("Pixel ID")).toBeNull();
    fireEvent.change(screen.getByLabelText("Objective"), { target: { value: "OUTCOME_SALES" } });
    expect(screen.getByText(/pixel must already be firing this event/i)).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Campaign name"), { target: { value: "S" } });
    fireEvent.change(screen.getByLabelText("Daily budget"), { target: { value: "500" } });
    const btn = screen.getByRole("button", { name: /create paused campaign/i }) as HTMLButtonElement;
    expect(btn.disabled).toBe(true);
    fireEvent.change(screen.getByLabelText("Pixel ID"), { target: { value: "abc" } });
    expect(btn.disabled).toBe(true);
    fireEvent.change(screen.getByLabelText("Pixel ID"), { target: { value: "123456789" } });
    expect(btn.disabled).toBe(false);
    fireEvent.click(btn);
    fireEvent.change(await screen.findByLabelText("Ad set name"), { target: { value: "IN" } });
    expect(JSON.parse(fetchMock.mock.calls[1][1].body)).toMatchObject({ objective: "OUTCOME_SALES", pixel_id: "123456789" });
    fireEvent.click(screen.getByRole("button", { name: /create paused ad set/i }));
    await screen.findByText(/Ad set created \(paused\)/);
    expect(JSON.parse(fetchMock.mock.calls[2][1].body)).toMatchObject({ step: "adset", objective: "OUTCOME_SALES", pixel_id: "123456789" });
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

  it("with a plan: target first, and the cost goal goes with the campaign", async () => {
    fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
      if (init?.method === "POST") return json({ ok: true, id: "120200000001", step: "campaign" }, 201);
      return url.endsWith("/today") ? json({ totals: { cost: 357 } }) : json(accounts);
    });
    render(<LaunchView clientId="c1" isOwner plan={{ noun: "lead", target: 400, objective: "OUTCOME_LEADS" }} />);
    fireEvent.change(await screen.findByLabelText("Daily budget"), { target: { value: "300" } });
    expect(screen.getByRole("alert").textContent).toMatch(/at least the cost of one lead/);
    fireEvent.change(screen.getByLabelText("Daily budget"), { target: { value: "3000" } });
    expect(screen.getByText("About 52 leads a week")).toBeInTheDocument();
    expect(await screen.findByText(/Realistic\. You pay ₹357 per lead now/)).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Campaign name"), { target: { value: "Clinic" } });
    fireEvent.change(screen.getByLabelText("Pixel ID"), { target: { value: "1234567890" } });
    fireEvent.click(screen.getByRole("button", { name: /create paused campaign/i }));
    await screen.findByText(/Campaign created \(paused\)/);
    const sent = fetchMock.mock.calls.find((c) => c[1]?.method === "POST")!;
    expect(JSON.parse(sent[1].body)).toMatchObject({ objective: "OUTCOME_LEADS", daily_budget: 3000, cost_goal: 400 });
  });
});
