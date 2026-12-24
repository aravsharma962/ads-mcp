import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CA, CB, TA, TB, UA_MEMBER, UA_OWNER, UB_OWNER, params, req, seedDb } from "@/test/harness";
import type { FakeDb } from "@/test/fakeDb";

const state = vi.hoisted(() => ({ db: null as any, user: null as string | null, missing: false }));
const gone = { data: null, error: { code: "PGRST205", message: "Could not find the table 'public.bulk_jobs' in the schema cache" } };
const chain = (r: unknown): any => new Proxy({}, { get: (_t, k) => (k === "then" ? (f: any) => Promise.resolve(r).then(f) : () => chain(r)) });
const from = (t: string) => (state.missing && t.startsWith("bulk_") ? chain(gone) : state.db.from(t));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ ...state.db.session(state.user), from }) }));
vi.mock("@/lib/supabase/service", () => ({
  createServiceClient: () => ({ from, storage: { from: () => ({ createSignedUrl: async (p: string) => ({ data: { signedUrl: `https://files.example.com/sign/${p}` }, error: null }) }) } }),
}));
const hub = vi.hoisted(() => ({ callTool: vi.fn() }));
vi.mock("@/lib/hub", () => ({ callTool: hub.callTool, HubError: class extends Error {} }));

import { GET as list, POST as create } from "./clients/[clientId]/bulk/route";
import { DELETE as remove, GET as read, PUT as save } from "./clients/[clientId]/bulk/[jobId]/route";
import { POST as action } from "./clients/[clientId]/bulk/[jobId]/[action]/route";
import { demoPlan } from "@/lib/bulk/demo";
import type { BulkPlan } from "@/lib/bulk/plan";
import type { JobView } from "@/lib/bulk/types";

let db: FakeDb;
let clock = Date.parse("2026-12-24T10:00:00Z");
const IMG = "1a000000-0000-4000-8000-000000000001";
const plan = (o: Partial<BulkPlan> = {}): BulkPlan => ({ ...demoPlan(400), account: "act_111", ...o });
const small = (o: Partial<BulkPlan> = {}) => plan({ pictures: demoPlan(1).pictures.slice(0, 1), texts: demoPlan(1).texts.slice(0, 2), ...o });
const sent = () => hub.callTool.mock.calls.map((c) => c[2]).filter((a) => a.tool !== "ads_search_interests");
const tools = () => sent().map((a) => a.tool.replace(/^ads_(create|upload)_/, ""));

/** Answers like the real builder: plain text. `fail` may throw for one call. */
let n = 0, fail: (tool: string, args: any) => string | null = () => null;
function answer(_t: string, _n: string, a: any) {
  if (a.tool === "ads_search_interests") { const m = fail(a.tool, a.arguments); if (m) throw new Error(m); return { data: "[]" }; }
  const m = fail(a.tool, a.arguments);
  if (m) throw new Error(m);
  n++;
  return { data: a.tool === "ads_upload_ad_image" ? `Image uploaded successfully!\nHash: ${String(n).padStart(32, "a")}\nURL: https://x` : `Thing created successfully!\nID: ${1_000_000 + n}\nName: ${a.arguments.name}` };
}

const act = (id: string, what: string, body: unknown = {}, c = CA) => action(req("/x", { method: "POST", body }), params({ clientId: c, jobId: id, action: what }));
async function draft(p: BulkPlan = plan()): Promise<string> { const r = await create(req("/x", { method: "POST", body: p }), params({ clientId: CA })); expect(r.status).toBe(201); return (await r.json()).job.id; }
async function start(p?: BulkPlan): Promise<string> { const id = await draft(p); const r = await act(id, "start"); expect(r.status, JSON.stringify(await r.clone().json())).toBe(200); return id; }
async function step(id: string): Promise<{ job: JobView; wait?: boolean; note?: string }> { const r = await act(id, "step"); expect(r.status).toBe(200); return r.json(); }
async function runAll(id: string, max = 80): Promise<JobView> { let j: JobView; let i = 0; do { j = (await step(id)).job; } while (j.status === "running" && ++i < max); return j; }
const row = (id: string) => db.rows("bulk_jobs").find((j) => j.id === id)!;
const items = (id: string, kind?: string) => db.rows("bulk_items").filter((i) => i.job_id === id && (!kind || i.kind === kind)).sort((a, b) => a.position - b.position);

