import { describe, it, expect, vi, beforeEach } from "vitest";
import { seedDb, req, params, UA_OWNER, UA_MEMBER, UB_OWNER, CA, CB, TA } from "@/test/harness";
import type { FakeDb } from "@/test/fakeDb";

const state = vi.hoisted(() => ({ db: null as any, user: null as string | null }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => state.db.session(state.user) }));
vi.mock("@/lib/supabase/service", () => ({ createServiceClient: () => state.db }));
vi.mock("@/lib/hub", () => {
  class HubError extends Error { status: number; constructor(status: number, m: string) { super(m); this.status = status; } }
  return { HubError, callTool: vi.fn() };
});
const data = vi.hoisted(() => ({ loadActionsData: vi.fn() }));
vi.mock("@/lib/actions/data", () => ({
  loadActionsData: data.loadActionsData,
  hubFailure: () => new Response(JSON.stringify({ error: "Could not load performance data right now. Try again in a moment." }), { status: 502 }),
}));

import { GET, PUT } from "./clients/[clientId]/growth/route";
import { GET as forecastGet } from "./clients/[clientId]/growth/forecast/route";

let db: FakeDb;
const totals = { spend: 21000, purchase_value: 140000, tracked_value: 0, purchases: 70, leads: 0, signups: 0 };
const ACTIONS_DATA = { currency: "INR", adAccount: true, rules: { window_days: 7 }, recent: { totals, accounts: 1 }, actions: [] as unknown[] };
const goalBody = (o: Record<string, unknown> = {}) => ({ multiplier: 5, objective: "qualified_leads", horizon_days: 90, max_spend: 30000, risk: "medium", ...o });
const mk = (url: string, method = "GET", body?: unknown, origin?: string | null) => {
  const r = req(url, { method, body });
  if (origin === undefined) return r;
  const h = new Headers(r.headers);
  if (origin === null) h.delete("origin"); else h.set("origin", origin);
  return new Request(r.url, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body) });
};
const get = (id = CA) => GET(mk(`/api/clients/${id}/growth`), params({ clientId: id }));
const put = (body: unknown, id = CA, origin?: string | null) => PUT(mk(`/api/clients/${id}/growth`, "PUT", body, origin), params({ clientId: id }));
const fc = (id = CA) => forecastGet(mk(`/api/clients/${id}/growth/forecast`), params({ clientId: id }));

beforeEach(() => {
  db = seedDb();
  state.db = db;
  state.user = UA_OWNER;
  data.loadActionsData.mockReset().mockResolvedValue(ACTIONS_DATA);
});

