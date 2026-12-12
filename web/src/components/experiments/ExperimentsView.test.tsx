// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import ExperimentsView from "./ExperimentsView";

const fetchMock = vi.fn();
beforeEach(() => { fetchMock.mockReset(); vi.stubGlobal("fetch", fetchMock); });
afterEach(() => vi.unstubAllGlobals());
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const exp = (o: Record<string, unknown> = {}) => ({
  id: "e1", name: "Hook test", hypothesis: "Shorter hook lifts CTR", primary_metric: "ctr", guardrails: [{ name: "Frequency", higher_is_better: false, max_worsen_pct: 10 }],
  treatment: {}, baseline: {}, scope_ids: ["a1"], attribution_window_days: 7, min_sample: 1000, duration_days: 14, stopping_rules: "x",
  start_date: null, status: "draft", created_at: "2026-12-01", concluded_at: null, latest_verdict: null, ...o,
});
/** Routes the three GETs by url; extra handlers are matched first. */
function serve(experiments: unknown[], opts: { can_write?: boolean; can_review?: boolean; lessons?: unknown[]; extra?: (url: string, init?: RequestInit) => Response | undefined } = {}) {
  fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
    const x = opts.extra?.(url, init);
    if (x) return x;
    if (url.endsWith("/experiments")) return json({ experiments, can_write: opts.can_write ?? true, can_review: opts.can_review ?? true });
    if (url.endsWith("/lessons")) return json({ lessons: opts.lessons ?? [], playbook_version: 2, can_write: opts.can_write ?? true, can_review: opts.can_review ?? true });
    if (/experiments\/[^/]+$/.test(url)) return json({ experiment: experiments[0], outcomes: [] });
    return json({}, 404);
  });
}

describe("ExperimentsView", () => {
  it("says nothing here changes Meta and that results are not proof", async () => {
    serve([]);
    render(<ExperimentsView clientId="c1" />);
    expect(await screen.findByText(/Nothing here changes anything in Meta/)).toBeTruthy();
    expect(screen.getByText(/not proof/)).toBeTruthy();
    expect(screen.getByText("No experiments yet.")).toBeTruthy();
  });
  it("read-only roles see no create form or buttons", async () => {
    serve([exp(), exp({ id: "e2", name: "Running", status: "running" })], { can_write: false, can_review: false });
    render(<ExperimentsView clientId="c1" />);
    await screen.findByText("Hook test");
    expect(screen.queryByLabelText("Name")).toBeNull();
    expect(screen.queryAllByRole("button")).toHaveLength(0);
  });
  it("creates a draft with the typed fields", async () => {
    serve([], { extra: (url, init) => (init?.method === "POST" ? json({ experiment: exp() }, 201) : undefined) });
    render(<ExperimentsView clientId="c1" />);
    fireEvent.change(await screen.findByLabelText("Name"), { target: { value: "Hook test" } });
    fireEvent.change(screen.getByLabelText("Ad ids"), { target: { value: "a1, a2" } });
    fireEvent.change(screen.getByLabelText("Guardrail name"), { target: { value: "Frequency" } });
    fireEvent.click(screen.getByRole("button", { name: "Save draft" }));
    await waitFor(() => expect(fetchMock.mock.calls.some((c) => c[1]?.method === "POST")).toBe(true));
    const call = fetchMock.mock.calls.find((c) => c[1]?.method === "POST")!;
    const body = JSON.parse(call[1].body);
    expect(body).toMatchObject({ name: "Hook test", scope_ids: ["a1", "a2"], primary_metric: "ctr", guardrails: [{ name: "Frequency", higher_is_better: false, max_worsen_pct: 10 }] });
  });
  it("shows the server's reason when a draft cannot start", async () => {
    serve([exp()], { extra: (url, init) => (init?.method === "POST" && url.endsWith("/start") ? json({ error: "Cannot start yet. Still missing: stopping rules." }, 422) : undefined) });
    render(<ExperimentsView clientId="c1" />);
    fireEvent.click(await screen.findByRole("button", { name: "Start" }));
    expect((await screen.findByRole("alert")).textContent).toMatch(/Still missing: stopping rules/);
  });
  it("records results and shows the server error when it is too early", async () => {
    serve([exp({ status: "running", start_date: "2026-12-10" })], { extra: (url, init) => (init?.method === "POST" && url.endsWith("/outcomes") ? json({ error: "Too early. Results can be recorded on or after 2026-12-17." }, 422) : undefined) });
    render(<ExperimentsView clientId="c1" />);
    fireEvent.click(await screen.findByRole("button", { name: "Record results" }));
    for (const [l, v] of [["Control sample", "5000"], ["Control results", "250"], ["Treatment sample", "5000"], ["Treatment results", "350"], ["Frequency control", "2"], ["Frequency treatment", "2.1"]]) fireEvent.change(screen.getByLabelText(l), { target: { value: v } });
    fireEvent.click(screen.getByRole("button", { name: "Record and conclude" }));
    expect((await screen.findAllByRole("alert"))[0].textContent).toMatch(/Too early/);
    const body = JSON.parse(fetchMock.mock.calls.find((c) => c[0].endsWith("/outcomes"))![1].body);
    expect(body).toEqual({ control: { n: 5000, conversions: 250 }, treatment: { n: 5000, conversions: 350 }, guardrails: [{ name: "Frequency", control: 2, treatment: 2.1 }] });
  });
  it("only owners and managers see Add to playbook; others just read", async () => {
    const lesson = { id: "l1", experiment_id: "e1", experiment_name: "Hook test", lesson: "Short hooks win", verdict: "positive", status: "proposed", version: null, created_at: "x", reviewed_at: null };
    serve([exp({ status: "concluded" })], { lessons: [lesson], can_write: true, can_review: false });
    const { unmount } = render(<ExperimentsView clientId="c1" />);
    await screen.findByText("Short hooks win");
    expect(screen.queryByRole("button", { name: "Add to playbook" })).toBeNull();
    unmount();
    serve([exp({ status: "concluded" })], { lessons: [lesson], can_write: true, can_review: true });
    render(<ExperimentsView clientId="c1" />);
    expect(await screen.findByRole("button", { name: "Add to playbook" })).toBeTruthy();
    expect(screen.getByText(/stay inside this client/)).toBeTruthy();
  });
});
