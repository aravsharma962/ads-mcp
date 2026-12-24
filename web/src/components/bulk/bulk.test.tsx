// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import BulkView from "./BulkView";
import RunView, { adRows } from "./RunView";
import { demoPlan } from "@/lib/bulk/demo";
import type { ItemView, JobView } from "@/lib/bulk/types";

const fetchMock = vi.fn();
const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status });
const LEADS = { noun: "lead", target: 400, objective: "OUTCOME_LEADS" as const };
const PLAN = { ...demoPlan(400), account: "act_111" };
const item = (o: Partial<ItemView>): ItemView => ({ id: `${o.kind}-${o.picture_no ?? 0}-${o.text_no ?? 0}`, kind: "ad", picture_no: null, text_no: null, name: "Dental", status: "pending", meta_id: null, error: null, reused: false, ...o });
const job = (o: Partial<JobView> = {}): JobView => ({
  id: "j1", name: "Dental", status: "running", ads_total: 2, ads_done: 0, created_at: "2026-12-24T10:00:00Z", started_at: null, has_ad_set: false, plan: PLAN, account: "act_111",
  campaign_id: null, ad_set_id: null, stop_reason: null, can_continue: false, can_reopen: false,
  items: [item({ kind: "image", picture_no: 1, name: "Picture 1", status: "done", meta_id: "h".repeat(32) }), item({ kind: "campaign" }), item({ kind: "adset" }),
    ...[1, 2].flatMap((t) => [item({ kind: "creative", picture_no: 1, text_no: t, name: `Ad ${t}` }), item({ kind: "ad", picture_no: 1, text_no: t, name: `Ad ${t}` })])], ...o,
});
const finished = (): JobView => { const j = job({ status: "done", ads_done: 2 }); return { ...j, items: j.items.map((i, n) => ({ ...i, status: "done", meta_id: i.meta_id ?? String(1_000_000 + n) })) }; };

type Reply = (url: string, init: RequestInit) => unknown;
let calls: { url: string; method: string; body: any }[];
function serve(o: { jobs?: unknown[]; set_up?: boolean; writes_enabled?: boolean; write?: Reply; get?: Reply } = {}) {
  fetchMock.mockImplementation(async (url: string, init: RequestInit = {}) => {
    if (init.method && init.method !== "GET") {
      calls.push({ url, method: init.method, body: init.body ? JSON.parse(String(init.body)) : undefined });
      const r = o.write?.(url, init); return r instanceof Response ? r : json(r ?? {});
    }
    const g = o.get?.(url, init); if (g) return json(g);
    if (url.endsWith("/bulk")) return json({ set_up: o.set_up ?? true, jobs: o.jobs ?? [], writes_enabled: o.writes_enabled ?? true });
    if (url.endsWith("/accounts")) return json({ accounts: [{ platform: "google", external_id: "act_5" }, { platform: "meta", external_id: "act_111" }], currency: "INR" });
    if (url.endsWith("/images")) return json({ set_up: true, can_link: true, generation: {}, images: [{ id: "1a000000-0000-4000-8000-000000000001", source: "uploaded", prompt: "Clinic front", created_at: "2026-12-01", file_url: "/f/1" }] });
    if (url.endsWith("/concepts")) return json({ set_up: true, concepts: [{ id: "k1", angle: "Proof", headline: "200 boards", primary_text: "Two hundred boards fitted." }] });
    if (url.endsWith("/creative")) return json({ assets: [{ id: "a1", kind: "primary_text", status: "approved", content: "Approved words" }, { id: "a2", kind: "primary_text", status: "draft", content: "Draft words" }] });
    if (url.endsWith("/today")) return json({ totals: { cost: 357 } });
    return json({ error: "no route " + url }, 500);
  });
}
const show = (o: Partial<Parameters<typeof BulkView>[0]> = {}) => render(<BulkView clientId="c1" isOwner plan={LEADS} {...o} />);
const type = (l: string | RegExp, v: string) => fireEvent.change(screen.getByLabelText(l), { target: { value: v } });
const btn = (n: string | RegExp) => screen.getByRole("button", { name: n }) as HTMLButtonElement;
const tick = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
beforeEach(() => { calls = []; fetchMock.mockReset(); vi.stubGlobal("fetch", fetchMock); serve(); });
afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); });