beforeEach(() => {
  db = seedDb(); Object.assign(state, { db, user: UA_OWNER, missing: false }); n = 0; fail = () => null;
  // What the real indexes do.
  db.hooks.bulk_items = (r, rows) => (rows.some((x) => x.job_id === r.job_id && x.position === r.position) ? { message: "duplicate key", code: "23505" } : null);
  hub.callTool.mockReset().mockImplementation(async (...a: [string, string, any]) => answer(...a));
  process.env.META_WRITES_ENABLED = "1";
  vi.useFakeTimers({ toFake: ["Date"] }); clock += 3_600_000; vi.setSystemTime(clock);
});
afterEach(() => { vi.useRealTimers(); delete process.env.META_WRITES_ENABLED; });

describe("a whole run", () => {
  it("3 pictures x 3 texts: each picture sent once, 9 ads, everything paused, one write per step", async () => {
    const id = await start();
    expect(sent()).toEqual([]);                          // starting sends nothing
    let j = (await step(id)).job, steps = 1;
    expect(sent()).toHaveLength(1);
    while (j.status === "running") { j = (await step(id)).job; steps++; expect(sent()).toHaveLength(steps); }
    expect(j).toMatchObject({ status: "done", ads_done: 9, ads_total: 9, can_continue: false, can_reopen: false });
    expect(tools().slice(0, 7)).toEqual(["ad_image", "ad_image", "ad_image", "campaign", "ad_set", "ad_creative", "ad"]);
    expect(tools().filter((t) => t === "ad")).toHaveLength(9);
    const campaign = items(id, "campaign")[0].meta_id, adset = items(id, "adset")[0].meta_id;
    expect(j).toMatchObject({ campaign_id: campaign, ad_set_id: adset });
    for (const a of sent()) {
      expect(a.external_id).toBe("act_111");
      if (["ads_create_campaign", "ads_create_ad_set", "ads_create_ad"].includes(a.tool)) expect(a.arguments.status).toBe("PAUSED");
      if (a.tool === "ads_create_ad") expect(a.arguments.ad_set_id).toBe(adset);
    }
    expect(JSON.stringify(sent())).not.toMatch(/ACTIVE/);
    // Every creative uses the hash of its own picture and every ad its own creative.
    for (const c of items(id, "creative")) {
      const call = sent().find((a) => a.tool === "ads_create_ad_creative" && a.arguments.name === c.name)!;
      expect(call.arguments.image_hash).toBe(items(id, "image")[c.picture_no - 1].meta_id);
      expect(sent().find((a) => a.tool === "ads_create_ad" && a.arguments.name === c.name)!.arguments.creative_id).toBe(c.meta_id);
    }
    const before = hub.callTool.mock.calls.length;
    await step(id);
    expect(hub.callTool.mock.calls.length).toBe(before);   // finished means finished
  });
  it("left out ads are not made, and a picture nobody uses is not sent", async () => {
    const j = await runAll(await start(plan({ skip: ["1-1", "2-1", "2-2", "2-3"] })));
    expect(j.ads_total).toBe(5);
    expect(tools().filter((t) => t === "ad_image")).toHaveLength(2);
  });
  it("library pictures go out as a fresh link; another agency's picture is refused", async () => {
    const image = { id: IMG, tenant_id: TA, client_id: CA, storage_path: "p/1", mime: "image/png", created_at: "x", deleted_at: null };
    const p = small({ pictures: [{ media_kind: "image", source: "library", image_id: IMG, label: "" }] });
    db.rows("creative_images").push({ ...image, tenant_id: TB, client_id: CB });
    const id = await draft(p), r = await act(id, "start");
    expect(r.status).toBe(409);
    expect((await r.json()).error).toMatch(/no longer in the library/);
    db.tables.creative_images = [image];
    expect((await act(id, "start")).status).toBe(200);
    await step(id);
    expect(sent()[0].arguments).toEqual({ image_url: "https://files.example.com/sign/p/1", name: "Picture 1" });
  });
});

