import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { seedDb, req, params, TA, UA_OWNER, UA_MEMBER, UB_OWNER, CA, CB } from "@/test/harness";
import type { FakeDb } from "@/test/fakeDb";

// The real hub client is used on purpose: these tests prove that not one request leaves the app for a demo client.
const state = vi.hoisted(() => ({ db: null as any, user: null as string | null }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => state.db.session(state.user) }));
vi.mock("@/lib/supabase/service", () => ({ createServiceClient: () => state.db }));

import { DELETE as demoDelete, POST as demoPost } from "./demo/route";
import { GET as performance } from "./clients/[clientId]/performance/route";
import { GET as actions } from "./clients/[clientId]/actions/route";
import { GET as today } from "./clients/[clientId]/today/route";
import { GET as report } from "./clients/[clientId]/report/route";
import { GET as revenue } from "./clients/[clientId]/revenue/route";
import { GET as recommendations } from "./clients/[clientId]/recommendations/route";
import { GET as fatigue } from "./clients/[clientId]/creative/fatigue/route";
import { GET as forecast } from "./clients/[clientId]/growth/forecast/route";
import { POST as propose } from "./clients/[clientId]/recommendations/propose/route";
import { GET as decisions } from "./clients/[clientId]/decisions/route";
import { POST as approve } from "./clients/[clientId]/decisions/[id]/approve/route";
import { POST as execute } from "./clients/[clientId]/decisions/[id]/execute/route";
import { POST as apply } from "./clients/[clientId]/apply/route";
import { POST as launchPost } from "./clients/[clientId]/launch/route";
import { POST as audiencesPost } from "./clients/[clientId]/audiences/route";
import { DELETE as accountsDelete, GET as accountsGet, POST as accountsPost } from "./clients/[clientId]/accounts/route";
import { PUT as autopilotPut } from "./clients/[clientId]/autopilot/route";
import { PATCH as clientPatch } from "./clients/[clientId]/route";
import { runAutopilot } from "@/lib/autopilot/autopilot";
import { runChat } from "@/lib/ai/chat";
import { countDistinctAccounts } from "@/lib/plans/usage";
import { callTool, removeAccount } from "@/lib/hub";
import { DEMO_BLOCKED, assertNotDemo, namesDemo } from "@/lib/demo/guard";

let db: FakeDb & { rpc?: any };
const fetchMock = vi.fn();
const DAY = 86_400_000;
const NOW = new Date("2026-12-24T09:00:00Z");
const ENV = { HUB_URL: "https://hub.example", HUB_SERVICE_SECRET: "s".repeat(32) };

beforeEach(() => {
  vi.useFakeTimers({ now: NOW, toFake: ["Date"] });
  db = seedDb();
  db.rpc = vi.fn(async (_f: string, a: { p_tenant: string; p_client: string }) => {
    const rows = db.rows("clients"), i = rows.findIndex((c) => c.id === a.p_client && c.tenant_id === a.p_tenant && c.is_demo);
    if (i >= 0) rows.splice(i, 1);
    return { data: i >= 0 ? 1 : 0, error: null };
  });
  db.hooks.clients = (row, rows) => (row.is_demo && rows.some((r) => r.is_demo && r.tenant_id === row.tenant_id) ? { message: "duplicate key", code: "23505" } : null);
  db.hooks.action_log = (row) => { row.created_at ??= new Date().toISOString(); return null; };
  state.db = db;
  state.user = UA_OWNER;
  Object.assign(process.env, ENV);
  delete process.env.META_WRITES_ENABLED;
  fetchMock.mockReset().mockRejectedValue(new Error("a request left the app"));
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  for (const k of [...Object.keys(ENV), "META_WRITES_ENABLED", "AUTOPILOT_ENABLED"]) delete process.env[k];
});

const add = () => demoPost(req("/api/demo", { method: "POST" }));
async function makeDemo(): Promise<string> { const r = await add(); expect(r.status).toBe(201); return (await r.json()).id; }
const get = (h: any, id: string, qs = "") => h(req(`/api/clients/${id}/x${qs}`), params({ clientId: id }));
const send = (h: any, id: string, body: unknown, method = "POST", extra: Record<string, string> = {}) => h(req(`/api/clients/${id}/x`, { method, body }), params({ clientId: id, ...extra }));
async function runDecision(id: string, ad_id: string, action: string) {
  const p = await send(propose, id, { ad_id, action });
  expect(p.status, JSON.stringify(await p.clone().json())).toBe(201);
  const d = (await p.json()).decision;
  expect((await send(approve, id, { payload_hash: d.payload_hash }, "POST", { id: d.id })).status).toBe(200);
  const x = await send(execute, id, undefined, "POST", { id: d.id });
  return { status: x.status, body: await x.json(), decision: d };
}