describe("growth goal", () => {
  it("401 signed out, 404 another agency's client", async () => {
    state.user = null;
    expect((await get()).status).toBe(401);
    expect((await put(goalBody())).status).toBe(401);
    state.user = UA_OWNER;
    expect((await get(CB)).status).toBe(404);
    expect((await put(goalBody(), CB)).status).toBe(404);
    expect((await fc(CB)).status).toBe(404);
    expect(db.rows("growth_goals")).toHaveLength(0);
  });
  it("members can read but not write", async () => {
    state.user = UA_MEMBER;
    const g = await get();
    expect(g.status).toBe(200);
    expect((await g.json()).can_edit).toBe(false);
    expect((await put(goalBody())).status).toBe(403);
    expect(db.rows("growth_goals")).toHaveLength(0);
  });
  it("blocks cross-origin writes", async () => {
    expect((await put(goalBody(), CA, "https://evil.example")).status).toBe(403);
    expect((await put(goalBody(), CA, null)).status).toBe(403);
    expect(db.rows("growth_goals")).toHaveLength(0);
  });
  it.each([
    ["bad multiplier", { multiplier: 3 }], ["zero spend", { max_spend: 0 }], ["negative cpa", { target_cpa: -1 }], ["short horizon", { horizon_days: 3 }],
    ["bad objective", { objective: "fame" }], ["bad risk", { risk: "yolo" }], ["unknown key", { tenant_id: "x" }], ["string spend", { max_spend: "1000" }], ["infinite", { max_spend: 1e12 }],
  ])("400 on %s and saves nothing", async (_n, over) => {
    expect((await put(goalBody(over))).status).toBe(400);
    expect(db.rows("growth_goals")).toHaveLength(0);
  });
  it("owner saves a goal; baseline is measured on the server; versions append", async () => {
    const r1 = await put(goalBody());
    expect(r1.status).toBe(201);
    const g1 = (await r1.json()).goal;
    expect(g1.version).toBe(1);
    expect(g1.baseline).toMatchObject({ daily_spend: 3000, daily_results: 10, cost_per_result: 300, value_per_result: 2000, data_ok: true });
    expect(db.rows("growth_goals")[0]).toMatchObject({ tenant_id: TA, client_id: CA, created_by: UA_OWNER });
    const r2 = await put(goalBody({ multiplier: 10 }));
    expect((await r2.json()).goal.version).toBe(2);
    expect(db.rows("growth_goals")).toHaveLength(2);
    const latest = await (await get()).json();
    expect(latest.goal.multiplier).toBe(10);
    expect(latest.versions).toBe(2);
    expect(latest.can_edit).toBe(true);
  });
  it("the browser cannot choose the baseline or the tenant", async () => {
    expect((await put(goalBody({ baseline: { daily_spend: 1 } }))).status).toBe(400);
  });
  it("retries when two people save at once (unique version)", async () => {
    let first = true;
    db.hooks.growth_goals = (row, rows) => {
      if (first) { first = false; rows.push({ id: "other", client_id: CA, tenant_id: TA, version: row.version }); return { message: "duplicate key value", code: "23505" }; }
      return null;
    };
    const r = await put(goalBody());
    expect(r.status).toBe(201);
    expect((await r.json()).goal.version).toBe(2);
  });
  it("gives up with 409 when it keeps colliding", async () => {
    db.hooks.growth_goals = () => ({ message: "duplicate key value", code: "23505" });
    expect((await put(goalBody())).status).toBe(409);
  });
  it("502 with a plain message when the data service fails; nothing saved", async () => {
    data.loadActionsData.mockRejectedValue(new Error("secret internal detail"));
    const r = await put(goalBody());
    expect(r.status).toBe(502);
    expect(JSON.stringify(await r.json())).not.toContain("secret");
    expect(db.rows("growth_goals")).toHaveLength(0);
  });
  it("saves an honest unusable baseline when there is no ad account", async () => {
    data.loadActionsData.mockResolvedValue({ ...ACTIONS_DATA, adAccount: false });
    const g = (await (await put(goalBody())).json()).goal;
    expect(g.baseline).toMatchObject({ data_ok: false, daily_spend: 0 });
    expect(g.baseline.reason).toMatch(/ad account/i);
  });
  it("never leaks another client's goal", async () => {
    db.rows("growth_goals").push({ id: "x", tenant_id: "other", client_id: CB, version: 7, multiplier: 20, objective: "sales", horizon_days: 30, baseline: {}, max_spend: 1, risk: "low", created_at: "2026-01-01" });
    expect((await (await get()).json()).goal).toBeNull();
  });
});

describe("growth forecast", () => {
  it("returns no forecast or strategies before a goal exists", async () => {
    const b = await (await fc()).json();
    expect(b.goal).toBeNull();
    expect(b.forecast).toBeNull();
    expect(b.feasibility).toBeNull();
    expect(b.strategies).toEqual([]);
    expect(b.limits.join(" ")).toMatch(/not promises/);
  });
  it("builds scenarios, feasibility and strategies from the saved goal", async () => {
    await put(goalBody({ multiplier: 2, max_spend: 1_000_000 }));
    const b = await (await fc()).json();
    expect(b.forecast.available).toBe(true);
    expect(b.forecast.scenarios).toHaveLength(3);
    expect(b.feasibility.achievable).toBe("yes");
    expect(b.strategies.map((s: { id: string }) => s.id).sort()).toEqual(["fatigue", "hold", "horizontal", "reallocation", "vertical"]);
    expect(JSON.stringify(b)).not.toMatch(/NaN|Infinity/);
  });
  it("is unavailable, not invented, without usable data", async () => {
    await put(goalBody());
    data.loadActionsData.mockResolvedValue({ ...ACTIONS_DATA, recent: { totals: { ...totals, spend: 0, purchases: 0 }, accounts: 1 } });
    const b = await (await fc()).json();
    expect(b.forecast.available).toBe(false);
    expect(b.feasibility.achievable).toBe("unknown");
  });
  it("502 when the data service fails, and it writes nothing", async () => {
    data.loadActionsData.mockRejectedValue(new Error("boom"));
    expect((await fc()).status).toBe(502);
    expect(db.rows("growth_goals")).toHaveLength(0);
  });
  it("another agency cannot read it (404)", async () => {
    state.user = UB_OWNER;
    expect((await fc(CA)).status).toBe(404);
  });
});