describe("a step is never sent twice", () => {
  it("two tabs at once: one works, the other waits", async () => {
    const id = await start(small());
    let release = () => {};
    hub.callTool.mockImplementation(async (...a: [string, string, any]) => { if (a[2].tool === "ads_upload_ad_image") await new Promise<void>((r) => { release = r; }); return answer(...a); });
    const one = step(id);
    await vi.waitFor(() => expect(sent()).toHaveLength(1));
    expect(await step(id)).toMatchObject({ wait: true });
    release();
    expect((await one).job.items[0].status).toBe("done");
    expect(sent()).toHaveLength(1);
  });
  it("many calls at the same moment still send one write", async () => {
    const id = await start(small());
    await step(id);
    const before = sent().length;
    await Promise.all([1, 2, 3, 4].map(() => step(id)));
    const now = sent().slice(before);
    expect(new Set(now.map((x) => x.tool)).size).toBe(now.length);
  });
  it("no clear answer: Check Meta, and it stays that way whatever is pressed", async () => {
    const id = await start(small());
    fail = (t, a) => (t === "ads_create_ad" && /Text 1/.test(a.name) ? "The data service is unavailable. Try again later." : null);
    const j = await runAll(id);
    expect(j).toMatchObject({ status: "stopped", ads_done: 1, can_continue: false, can_reopen: false });
    const bad = j.items.find((i) => i.status === "check")!;
    expect(bad.error).toMatch(/may or may not/);
    fail = () => null;
    const before = sent().length;
    expect((await act(id, "continue")).status).toBe(409);
    await step(id);
    expect(sent()).toHaveLength(before);
    // The owner looked: it is there.
    expect((await act(id, "settle", { item_id: bad.id, outcome: "there" })).status).toBe(400);
    expect((await act(id, "settle", { item_id: bad.id, outcome: "there", meta_id: row(id).campaign_id })).status).toBe(400);
    const s = await (await act(id, "settle", { item_id: bad.id, outcome: "there", meta_id: "9988776655" })).json();
    expect(s.job).toMatchObject({ status: "done", ads_done: 2 });
    expect(sent()).toHaveLength(before);
    expect((await act(id, "settle", { item_id: bad.id, outcome: "not_there" })).status).toBe(409);
  });
  it("the owner says it is not there: only then, and only after Continue, is it sent again with the same content", async () => {
    const id = await start(small());
    fail = (t, a) => (t === "ads_create_ad" && /Text 2/.test(a.name) ? "Request timeout after 30000ms" : null);
    const bad = (await runAll(id)).items.find((i) => i.status === "check")!;
    fail = () => null;
    const s = await (await act(id, "settle", { item_id: bad.id, outcome: "not_there" })).json();
    expect(s.job).toMatchObject({ status: "stopped", can_continue: true });
    const before = sent().length;
    expect((await act(id, "continue")).status).toBe(200);
    expect(await runAll(id)).toMatchObject({ status: "done", ads_done: 2 });
    expect(tools().slice(before)).toEqual(["ad"]);
  });
  it("a crashed step becomes Check Meta after five minutes, not before", async () => {
    const id = await start(small());
    await step(id); await step(id);                         // picture, campaign
    Object.assign(items(id, "adset")[0], { status: "working", claim_id: "dead", claimed_at: new Date().toISOString() });
    const before = sent().length;
    expect(await step(id)).toMatchObject({ wait: true });
    vi.setSystemTime(clock + 6 * 60_000);
    const r = await step(id);
    expect(r.job).toMatchObject({ status: "stopped" });
    expect(r.job.stop_reason).toMatch(/not clear if the ad set was made/);
    expect(items(id, "adset")[0].status).toBe("check");
    expect(sent()).toHaveLength(before);
  });
  it("an answer without an id is not success", async () => {
    const id = await start(small());
    await step(id);
    hub.callTool.mockResolvedValue({ data: "done" });
    const r = await step(id);
    expect(r.job.status).toBe("stopped");
    expect(items(id, "campaign")[0]).toMatchObject({ status: "check", meta_id: null });
  });
});

