// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, waitFor, fireEvent } from "@testing-library/react";
import ApprovalsView, { expiresIn, describeKind, NOT_SWITCHED_ON } from "./ApprovalsView";
import type { DecisionRow, DecisionsResponse, DecisionStatus } from "@/lib/decisions/types";
import type { ActionsResponse, AdAction, PeriodStats } from "@/lib/actions/types";

const NOW = "2026-12-08T10:00:00.000Z";
const stats: PeriodStats = { spend: 100, impressions: 5000, link_clicks: 100, results: 10, frequency: 2, ctr: 2, cost_per_result: 10 };
const dec = (status: DecisionStatus, o: Partial<DecisionRow> = {}): DecisionRow => ({
  id: `d-${status}`, client_id: "c1", kind: "pause", ad_id: `ad-${status}`, ad_name: `Ad ${status}`,
  payload: { kind: "pause", ad_id: `ad-${status}`, ad_name: `Ad ${status}`, verdict: "pause", confidence: "high", reasons: ["Cost per result is 40% higher."],
    window_days: 7, data_timestamp: "2026-12-08T09:00:00.000Z", currency: "INR", recent: { spend: 1234.5, impressions: 8000, results: 3, cost_per_result: 411.5 } },
  payload_hash: `hash-${status}`, status, expires_at: "2026-12-08T13:05:00.000Z", created_at: "2026-12-08T09:00:00.000Z",
  approved_at: null, rejected_at: null, reject_reason: null, executed_at: null, result: null, error: null, policy_version: "p1.0", ...o,
});
const action = (o: Partial<AdAction> = {}): AdAction => ({
  ad_id: "sug1", name: "Suggested ad", thumbnail_url: null, campaign_id: null, adset_id: null, verdict: "scale", confidence: "medium",
  reasons: [], signals: { frequency: false, ctr_drop: false, cost_rise: false }, recent: stats, previous: stats, suggestion: "", ...o,
});
const actionsResp = (actions: AdAction[] = []): ActionsResponse => ({
  currency: "INR", business_type: "lead_gen", result_label: "lead", rules: {} as ActionsResponse["rules"],
  windows: { recent: { from: "a", to: "b" }, previous: { from: "c", to: "d" } }, actions, winners: [],
  counts: { too_early: 0, keep_watch: 0, scale: 0, refresh_creative: 0, pause: 0 },
});

const fetchMock = vi.fn();
beforeEach(() => { fetchMock.mockReset(); vi.stubGlobal("fetch", fetchMock); });
afterEach(() => vi.unstubAllGlobals());
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

function serve(decisions: DecisionRow[], opts: { writes?: boolean; actions?: AdAction[]; post?: () => Response } = {}) {
  fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
    if (init?.method === "POST") return opts.post ? opts.post() : json({ decision: decisions[0] });
    if (String(url).endsWith("/decisions")) return json({ decisions, now: NOW, writes_enabled: opts.writes ?? true } satisfies DecisionsResponse);
    if (String(url).endsWith("/actions")) return json(actionsResp(opts.actions ?? []));
    return json({}, 404);
  });
}
const posts = () => fetchMock.mock.calls.filter((c) => c[1]?.method === "POST");

describe("helpers", () => {
  it("formats expiry from the server clock and action wording", () => {
    expect(expiresIn("2026-12-08T13:05:00.000Z", NOW)).toBe("Expires in 3h 5m");
    expect(expiresIn("2026-12-08T09:00:00.000Z", NOW)).toBe("Expired");
    expect(describeKind("pause")).toBe("Pause this ad");
    expect(describeKind("reduce", 20)).toBe("Lower budget by 20%");
    expect(describeKind("scale", 20)).toBe("Raise budget by at most 20%");
  });
});