it("removing the demo client also deletes its own pictures and videos from the file storage, and nobody else's", async () => {
  const id = await makeDemo(), files: [string, string[]][] = [];
  (db as any).storage = { from: (bucket: string) => ({ remove: async (paths: string[]) => { files.push([bucket, paths]); return { data: [], error: null }; } }) };
  db.tables.creative_videos = [{ client_id: id, storage_path: "a/demo/v1" }, { client_id: CA, storage_path: "a/real/v2" }];
  db.tables.creative_images = [{ client_id: id, storage_path: "a/demo/i1" }];
  expect((await demoDelete(req("/api/demo", { method: "DELETE" }))).status).toBe(200);
  expect(files.sort()).toEqual([["creative-images", ["a/demo/i1"]], ["creative-videos", ["a/demo/v1"]]]);
});

describe("add and remove the demo client", () => {
  it("owner only, same origin only, one per agency, clearly marked", async () => {
    state.user = null;
    expect((await add()).status).toBe(401);
    state.user = UA_MEMBER;
    expect((await add()).status).toBe(403);
    expect((await demoDelete(req("/api/demo", { method: "DELETE" }))).status).toBe(403);
    state.user = UA_OWNER;
    expect((await demoPost(new Request("http://localhost/api/demo", { method: "POST", headers: { origin: "https://evil.example" } }))).status).toBe(403);
    const id = await makeDemo();
    const again = await add();
    expect(again.status).toBe(200);
    expect((await again.json()).id).toBe(id);
    expect(db.rows("clients").filter((c) => c.is_demo)).toHaveLength(1);
    expect(db.rows("clients").find((c) => c.id === id)).toMatchObject({ tenant_id: TA, is_demo: true, business_type: "lead_gen", currency: "INR" });
    expect(db.rows("targets").find((t) => t.client_id === id && t.metric === "cpl")).toMatchObject({ max_value: 400 });
    expect(db.rows("client_accounts").some((a) => a.client_id === id)).toBe(false);
  });
  it("another agency gets its own and cannot see this one", async () => {
    const id = await makeDemo();
    state.user = UB_OWNER;
    expect((await get(today, id)).status).toBe(404);
    expect(await makeDemo()).not.toBe(id);
    expect((await demoDelete(req("/api/demo", { method: "DELETE" }))).status).toBe(200);
    expect(db.rows("clients").some((c) => c.id === id)).toBe(true);
  });
  it("remove goes through the database function that refuses real clients", async () => {
    const del = () => demoDelete(req("/api/demo", { method: "DELETE" }));
    expect((await del()).status).toBe(404);
    const id = await makeDemo();
    expect((await del()).status).toBe(200);
    expect(db.rpc).toHaveBeenCalledWith("remove_demo_client", { p_tenant: TA, p_client: id });
    expect(db.rows("clients").map((c) => c.id)).toEqual([CA, CB]);
  });
  it("without migration 017 it says what to do and creates nothing", async () => {
    const real = db.from.bind(db);
    (db as any).from = (t: string) => {
      const q: any = real(t), eq = q.eq.bind(q);
      q.eq = (c: string, v: unknown) => (c === "is_demo" ? { maybeSingle: async () => ({ data: null, error: { code: "42703", message: "column clients.is_demo does not exist" } }) } : eq(c, v));
      return q;
    };
    for (const r of [await add(), await demoDelete(req("/api/demo", { method: "DELETE" }))]) {
      expect(r.status).toBe(409);
      expect((await r.json()).error).toContain("017_demo_reduce.sql");
    }
    expect(db.rows("clients")).toHaveLength(2);
  });
});