describe("failures", () => {
  it("three in a row stop the run; continuing tries only what failed or is left", async () => {
    const id = await start();
    fail = (t) => (t === "ads_create_ad_creative" ? "MCP error -32602: Invalid parameter: secret detail" : null);
    const j = await runAll(id);
    expect(j.status).toBe("stopped");
    expect(j.stop_reason).toMatch(/Three steps in a row/);
    expect(tools().filter((t) => t === "ad_creative")).toHaveLength(3);
    expect(tools()).not.toContain("ad");
    expect(JSON.stringify(j)).not.toContain("secret detail");
    fail = () => null;
    await act(id, "continue");
    expect(await runAll(id)).toMatchObject({ status: "done", ads_done: 9 });
    expect(tools().filter((t) => t === "campaign")).toHaveLength(1);
    expect(tools().filter((t) => t === "ad_image")).toHaveLength(3);
  });
  it("one refused ad does not stop the others, and its reason is kept", async () => {
    const id = await start();
    fail = (t, a) => (t === "ads_create_ad_creative" && a.name.endsWith("Picture 2 | Text 2") ? "MCP error -32602: Invalid parameter: no" : null);
    const j = await runAll(id);
    expect(j).toMatchObject({ status: "stopped", ads_done: 8, can_continue: true, can_reopen: false });
    expect(j.items.filter((i) => i.status === "failed")).toHaveLength(1);
  });
  it("campaign refused: nothing else is tried, and the plan may be edited again", async () => {
    const id = await start(small());
    fail = (t) => (t === "ads_create_campaign" ? "forbidden: daily_budget must be between 1 and 100 (minor units)" : null);
    const j = await runAll(id);
    expect(j).toMatchObject({ status: "stopped", can_reopen: true });
    expect(items(id, "campaign")[0].error).toMatch(/safety limit/);
    const r = await (await act(id, "reopen")).json();
    expect(r.job).toMatchObject({ status: "draft", items: [] });
    expect((await save(req("/x", { method: "PUT", body: small({ daily_budget: "500" }) }), params({ clientId: CA, jobId: id }))).status).toBe(200);
    fail = () => null;
    expect((await act(id, "start")).status).toBe(200);
    expect(await runAll(id)).toMatchObject({ status: "done", ads_done: 2 });
  });
  it("all pictures refused: no campaign is made", async () => {
    const id = await start();
    fail = (t) => (t === "ads_upload_ad_image" ? "Refusing to download image_url: HTTP 404" : null);
    expect(await runAll(id)).toMatchObject({ status: "stopped", campaign_id: null });
    expect(tools()).not.toContain("campaign");
  });
  it("a slow-down from Meta or a switch that is off in the hub stops at once", async () => {
    for (const [m, re] of [["MCP error -32600: Platform rate limit exceeded (Meta code 17)", /slow down/], ["Changes in Meta are not enabled on this platform.", /not enabled/]] as const) {
      const id = await start(small());
      fail = (t) => (t === "ads_upload_ad_image" ? m : null);
      const j = (await step(id)).job;
      expect(j.status).toBe("stopped"); expect(j.stop_reason).toMatch(re); expect(j.can_continue).toBe(true);
    }
  });
  it("a sleeping builder is woken with a search first; until it answers nothing is claimed", async () => {
    const id = await start(small());
    fail = (t) => (t === "ads_search_interests" ? "Builder is unreachable. It may be waking up; try again in a minute." : null);
    const r = await step(id);
    expect(r).toMatchObject({ wait: true, note: expect.stringMatching(/starting/) });
    expect(sent()).toEqual([]);
    expect(items(id).every((i) => i.status === "pending")).toBe(true);
    fail = () => null;
    await step(id); await step(id);
    expect(hub.callTool.mock.calls.filter((c) => c[2].tool === "ads_search_interests")).toHaveLength(2);
  });
  it("an ad account that was disconnected stops the run", async () => {
    const id = await start(small());
    db.tables.client_accounts = [{ client_id: CA, platform: "google", external_id: "act_111" }];
    expect((await step(id)).job.stop_reason).toMatch(/no longer connected/);
    expect(hub.callTool).not.toHaveBeenCalled();
  });
});

describe("cancel", () => {
  it("stops the rest and deletes nothing; a step that was under way is still recorded", async () => {
    const id = await start(small());
    await step(id);
    let release = () => {};
    hub.callTool.mockImplementation(async (...a: [string, string, any]) => { await new Promise<void>((r) => { release = r; }); return answer(...a); });
    const one = step(id);
    await vi.waitFor(() => expect(sent()).toHaveLength(2));
    expect((await (await act(id, "cancel")).json()).job.status).toBe("cancelled");
    release();
    const j = (await one).job;
    expect(j.status).toBe("cancelled");
    expect(items(id, "campaign")[0].status).toBe("done");
    expect(items(id, "ad").every((i) => i.status === "cancelled")).toBe(true);
    const before = hub.callTool.mock.calls.length;
    await step(id);
    expect((await act(id, "continue")).status).toBe(409);
    expect((await act(id, "reopen")).status).toBe(409);
    expect(hub.callTool.mock.calls.length).toBe(before);
    expect((await act(id, "cancel")).status).toBe(409);
  });
});

