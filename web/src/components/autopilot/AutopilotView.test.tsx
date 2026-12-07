// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, waitFor, fireEvent } from "@testing-library/react";
import AutopilotView from "./AutopilotView";
import type { AutopilotResponse } from "@/lib/autopilot/types";

const fetchMock = vi.fn();
beforeEach(() => { fetchMock.mockReset(); vi.stubGlobal("fetch", fetchMock); });
afterEach(() => vi.unstubAllGlobals());
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const base = (o: Partial<AutopilotResponse> = {}): AutopilotResponse => ({
  settings: { mode: "dry_run", max_pauses_per_run: 3, max_pauses_per_day: 5 },
  runs: [{ id: "r1", created_at: "2026-12-07T06:00:00Z", mode: "dry_run", ad_id: "a1", ad_name: "Winter ad", decision: "would_pause", detail: "Cost per result up 40%" }],
  platform_enabled: true, writes_enabled: true, ...o,
});

describe("AutopilotView", () => {
  it("shows settings, the explanation and the recent decisions", async () => {
    fetchMock.mockResolvedValueOnce(json(base()));
    render(<AutopilotView clientId="c1" isOwner />);
    await screen.findByLabelText("Mode");
    expect((screen.getByLabelText("Mode") as HTMLSelectElement).value).toBe("dry_run");
    expect((screen.getByLabelText("Max pauses per run") as HTMLInputElement).value).toBe("3");
    expect(screen.getByText(/never raises budgets/i)).toBeTruthy();
    expect(screen.getByText("Winter ad")).toBeTruthy();
    expect(screen.getByText("Would pause")).toBeTruthy();
    expect(screen.getByText("Cost per result up 40%")).toBeTruthy();
  });

  it("members see everything read-only", async () => {
    fetchMock.mockResolvedValueOnce(json(base()));
    render(<AutopilotView clientId="c1" isOwner={false} />);
    await screen.findByLabelText("Mode");
    expect((screen.getByLabelText("Mode") as HTMLSelectElement).disabled).toBe(true);
    expect((screen.getByLabelText("Max pauses per day") as HTMLInputElement).disabled).toBe(true);
    expect(screen.queryByRole("button", { name: "Save" })).toBeNull();
    expect(screen.getByText(/Only the agency owner/)).toBeTruthy();
  });

  it("going live needs the confirm checkbox, then saves confirm_live", async () => {
    fetchMock.mockResolvedValueOnce(json(base())).mockResolvedValueOnce(json({ mode: "live", max_pauses_per_run: 3, max_pauses_per_day: 5 }));
    render(<AutopilotView clientId="c1" isOwner />);
    fireEvent.change(await screen.findByLabelText("Mode"), { target: { value: "live" } });
    const save = screen.getByRole("button", { name: "Save" }) as HTMLButtonElement;
    expect(save.disabled).toBe(true);
    fireEvent.click(screen.getByLabelText("Confirm live"));
    expect(screen.getByText("I understand this pauses ads in my live Meta account")).toBeTruthy();
    expect(save.disabled).toBe(false);
    fireEvent.click(save);
    await screen.findByText("Saved.");
    const [url, init] = fetchMock.mock.calls[1];
    expect(url).toBe("/api/clients/c1/autopilot");
    expect(init.method).toBe("PUT");
    expect(JSON.parse(init.body)).toEqual({ mode: "live", max_pauses_per_run: 3, max_pauses_per_day: 5, confirm_live: true });
  });

  it("dry run / off saves without confirm_live; Save is disabled until something changes", async () => {
    fetchMock.mockResolvedValueOnce(json(base())).mockResolvedValueOnce(json({}));
    render(<AutopilotView clientId="c1" isOwner />);
    const save = (await screen.findByRole("button", { name: "Save" })) as HTMLButtonElement;
    expect(save.disabled).toBe(true);
    fireEvent.change(screen.getByLabelText("Max pauses per run"), { target: { value: "2" } });
    expect(save.disabled).toBe(false);
    fireEvent.click(save);
    await screen.findByText("Saved.");
    expect(JSON.parse(fetchMock.mock.calls[1][1].body)).toEqual({ mode: "dry_run", max_pauses_per_run: 2, max_pauses_per_day: 5 });
    expect((screen.getByRole("button", { name: "Save" }) as HTMLButtonElement).disabled).toBe(true);   // nothing changed since the save
  });

  it("shows the server error and not 'Saved.'", async () => {
    fetchMock.mockResolvedValueOnce(json(base())).mockResolvedValueOnce(json({ error: "Daily limit must be at least the per-run limit." }, 400));
    render(<AutopilotView clientId="c1" isOwner />);
    fireEvent.change(await screen.findByLabelText("Max pauses per run"), { target: { value: "9" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(screen.getByRole("alert").textContent).toMatch(/Daily limit/));
    expect(screen.queryByText("Saved.")).toBeNull();
  });

  it("banners when the platform or Meta writes are off; empty runs message", async () => {
    fetchMock.mockResolvedValueOnce(json(base({ platform_enabled: false, writes_enabled: false, runs: [] })));
    render(<AutopilotView clientId="c1" isOwner />);
    await screen.findByText(/switched off for this platform/);
    expect(screen.getByText(/Live mode is not available yet/)).toBeTruthy();
    expect(screen.getByText(/Nothing yet/)).toBeTruthy();
  });
});