describe("planning", () => {
  it("from empty to 2 paused ads: fill in, pick, leave one out, create", async () => {
    serve({ write: (url) => ({ job: url.endsWith("/start") ? finished() : job({ status: "draft", items: [] }) }) });
    show();
    await screen.findByLabelText("Campaign name");
    expect(btn("Create paused ads").disabled).toBe(true);
    expect(within(screen.getByLabelText("Still to do")).getByText("Add at least one picture.")).toBeTruthy();
    for (const [l, v] of [["Campaign name", "Clinic"], ["Ad set name", "Gurugram"], ["Daily budget", "500"], ["Page ID", "1000000000001"], ["Pixel ID", "1234567890"], ["Website link", "https://example.com"]]) type(l, v);
    fireEvent.click(await screen.findByRole("button", { name: "Clinic front" }));
    type(/web address/, "http://x.com/a.jpg"); fireEvent.click(btn("Add picture"));
    expect(screen.getByText(/starting with https/)).toBeTruthy();
    type(/web address/, "https://cdn.example.com/a.jpg"); fireEvent.click(btn("Add picture"));
    type("Main text 1", "Hello"); type("Headline 1", "Hi");
    fireEvent.click(btn("Use a saved text"));
    fireEvent.click(await screen.findByRole("button", { name: /200 boards/ }));
    expect(screen.queryByText("Draft words")).toBeNull();
    expect(screen.getByText("Clinic | Picture 2 | Text 2")).toBeTruthy();
    // 500 a day at 400 per lead cannot test 4 ads
    expect(screen.getByText(/500 a day in total, shared by all 4 ads/)).toBeTruthy();
    expect(screen.getByText(/too few to tell which ad is better/)).toBeTruthy();
    fireEvent.click(screen.getByLabelText("Make the ad with picture 1 and text 2"));
    fireEvent.click(btn("Create 3 paused ads"));
    await screen.findByText("All 2 ads are made and switched off");
    expect(calls.map((c) => `${c.method} ${c.url}`)).toEqual(["POST /api/clients/c1/bulk", "POST /api/clients/c1/bulk/j1/start"]);
    expect(calls[0].body).toMatchObject({ account: "act_111", campaign_name: "Clinic", skip: ["1-2"], use_goal: true, target: "400", texts: [{ headline: "Hi" }, { message: "Two hundred boards fitted.", headline: "200 boards" }] });
    expect(calls[0].body.pictures.map((p: any) => p.source)).toEqual(["library", "url"]);
  });
  it("rows pasted from a sheet fill the empty text first and bad rows are named", async () => {
    show();
    fireEvent.click(await screen.findByRole("button", { name: "Paste from a spreadsheet" }));
    type("Rows from your spreadsheet", "text\theadline\nOne\tH1\n\tH2\nThree\tH3");
    fireEvent.click(btn("Add these rows"));
    expect((screen.getByLabelText("Main text 1") as HTMLTextAreaElement).value).toBe("One");
    expect((screen.getByLabelText("Headline 2") as HTMLInputElement).value).toBe("H3");
    expect(screen.getByText("Row 3: the main text is empty.")).toBeTruthy();
    expect(screen.getByText("2 texts added.")).toBeTruthy();
  });
  it("switched off: says why, the preview and saving a draft still work", async () => {
    serve({ writes_enabled: false, write: () => ({ job: job({ status: "draft" }) }) });
    show();
    await screen.findByLabelText("Campaign name");
    expect(screen.getByText(/switched off on this platform/)).toBeTruthy();
    fireEvent.click(btn("Save draft"));
    await screen.findByText("Draft saved.");
    fireEvent.click(btn("Save draft"));
    await waitFor(() => expect(calls.map((c) => c.method)).toEqual(["POST", "PUT"]));
  });
  it("demo: a full example with 9 ads, and it says it cannot create", async () => {
    serve({ writes_enabled: false });
    show({ demo: true });
    expect(await screen.findByText("Dental check-up | Picture 3 | Text 3")).toBeTruthy();
    expect(screen.getByText(/demo client cannot create ads/)).toBeTruthy();
    expect(btn("Create 9 paused ads").disabled).toBe(true);
  });
  it("before the database update the preview works and saving is off", async () => {
    serve({ set_up: false });
    show();
    await screen.findByLabelText("Campaign name");
    expect(screen.getByText(/018_bulk_ads\.sql/)).toBeTruthy();
    expect(btn("Save draft").disabled).toBe(true);
  });
  it("health wording has to be confirmed by a person", async () => {
    serve({ jobs: [{ id: "j1", name: "D", status: "draft", ads_total: 1, ads_done: 0, created_at: "2026-12-24", started_at: null, has_ad_set: false }], get: (u) => (u.endsWith("/bulk/j1") ? { job: job({ status: "draft", plan: { ...PLAN, texts: [{ message: "Painless surgery", headline: "Ask", description: "" }] } }) } : null) });
    show();
    fireEvent.click(await screen.findByRole("button", { name: "Open D" }));
    const b = await screen.findByRole("button", { name: "Create 3 paused ads" }) as HTMLButtonElement;
    expect(b.disabled).toBe(true);
    fireEvent.click(screen.getByLabelText(/I read the notes/));
    expect(b.disabled).toBe(false);
  });
  it("others see the earlier runs but nothing to press", async () => {
    serve({ jobs: [{ id: "j1", name: "D", status: "done", ads_total: 2, ads_done: 2, created_at: "2026-12-24", started_at: null, has_ad_set: true }] });
    show({ isOwner: false });
    await screen.findByText(/2 ads made, switched off/);
    expect(screen.queryByRole("button", { name: "New plan" })).toBeNull();
    expect(screen.queryByRole("button", { name: /Delete/ })).toBeNull();
  });
});