describe("starting", () => {
  it("is off without the switch; the draft stays and can be changed or deleted", async () => {
    delete process.env.META_WRITES_ENABLED;
    const id = await draft(plan({ campaign_name: "" }));
    expect((await (await list(req("/x"), params({ clientId: CA }))).json())).toMatchObject({ set_up: true, writes_enabled: false, jobs: [{ id, status: "draft", ads_total: 9 }] });
    for (const a of ["start", "step", "continue"]) { const r = await act(id, a); expect(r.status).toBe(409); expect((await r.json()).error).toMatch(/not enabled/); }
    expect((await save(req("/x", { method: "PUT", body: plan() }), params({ clientId: CA, jobId: id }))).status).toBe(200);
    expect((await remove(req("/x", { method: "DELETE" }), params({ clientId: CA, jobId: id }))).status).toBe(200);
    expect(db.rows("bulk_jobs")).toHaveLength(0);
    expect(hub.callTool).not.toHaveBeenCalled();
  });
  it("checks the whole plan again on the server", async () => {
    for (const [o, status, re] of [
      [{ texts: [] }, 400, /at least one text/], [{ account: "act_999777" }, 409, /not connected/], [{ link_url: "https://10.0.0.5/x" }, 400, /public https/],
      [{ campaign_name: "2 BHK flats", audience: { ...plan().audience, countries: "GB" } }, 409, /Housing/],
      [{ texts: [{ message: "Two villas left", headline: "See them", description: "" }], audience: { ...plan().audience, countries: "US" } }, 409, /Housing/],
      [{ texts: [{ message: "Painless surgery", headline: "Ask", description: "" }] }, 409, /review/],
    ] as [Partial<BulkPlan>, number, RegExp][]) {
      const r = await act(await draft(plan(o)), "start");
      expect(r.status, String(re)).toBe(status); expect((await r.json()).error).toMatch(re);
    }
    const id = await draft(plan({ texts: [{ message: "Painless surgery", headline: "Ask", description: "" }] }));
    expect((await act(id, "start", { reviewed: true })).status).toBe(200);
    db.rows("clients").find((c) => c.id === CA)!.currency = "JPY";
    expect((await act(await draft(), "start")).status).toBe(409);
    expect(hub.callTool).not.toHaveBeenCalled();
  });
  it("twice at once starts once, and a started plan cannot be saved over or deleted", async () => {
    const id = await draft(small());
    const r = await Promise.all([act(id, "start"), act(id, "start")]);
    expect(r.map((x) => x.status).sort()).toEqual([200, 409]);
    expect(items(id)).toHaveLength(7);
    expect((await save(req("/x", { method: "PUT", body: plan() }), params({ clientId: CA, jobId: id }))).status).toBe(409);
    expect((await remove(req("/x", { method: "DELETE" }), params({ clientId: CA, jobId: id }))).status).toBe(409);
    expect(row(id).plan.pictures).toHaveLength(1);
  });
  it("steps that could not be saved at the start are added by the first step", async () => {
    const id = await start(small());
    db.tables.bulk_items = [];
    expect((await runAll(id)).ads_done).toBe(2);
  });
});

