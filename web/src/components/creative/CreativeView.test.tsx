// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor, cleanup } from "@testing-library/react";
import CreativeView from "./CreativeView";

const fetchMock = vi.fn();
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const asset = (o: Record<string, unknown> = {}) => ({ id: "a1", root_id: "a1", version: 1, kind: "headline", content: "Free roof check", angle: null, status: "draft", policy_flags: [], ...o });
const lib = (assets: unknown[] = [asset()], ai = true) => ({ assets, ai_available: ai, policy_note: "This is a quick automatic check only. It is not an approval from Meta, and Meta may still reject the ad." });
const fatigue = { ad_account: true, ads: [{ ad_id: "1", name: "Tired ad", level: "fatigued", signals: ["Frequency is high"], suggestion: "Refresh with a NEW original concept" }] };
function route(l: unknown, f: unknown = fatigue) {
  fetchMock.mockImplementation(async (url: string, init?: { method?: string }) => {
    if (init?.method && init.method !== "GET") return json({ asset: {} }, 201);
    if (String(url).endsWith("/fatigue")) return json(f);
    return json(l);
  });
}
beforeEach(() => { fetchMock.mockReset(); vi.stubGlobal("fetch", fetchMock); });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe("CreativeView", () => {
  it("states it is not a Meta approval and shows library and fatigue", async () => {
    route(lib([asset({ policy_flags: [{ category: "health_claim", severity: "needs_human_review", message: "Health wording needs review", match: "x" }] })]));
    render(<CreativeView clientId="c1" canWrite canApprove />);
    await screen.findByText("Free roof check");
    expect(screen.getByText(/not an approval from Meta/)).toBeTruthy();
    expect(screen.getByText(/Needs a person to review: Health wording needs review/)).toBeTruthy();
    expect((await screen.findByText("Tired ad"))).toBeTruthy();
    expect(screen.getByText(/Fatigued/)).toBeTruthy();
  });
  it("read-only: no forms or action buttons, but history is available", async () => {
    route(lib());
    render(<CreativeView clientId="c1" />);
    await screen.findByText("Free roof check");
    expect(screen.queryByText("Save as draft")).toBeNull();
    expect(screen.queryByText("Approve")).toBeNull();
    expect(screen.queryByText("Edit")).toBeNull();
    expect(screen.getByText("History")).toBeTruthy();
  });
  it("creative editors can write but not approve", async () => {
    route(lib());
    render(<CreativeView clientId="c1" canWrite />);
    await screen.findByText("Free roof check");
    expect(screen.getByText("Save as draft")).toBeTruthy();
    expect(screen.getByText("Edit")).toBeTruthy();
    expect(screen.queryByText("Approve")).toBeNull();
  });
  it("empty library and no ad account show clear messages; errors show alerts", async () => {
    route(lib([]), { ad_account: false, ads: [] });
    render(<CreativeView clientId="c1" canWrite />);
    await screen.findByText("No texts yet.");
    await screen.findByText("Connect an ad account to see ad fatigue.");
    cleanup();
    fetchMock.mockReset().mockResolvedValue(json({ error: "Nope" }, 500));
    render(<CreativeView clientId="c1" />);
    await waitFor(() => expect(screen.getAllByRole("alert").length).toBeGreaterThan(0));
  });
  it("AI form is disabled with a plain message when AI is not set up", async () => {
    route(lib([], false));
    render(<CreativeView clientId="c1" canWrite />);
    await screen.findByText(/AI is not set up for this workspace/);
    fireEvent.change(screen.getByLabelText(/Describe the offer/), { target: { value: "Roof repair offer in Pune" } });
    expect((screen.getByText("Suggest 3 ideas") as HTMLButtonElement).disabled).toBe(true);
  });
  it("saving a draft posts kind and text", async () => {
    route(lib([]));
    render(<CreativeView clientId="c1" canWrite />);
    await screen.findByText("No texts yet.");
    fireEvent.change(screen.getByLabelText("Text"), { target: { value: "Fresh headline" } });
    fireEvent.click(screen.getByText("Save as draft"));
    await waitFor(() => {
      const c = fetchMock.mock.calls.find((x) => x[1]?.method === "POST");
      expect(JSON.parse(c![1].body)).toEqual({ kind: "headline", content: "Fresh headline" });
    });
  });
  it("approving text that needs review asks for confirmation first, and retries only if confirmed", async () => {
    let first = true;
    fetchMock.mockImplementation(async (url: string, init?: { method?: string }) => {
      if (init?.method === "PATCH") {
        if (first) { first = false; return json({ error: "This text needs a person to review it first. confirm with acknowledge_review." }, 409); }
        return json({ asset: {} });
      }
      return json(String(url).endsWith("/fatigue") ? fatigue : lib());
    });
    const confirm = vi.fn().mockReturnValue(true);
    vi.stubGlobal("confirm", confirm);
    render(<CreativeView clientId="c1" canWrite canApprove />);
    fireEvent.click(await screen.findByText("Approve"));
    await waitFor(() => expect(confirm).toHaveBeenCalled());
    await waitFor(() => {
      const patches = fetchMock.mock.calls.filter((x) => x[1]?.method === "PATCH");
      expect(patches).toHaveLength(2);
      expect(JSON.parse(patches[1][1].body)).toEqual({ status: "approved", acknowledge_review: true });
    });
  });
  it("declining the confirmation approves nothing", async () => {
    fetchMock.mockImplementation(async (url: string, init?: { method?: string }) => {
      if (init?.method === "PATCH") return json({ error: "needs review acknowledge_review" }, 409);
      return json(String(url).endsWith("/fatigue") ? fatigue : lib());
    });
    vi.stubGlobal("confirm", vi.fn().mockReturnValue(false));
    render(<CreativeView clientId="c1" canWrite canApprove />);
    fireEvent.click(await screen.findByText("Approve"));
    await screen.findByText("Not approved.");
    expect(fetchMock.mock.calls.filter((x) => x[1]?.method === "PATCH")).toHaveLength(1);
  });
});