describe("a demo client shows the product without the hub", () => {
  it("every reader works and no request leaves the app", async () => {
    const id = await makeDemo();
    const range = "?from=2026-12-01&to=2026-12-23";
    const levels = await Promise.all(["campaign", "adset", "ad"].map(async (l) => (await get(performance, id, `${range}&level=${l}`)).json()));
    expect(levels.map((l) => l.rows.length)).toEqual([2, 4, 7]);
    expect(new Set(levels.map((l) => l.totals.spend)).size).toBe(1);
    expect(new Set(levels.map((l) => l.totals.leads)).size).toBe(1);
    const t = await (await get(today, id)).json();
    expect(t).toMatchObject({ ad_account: true, demo: true, writes_enabled: true, limit: 400, currency: "INR" });
    expect(new Set(t.ads.map((a: any) => a.action))).toEqual(new Set(["pause", "scale", "reduce", "hold"]));
    for (const h of [actions, report, recommendations, fatigue]) {
      const r = await get(h, id);
      expect(r.status).toBe(200);
      expect((await r.json()).ad_account).not.toBe(false);
    }
    expect((await get(forecast, id)).status).toBeLessThan(500);
    const rev = await (await get(revenue, id, range)).json();
    expect(rev.basis).toBe("cost_per_sale");
    expect(rev.totals.sales).toBeGreaterThan(4);
    expect(fetchMock).not.toHaveBeenCalled();
  });
  it("adding a website tracker does not turn the numbers to zero", async () => {
    const id = await makeDemo();
    db.rows("sites").push({ id: "s1", client_id: id });
    const p = await (await get(performance, id, "?from=2026-12-01&to=2026-12-23&level=ad")).json();
    expect(p.totals.leads).toBeGreaterThan(50);
    expect(fetchMock).not.toHaveBeenCalled();
  });
  it("the assistant reads the demo numbers and is told they are made up", async () => {
    const id = await makeDemo();
    db.rows("conversations").push({ id: "conv1", tenant_id: TA, client_id: id, user_id: UA_OWNER });
    const seen: any[] = [];
    const provider: any = { name: "fake", complete: async (i: any) => { seen.push(structuredClone(i)); return seen.length === 1
      ? { text: "", toolCalls: ["ads_performance", "meta_ads_insights"].map((name) => ({ id: name, name, arguments: { date_from: "2026-12-17", date_to: "2026-12-23" } })), tokensIn: 1, tokensOut: 1 }
      : { text: "ok", toolCalls: [], tokensIn: 1, tokensOut: 1 }; } };
    for await (const _ of runChat({ tenantId: TA, clientId: id, userId: UA_OWNER, conversationId: "conv1", userMessage: "hi", provider, db: db as any })) { /* drain */ }
    expect(seen[0].system).toMatch(/demo client: all its numbers are made up/);
    const tools = seen[1].messages.filter((m: any) => m.role === "tool");
    expect(tools).toHaveLength(2);
    for (const m of tools) expect(m.content).toContain("demo-");
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("approve and execute on a demo client", () => {
  it("works with writes off, says nothing was sent, and changes the numbers from the next day", async () => {
    const id = await makeDemo();
    const paused = await runDecision(id, "demo-ad-3", "pause");
    expect(paused.body.decision).toMatchObject({ status: "executed" });
    expect(paused.body.decision.result.note).toMatch(/^Demo: nothing was sent to Meta\. /);
    const cut = await runDecision(id, "demo-ad-4", "reduce");
    expect(cut.body.decision.result).toMatchObject({ action: "reduce", level: "adset", object_id: "demo-adset-3", before: { daily_budget: 70_000 }, after: { daily_budget: 56_000 } });
    expect(cut.body.decision.result.note).toContain("lowered from INR 700 to INR 560 (-20%)");
    const up = await runDecision(id, "demo-ad-1", "scale");
    expect(up.body.decision.result.after).toEqual({ daily_budget: 108_000 });
    expect(db.rows("action_log").map((r) => [r.action, r.status])).toEqual([["pause", "ok"], ["reduce", "ok"], ["scale", "ok"]]);
    expect((await (await get(decisions, id)).json())).toMatchObject({ demo: true, writes_enabled: true });

    vi.setSystemTime(new Date(NOW.getTime() + 10 * DAY));
    const p = await (await get(performance, id, "?from=2026-12-25&to=2027-01-02&level=ad")).json();
    const by = (a: string) => p.rows.find((r: any) => r.ad_id === a);
    expect(by("demo-ad-3")).toBeUndefined();
    expect(by("demo-ad-4").spend / 9).toBeLessThan(630);
    expect(by("demo-ad-1").spend / 9).toBeGreaterThan(990);
    expect(fetchMock).not.toHaveBeenCalled();
  });
  it("keeps the same rules as a real client: verdict, 3-day wait, resume only after a pause", async () => {
    const id = await makeDemo();
    expect((await send(apply, id, { ad_id: "demo-ad-1", action: "pause" })).status).toBe(409);
    expect((await send(apply, id, { ad_id: "demo-ad-3", action: "resume" })).status).toBe(409);
    expect((await send(apply, id, { ad_id: "demo-ad-1", action: "scale" })).status).toBe(200);
    const again = await send(apply, id, { ad_id: "demo-ad-1", action: "scale" });
    expect(again.status).toBe(409);
    expect((await again.json()).error).toMatch(/already raised in the last 3 days/);
    expect((await send(apply, id, { ad_id: "demo-ad-3", action: "pause" })).status).toBe(200);
    expect((await send(apply, id, { ad_id: "demo-ad-3", action: "resume" })).status).toBe(200);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("a demo client can never reach the hub or Meta", () => {
  it("launch, audiences and accounts are refused, even with every switch on", async () => {
    const id = await makeDemo();
    process.env.META_WRITES_ENABLED = "1";
    const shown = (await (await get(accountsGet, id)).json()).accounts;
    expect(shown).toEqual([{ platform: "meta", external_id: "act_0" }]);
    const tries = [
      await send(launchPost, id, { step: "campaign", account: "act_0", name: "x", daily_budget: 500, objective: "OUTCOME_TRAFFIC" }),
      await send(audiencesPost, id, { type: "website", account: "act_0", name: "Visitors", pixel_id: "123456", days: 30 }),
      await send(accountsPost, id, { account: "act_123", token: "t" }),
      await accountsDelete(req(`/api/clients/${id}/accounts?external_id=act_0`, { method: "DELETE" }), params({ clientId: id })),
    ];
    for (const r of [tries[0], tries[2], tries[3]]) {
      expect(r.status).toBe(409);
      expect((await r.json()).error).toBe(DEMO_BLOCKED);
    }
    expect([400, 409]).toContain(tries[1].status);
    expect(fetchMock).not.toHaveBeenCalled();
  });
  it("stays blocked even if an account row were there", async () => {
    const id = await makeDemo();
    process.env.META_WRITES_ENABLED = "1";
    db.rows("client_accounts").push({ client_id: id, platform: "meta", external_id: "act_111" });
    expect((await send(launchPost, id, { step: "campaign", account: "act_111", name: "x", daily_budget: 500, objective: "OUTCOME_TRAFFIC" })).status).toBe(409);
    expect((await send(apply, id, { ad_id: "demo-ad-3", action: "pause" })).status).toBe(200);
    await get(performance, id, "?from=2026-12-01&to=2026-12-23&level=ad");
    expect(fetchMock).not.toHaveBeenCalled();
  });
  it("the hub client itself refuses anything that names a demo client, account or ad", async () => {
    const id = await makeDemo();
    await get(accountsGet, id);      // any tenant-checked read makes the id known
    for (const args of [{ client_id: id }, { external_id: "act_0" }, { external_id: "act_111", object_id: "demo-ad-3" }, { external_id: "act_111", arguments: { events: [{ ad: "demo-adset-1" }] } }]) {
      await expect(callTool(TA, "meta_send_crm_event", args)).rejects.toMatchObject({ status: 409, message: DEMO_BLOCKED });
    }
    await expect(removeAccount(TA, "act_0")).rejects.toThrow(DEMO_BLOCKED);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(namesDemo({ name: "demo-video for clinics", external_id: "act_111", client_id: CA })).toBe(false);   // a real client may use the word
    expect(() => assertNotDemo({ is_demo: true })).toThrow(DEMO_BLOCKED);
    expect(() => assertNotDemo({})).not.toThrow();
  });
  it("every file that talks to the hub handles demo clients", () => {
    // Added a new caller? Import from "@/lib/demo/guard" and call assertNotDemo(client), or return early for a demo client.
    const root = path.resolve(import.meta.dirname, "../..");
    const files = (readdirSync(root, { recursive: true }) as string[]).filter((f) => /\.tsx?$/.test(f) && !/\.test\.tsx?$/.test(f));
    const callers = files.filter((f) => /import \{[^}]*\b(callTool|hubFetch|addAccount)\b[^}]*\} from "@\/lib\/hub"/.test(readFileSync(path.join(root, f), "utf8")));
    expect(callers.length).toBeGreaterThan(4);
    const allowed = ["lib/health/checks.ts"];      // asks about the platform, never about a client
    expect(callers.filter((f) => !allowed.includes(f.replaceAll("\\", "/")) && !readFileSync(path.join(root, f), "utf8").includes('from "@/lib/demo/guard"'))).toEqual([]);
  });
});

describe("limits", () => {
  it("is not counted as an ad account in the plan", async () => {
    const before = await countDistinctAccounts(db as any, TA);
    await makeDemo();
    expect(await countDistinctAccounts(db as any, TA)).toBe(before);
  });
  it("cannot be set live, and a live row still only does a dry run", async () => {
    const id = await makeDemo();
    process.env.META_WRITES_ENABLED = "1";
    process.env.AUTOPILOT_ENABLED = "1";
    const live = { mode: "live", max_pauses_per_run: 3, max_pauses_per_day: 5 };
    const r = await send(autopilotPut, id, { ...live, confirm_live: true }, "PUT");
    expect(r.status).toBe(409);
    expect((await r.json()).error).toMatch(/demo client cannot use live mode/);
    db.rows("autopilot_settings").push({ client_id: id, tenant_id: TA, ...live });
    expect(await runAutopilot(db as any)).toMatchObject({ paused: 0, would_pause: 2, errors: 0 });
    expect(db.rows("action_log")).toHaveLength(0);
    expect(fetchMock).not.toHaveBeenCalled();
  });
  it("stays a lead generation client", async () => {
    const id = await makeDemo();
    expect((await send(clientPatch, id, { business_type: "ecommerce" }, "PATCH")).status).toBe(409);
  });
});