describe("adding to an earlier ad set", () => {
  it("keeps that campaign's setup, whatever the browser sent, and makes only the ads", async () => {
    const one = await start(small());
    await runAll(one);
    hub.callTool.mockClear();
    const two = await start(small({ add_to: one, daily_budget: "999999", page_id: "555555555555", campaign_name: "Other", account: "act_999777" }));
    expect(row(two).plan).toMatchObject({ daily_budget: "3000", page_id: "100000000000001", account: "act_111", campaign_name: "Dental check-up" });
    const j = await runAll(two);
    expect(j).toMatchObject({ status: "done", ads_done: 2, ad_set_id: row(one).ad_set_id });
    expect(tools()).toEqual(["ad_image", "ad_creative", "ad", "ad_creative", "ad"]);
    expect(sent().filter((a) => a.tool === "ads_create_ad").every((a) => a.arguments.ad_set_id === row(one).ad_set_id)).toBe(true);
  });
  it("refuses an unfinished run, another agency's run and more than 50 ads in one ad set", async () => {
    const one = await start(small());
    expect((await act(await draft(small({ add_to: one })), "start")).status).toBe(409);
    await runAll(one);
    row(one).ads_done = 49;
    const r = await act(await draft(small({ add_to: one })), "start");
    expect(r.status).toBe(409); expect((await r.json()).error).toMatch(/50 ads/);
    row(one).ads_done = 2; Object.assign(row(one), { tenant_id: TB, client_id: CB });
    expect((await act(await draft(small({ add_to: one })), "start")).status).toBe(409);
  });
});

describe("who may do what", () => {
  it("other agencies see nothing, members only look, cross-site and signed-out requests are refused", async () => {
    const id = await start(small()), at = params({ clientId: CA, jobId: id });
    state.user = UB_OWNER;
    expect((await list(req("/x"), params({ clientId: CA }))).status).toBe(404);
    expect((await read(req("/x"), at)).status).toBe(404);
    expect((await read(req("/x"), params({ clientId: CB, jobId: id }))).status).toBe(404);
    for (const a of ["start", "step", "cancel", "continue", "settle", "reopen"]) for (const c of [CA, CB]) {
      const body = a === "settle" ? { item_id: items(id)[0].id, outcome: "not_there" } : {};
      expect((await act(id, a, body, c)).status, `${a} ${c}`).toBe(404);
    }
    state.user = UA_MEMBER;
    for (const role of ["member", "analyst", "creative_editor", "manager"]) {
      db.rows("memberships").find((m) => m.user_id === UA_MEMBER)!.role = role;
      expect((await read(req("/x"), at)).status).toBe(200);
      expect((await act(id, "step")).status).toBe(403);
      expect((await create(req("/x", { method: "POST", body: plan() }), params({ clientId: CA }))).status).toBe(403);
      expect((await remove(req("/x", { method: "DELETE" }), at)).status).toBe(403);
    }
    state.user = null;
    expect((await act(id, "step")).status).toBe(401);
    state.user = UA_OWNER;
    const evil = new Request("http://localhost/x", { method: "POST", headers: { origin: "https://evil.example" }, body: "{}" });
    expect((await action(evil, params({ clientId: CA, jobId: id, action: "step" }))).status).toBe(403);
    expect((await act(id, "activate")).status).toBe(404);
    expect((await act("nope", "step")).status).toBe(404);
    expect(hub.callTool).not.toHaveBeenCalled();
    expect(row(id).status).toBe("running");
  });
  it("the demo client can plan and save but never starts", async () => {
    db.rows("clients").find((c) => c.id === CA)!.is_demo = true;
    const id = await draft(plan({ account: "act_0" }));
    expect(await (await list(req("/x"), params({ clientId: CA }))).json()).toMatchObject({ writes_enabled: false });
    for (const a of ["start", "step", "continue"]) { const r = await act(id, a); expect(r.status).toBe(409); expect((await r.json()).error).toMatch(/Demo/); }
    expect(hub.callTool).not.toHaveBeenCalled();
  });
  it("bad bodies are a plain 400", async () => {
    for (const body of [null, {}, { ...plan(), pictures: "x" }, { ...plan(), extra: 1 }, { ...plan(), texts: [{ message: "x".repeat(2001) }] }]) {
      expect((await create(req("/x", { method: "POST", body }), params({ clientId: CA }))).status).toBe(400);
    }
  });
});

describe("before migration 018", () => {
  it("the list says not set up; saving and starting give a plain message", async () => {
    state.missing = true;
    expect(await (await list(req("/x"), params({ clientId: CA }))).json()).toEqual({ set_up: false, jobs: [], writes_enabled: true });
    const r = await create(req("/x", { method: "POST", body: plan() }), params({ clientId: CA }));
    expect(r.status).toBe(409); expect((await r.json()).error).toMatch(/018_bulk_ads/);
    expect((await act(IMG, "step")).status).toBe(409);
    expect((await read(req("/x"), params({ clientId: CA, jobId: IMG }))).status).toBe(409);
  });
});