describe("ApprovalsView", () => {
  it("shows each tab's rows", async () => {
    serve([dec("pending"), dec("approved"), dec("executed"), dec("failed"), dec("blocked"), dec("rejected"), dec("expired")]);
    render(<ApprovalsView clientId="c1" isOwner />);
    expect(await screen.findByText("Ad pending")).toBeTruthy();
    expect(screen.getByText("Ad approved")).toBeTruthy();
    expect(screen.queryByText("Ad executed")).toBeNull();
    fireEvent.click(screen.getByRole("tab", { name: /Implemented/ }));
    expect(screen.getByText("Ad executed")).toBeTruthy();
    fireEvent.click(screen.getByRole("tab", { name: /Blocked/ }));
    expect(screen.getByText("Ad failed")).toBeTruthy();
    expect(screen.getByText("Ad blocked")).toBeTruthy();
    fireEvent.click(screen.getByRole("tab", { name: /Closed/ }));
    expect(screen.getByText("Ad rejected")).toBeTruthy();
    expect(screen.getByText("Ad expired")).toBeTruthy();
  });

  it("shows evidence, numbers and a live expiry on a card", async () => {
    serve([dec("pending")]);
    render(<ApprovalsView clientId="c1" isOwner />);
    expect(await screen.findByText(/Cost per result is 40% higher/)).toBeTruthy();
    expect(screen.getByText(/Pause this ad/)).toBeTruthy();
    expect(screen.getByText(/₹1,23[45]/)).toBeTruthy();
    expect(screen.getByText("Expires in 3h 5m")).toBeTruthy();
  });

  it("owner sees buttons, non-owner sees none", async () => {
    serve([dec("pending")], { actions: [action({ verdict: "pause" })] });
    const { unmount } = render(<ApprovalsView clientId="c1" isOwner />);
    expect(await screen.findByRole("button", { name: "Approve" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Reject" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Send for approval" })).toBeTruthy();
    unmount();
    serve([dec("pending")], { actions: [action({ verdict: "pause" })] });
    render(<ApprovalsView clientId="c1" isOwner={false} />);
    await screen.findByText("Ad pending");
    expect(screen.queryByRole("button", { name: "Approve" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Reject" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Send for approval" })).toBeNull();
    expect(screen.getByText(/Only the agency owner/)).toBeTruthy();
  });

  it("approve sends the card's payload_hash", async () => {
    serve([dec("pending", { payload_hash: "abc123" })]);
    render(<ApprovalsView clientId="c1" isOwner />);
    fireEvent.click(await screen.findByRole("button", { name: "Approve" }));
    await waitFor(() => expect(posts().length).toBe(1));
    const [url, init] = posts()[0];
    expect(url).toBe("/api/clients/c1/decisions/d-pending/approve");
    expect(JSON.parse(init.body)).toEqual({ payload_hash: "abc123" });
  });

  it("reject sends the optional reason", async () => {
    serve([dec("pending")]);
    render(<ApprovalsView clientId="c1" isOwner />);
    fireEvent.click(await screen.findByRole("button", { name: "Reject" }));
    fireEvent.change(screen.getByLabelText(/Reason/), { target: { value: "not now" } });
    fireEvent.click(screen.getByRole("button", { name: "Confirm reject" }));
    await waitFor(() => expect(posts().length).toBe(1));
    expect(posts()[0][0]).toBe("/api/clients/c1/decisions/d-pending/reject");
    expect(JSON.parse(posts()[0][1].body)).toEqual({ reason: "not now" });
  });

  it("execute runs on an approved card when writes are on", async () => {
    serve([dec("approved")], { writes: true });
    render(<ApprovalsView clientId="c1" isOwner />);
    fireEvent.click(await screen.findByRole("button", { name: "Execute" }));
    await waitFor(() => expect(posts().length).toBe(1));
    expect(posts()[0][0]).toBe("/api/clients/c1/decisions/d-approved/execute");
  });

  it("execute is disabled with an explanation when writes are off", async () => {
    serve([dec("approved")], { writes: false });
    render(<ApprovalsView clientId="c1" isOwner />);
    const btn = (await screen.findByRole("button", { name: "Execute" })) as HTMLButtonElement;
    expect(btn.disabled).toBe(true);
    expect(screen.getAllByText(new RegExp(NOT_SWITCHED_ON)).length).toBeGreaterThan(0);
    fireEvent.click(btn);
    expect(posts().length).toBe(0);
  });

  it("shows the server's error text when an action fails", async () => {
    serve([dec("pending")], { post: () => json({ error: "This approval has expired. Send a new proposal." }, 410) });
    render(<ApprovalsView clientId="c1" isOwner />);
    fireEvent.click(await screen.findByRole("button", { name: "Approve" }));
    expect((await screen.findByRole("alert")).textContent).toContain("This approval has expired");
  });

  it("does not send twice on a double click", async () => {
    let release: (r: Response) => void = () => {};
    serve([dec("pending")], { post: () => { throw new Error("unused"); } });
    fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
      if (init?.method === "POST") return new Promise<Response>((r) => { release = r; });
      if (String(url).endsWith("/decisions")) return json({ decisions: [dec("pending")], now: NOW, writes_enabled: true });
      return json(actionsResp());
    });
    render(<ApprovalsView clientId="c1" isOwner />);
    const btn = await screen.findByRole("button", { name: "Approve" });
    fireEvent.click(btn);
    fireEvent.click(btn);
    expect(posts().length).toBe(1);
    release(json({ decision: dec("approved") }));
  });

  it("send for approval posts the ad and kind; open decisions are not suggested twice", async () => {
    serve([dec("pending", { ad_id: "sug2", kind: "pause" })], { actions: [action({ ad_id: "sug1", verdict: "scale" }), action({ ad_id: "sug2", name: "Dup", verdict: "pause" })] });
    render(<ApprovalsView clientId="c1" isOwner />);
    fireEvent.click(await screen.findByRole("button", { name: "Send for approval" }));
    await waitFor(() => expect(posts().length).toBe(1));
    expect(posts()[0][0]).toBe("/api/clients/c1/decisions");
    expect(JSON.parse(posts()[0][1].body)).toEqual({ ad_id: "sug1", kind: "scale" });
    expect(screen.queryByText("Dup")).toBeNull();
  });

  it("does not suggest an ad that Today says to leave alone, for example one just paused", async () => {
    fetchMock.mockImplementation(async (url: string) => String(url).endsWith("/decisions")
      ? json({ decisions: [], now: NOW, writes_enabled: true })
      : json({ ...actionsResp([action({ ad_id: "sug1", name: "Just paused", verdict: "pause" }), action({ ad_id: "sug2", name: "Still open", verdict: "pause" })]), held: ["sug1"] }));
    render(<ApprovalsView clientId="c1" isOwner />);
    expect(await screen.findByText("Still open")).toBeTruthy();
    expect(screen.queryByText("Just paused")).toBeNull();
  });

  it("suggests the same budget cut as Today", async () => {
    serve([], { actions: [action({ verdict: "refresh_creative", confidence: "medium" }), action({ ad_id: "low", name: "Low", verdict: "refresh_creative", confidence: "low" })] });
    render(<ApprovalsView clientId="c1" isOwner />);
    expect(await screen.findByText(/Lower budget by 20%/)).toBeTruthy();
    expect(screen.queryByText("Low")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Send for approval" }));
    await waitFor(() => expect(posts().length).toBe(1));
    expect(JSON.parse(posts()[0][1].body)).toEqual({ ad_id: "sug1", kind: "reduce" });
  });

  it("a change stuck for 15 minutes can be settled by the owner, a fresh one cannot", async () => {
    serve([dec("executing", { executing_at: "2026-12-08T09:50:00.000Z" })]);
    const { unmount } = render(<ApprovalsView clientId="c1" isOwner />);
    expect(await screen.findByText("Running...")).toBeTruthy();
    expect(screen.queryByText("Check Meta")).toBeNull();
    unmount();
    const old = { executing_at: "2026-12-08T09:45:00.000Z" };
    serve([dec("executing", old)]);
    const second = render(<ApprovalsView clientId="c1" />);
    expect(await screen.findByText("Check Meta")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /done/ })).toBeNull();
    second.unmount();
    serve([dec("executing", old)]);
    render(<ApprovalsView clientId="c1" isOwner />);
    fireEvent.click(await screen.findByRole("button", { name: "It was not done" }));
    await waitFor(() => expect(posts().length).toBe(1));
    expect(posts()[0][0]).toBe("/api/clients/c1/decisions/d-executing/resolve");
    expect(JSON.parse(posts()[0][1].body)).toEqual({ outcome: "not_done" });
  });

  it("says when an executed change was blocked instead of done", async () => {
    serve([dec("approved")], { post: () => json({ decision: dec("blocked", { error: "Budget too small." }) }) });
    render(<ApprovalsView clientId="c1" isOwner />);
    fireEvent.click(await screen.findByRole("button", { name: "Execute" }));
    expect(await screen.findByText(/Not done\. Budget too small\./)).toBeTruthy();
  });

  it("shows empty states and a load error", async () => {
    serve([]);
    const { unmount } = render(<ApprovalsView clientId="c1" isOwner />);
    expect(await screen.findByText("Nothing here yet.")).toBeTruthy();
    expect(screen.getByText(/No ads need a pause/)).toBeTruthy();
    unmount();
    fetchMock.mockImplementation(async () => json({ error: "Could not load approvals." }, 500));
    render(<ApprovalsView clientId="c1" isOwner />);
    expect((await screen.findAllByRole("alert"))[0].textContent).toContain("Could not load approvals.");
  });
});
