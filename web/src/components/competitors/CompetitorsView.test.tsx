// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor, cleanup } from "@testing-library/react";
import CompetitorsView from "./CompetitorsView";

const fetchMock = vi.fn();
beforeEach(() => { fetchMock.mockReset(); vi.stubGlobal("fetch", fetchMock); });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const list = (o: Record<string, unknown> = {}) => ({ competitors: [{ id: "k1", name: "Rival", url: "https://rival.example/", notes: null, created_at: "2026-12-01T00:00:00Z", observation_count: 1, last_observed_at: "2026-12-05T00:00:00Z" }], ai_available: false, analyses_today: 2, analyses_per_day: 20, ...o });
const obs = { observations: [{ id: "o1", observed_at: "2026-12-05T00:00:00Z", source: "landing_page", url: "https://rival.example/", facts: [{ id: "title", label: "Page title", value: "Rival Roofing" }, { id: "https", label: "Uses https", value: true }], hypotheses: [{ text: "Free inspection may lower friction", fact_ids: ["forms"] }], recommended_tests: [], unknowns: ["Their budget"], limitations: ["Pages built by scripts may be incomplete"], ai_status: "ok" }] };

describe("CompetitorsView", () => {
  it("shows the honest intro, the list and an empty state", async () => {
    fetchMock.mockResolvedValueOnce(json(list({ competitors: [] })));
    render(<CompetitorsView clientId="c1" canWrite />);
    await screen.findByText("No competitors yet.");
    expect(screen.getByText(/cannot see a competitor's budget/i)).toBeTruthy();
  });
  it("read-only roles get no add form or action buttons", async () => {
    fetchMock.mockResolvedValueOnce(json(list()));
    render(<CompetitorsView clientId="c1" />);
    await screen.findByText("Rival");
    expect(screen.queryByText("Add competitor")).toBeNull();
    expect(screen.queryByText("Remove")).toBeNull();
    expect(screen.getByText(/can read this page but not add/)).toBeTruthy();
  });
  it("shows an error from the server", async () => {
    fetchMock.mockResolvedValueOnce(json({ error: "Boom" }, 500));
    render(<CompetitorsView clientId="c1" canWrite />);
    expect((await screen.findByRole("alert")).textContent).toContain("Boom");
  });
  it("keeps facts, hypotheses, unknowns and limits in separate sections", async () => {
    fetchMock.mockResolvedValueOnce(json(list())).mockResolvedValueOnce(json(obs));
    render(<CompetitorsView clientId="c1" canWrite />);
    fireEvent.click(await screen.findByText("Open"));
    const facts = await screen.findByLabelText("Facts");
    expect(facts.textContent).toContain("Page title: Rival Roofing");
    expect(facts.textContent).toContain("Uses https: yes");
    expect(facts.textContent).not.toContain("Free inspection");
    expect(screen.getByLabelText("Hypotheses").textContent).toContain("Free inspection may lower friction");
    expect(screen.getByLabelText("Unknowns").textContent).toContain("Their budget");
    expect(screen.getByLabelText("Limitations").textContent).toContain("incomplete");
    expect(screen.getByText(/Ad Library is not read automatically/)).toBeTruthy();
  });
  it("adding a blocked address shows the server message", async () => {
    fetchMock.mockResolvedValueOnce(json(list({ competitors: [] }))).mockResolvedValueOnce(json({ error: "That address cannot be fetched." }, 422));
    render(<CompetitorsView clientId="c1" canWrite />);
    await screen.findByText("No competitors yet.");
    fireEvent.change(screen.getByLabelText(/^Name/), { target: { value: "X" } });
    fireEvent.change(screen.getByLabelText(/Web address/), { target: { value: "http://localhost/" } });
    fireEvent.click(screen.getByText("Add competitor"));
    expect((await screen.findByText("That address cannot be fetched.")).getAttribute("role")).toBe("alert");
    expect(fetchMock.mock.calls[1][1].method).toBe("POST");
  });
  it("analyze posts to the analyze route and reloads", async () => {
    fetchMock.mockResolvedValueOnce(json(list())).mockResolvedValueOnce(json({ observations: [] })).mockResolvedValueOnce(json({ observation: {} }, 201)).mockResolvedValue(json({ observations: [] }));
    render(<CompetitorsView clientId="c1" canWrite />);
    fireEvent.click(await screen.findByText("Open"));
    fireEvent.click(await screen.findByText("Read this page now"));
    await waitFor(() => expect(fetchMock.mock.calls.some((c) => String(c[0]).endsWith("/competitors/k1/analyze") && c[1]?.method === "POST")).toBe(true));
  });
});