describe("a run", () => {
  const view = (first: JobView, o: { isOwner?: boolean; writes?: boolean } = {}) => render(<RunView clientId="c1" first={first} isOwner writes onBack={() => {}} onEdit={() => {}} onCopy={() => {}} {...o} />);
  it("opening the page goes on with an unfinished run by itself, step by step", async () => {
    let n = 0;
    serve({ jobs: [{ ...job(), plan: undefined }], get: (u) => (u.endsWith("/bulk/j1") ? { job: job() } : null), write: () => ({ job: ++n < 3 ? job({ ads_done: n - 1 }) : finished() }) });
    show();
    await screen.findByText("All 2 ads are made and switched off");
    expect(calls.map((c) => c.url)).toEqual(Array(3).fill("/api/clients/c1/bulk/j1/step"));
    expect(screen.getAllByText("Off (paused)").length).toBeGreaterThan(1);
    expect(btn("Copy names and IDs")).toBeTruthy();
    expect(screen.getByText("1000006")).toBeTruthy();
  });
  it("stops asking after three errors and offers Continue; members never step", async () => {
    vi.useFakeTimers();
    serve({ write: () => json({ error: "Not enabled" }, 409) });
    const { unmount } = view(job());
    await tick(20_000);
    expect(calls).toHaveLength(3);
    expect(screen.getByRole("alert").textContent).toBe("Not enabled");
    fireEvent.click(btn("Continue"));
    await tick(10);
    expect(calls).toHaveLength(4);
    unmount();
    await tick(20_000);
    expect(calls).toHaveLength(4);                       // closing the page stops the asking
    view(job(), { isOwner: false });
    await tick(10_000);
    expect(calls).toHaveLength(4);
    expect(screen.queryByText("Cancel the rest")).toBeNull();
  });
  it("waits, with a note, while the builder starts", async () => {
    vi.useFakeTimers();
    serve({ write: () => ({ job: job(), wait: true, note: "The campaign builder is starting. This can take a minute." }) });
    view(job());
    await tick(100);
    expect(screen.getByText(/builder is starting/)).toBeTruthy();
    expect(calls).toHaveLength(1);
    await tick(200_000);
    expect(calls).toHaveLength(12);
    expect(screen.getByRole("alert").textContent).toMatch(/does not answer/);
  });
  it("Check Meta: the owner answers with the ID, nothing is sent by itself", async () => {
    const j = job({ status: "stopped", stop_reason: "1 of 2 ads were made." });
    j.items[4] = { ...j.items[4], status: "check", error: "No clear answer came back." };
    serve({ write: () => ({ job: finished() }) });
    view(j);
    expect(screen.getByText("Check Meta")).toBeTruthy();
    expect(calls).toHaveLength(0);
    expect(btn("It is there").disabled).toBe(true);
    type(/its ID/, "9988776655");
    fireEvent.click(btn("It is there"));
    await screen.findByText(/All 2 ads are made/);
    expect(calls).toEqual([{ url: "/api/clients/c1/bulk/j1/settle", method: "POST", body: { item_id: "ad-1-1", outcome: "there", meta_id: "9988776655" } }]);
  });
  it("cancel says that nothing is deleted", async () => {
    serve({ write: () => ({ job: job({ status: "cancelled" }) }) });
    view(job({ status: "stopped" }));
    expect(screen.getByText(/deletes nothing in Meta/)).toBeTruthy();
    fireEvent.click(btn("Cancel the rest"));
    await screen.findByText(/^Cancelled\. 0 of 2/);
  });
  it("an ad whose picture failed says so", () => {
    const j = job();
    j.items[0] = { ...j.items[0], status: "failed", error: "The picture could not be opened." };
    expect(adRows(j.items)[0]).toMatchObject({ state: "Not made", why: "The picture could not be opened." });
  });
});
