import { describe, it, expect, vi, beforeEach } from "vitest";
import { seedDb, req, params, UA_OWNER, UA_MEMBER, UB_OWNER, CA, CB, TA, TB } from "@/test/harness";
import type { FakeDb } from "@/test/fakeDb";

const state = vi.hoisted(() => ({ db: null as any, user: null as string | null, missing: new Set<string>() }));
/** A table whose migration has not been run answers like PostgREST does. */
const from = vi.hoisted(() => (t: string) => {
  if (!state.missing.has(t)) return state.db.from(t);
  const q: any = new Proxy({}, { get: (_x, k) => (k === "then" ? (ok: any) => Promise.resolve({ data: null, error: { code: "PGRST205", message: "no table" } }).then(ok) : () => q) });
  return q;
});
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ ...state.db.session(state.user), from }) }));
vi.mock("@/lib/supabase/service", () => ({ createServiceClient: () => ({ from }) }));
const hub = vi.hoisted(() => ({ callTool: vi.fn() }));
vi.mock("@/lib/hub", () => ({ HubError: class extends Error { status = 0; }, callTool: hub.callTool }));

import { GET, PUT } from "./clients/[clientId]/quality/route";

let db: FakeDb;
let k = 0;
const Q = "?from=2026-12-01&to=2026-12-07";
const get = (q = Q, id = CA) => GET(req(`/api/clients/${id}/quality${q}`), params({ clientId: id }));
const put = (body: unknown, id = CA) => PUT(req(`/api/clients/${id}/quality`, { method: "PUT", body }), params({ clientId: id }));
const ev = (event_name: string, lead_ref: string, o: Record<string, unknown> = {}) => db.rows("conversion_events").push({
  id: `e${++k}`, tenant_id: TA, client_id: CA, dedup_key: `k${k}`, lead_ref, ad_id: "AD1", event_name, event_time: "2026-12-03T10:00:00.000Z", ...o,
});

beforeEach(() => {
  db = seedDb(); state.db = db; state.user = UA_OWNER; state.missing.clear();
  hub.callTool.mockReset().mockResolvedValue({ currency: "INR", rows: [
    { id: "AD1", ad_id: "AD1", name: "Offer banner", spend: 3000 }, { id: "AD2", ad_id: "AD2", name: "Doctor video", spend: 400 }] });
});

describe("GET quality", () => {
  it("401 signed out, 404 for another agency's client, 400 for bad dates", async () => {
    state.user = null;
    expect((await get()).status).toBe(401);
    state.user = UA_OWNER;
    expect((await get(Q, CB)).status).toBe(404);
    expect((await get("?from=2026-12-09&to=2026-12-01")).status).toBe(400);
    expect((await get("?from=2026-12-01")).status).toBe(400);
    expect(hub.callTool).not.toHaveBeenCalled();
  });

  it("joins spend with events and marks of this client and these days only", async () => {
    ev("lead", "p1"); ev("qualified", "p1"); ev("sale", "p1"); ev("lead", "p2");
    ev("qualified", "p9", { client_id: CB, tenant_id: TB });
    ev("qualified", "p8", { event_time: "2026-11-01T10:00:00.000Z" });
    const site = (session_id: string, id: number, o = {}) => db.rows("events").push({ id, client_id: CA, session_id, name: "lead", ad_id: "AD2", ts: `2026-12-04T10:00:0${id}.000Z`, ...o });
    site("s1", 1); site("s1", 2, { ad_id: "AD1" }); site("s2", 3); site("s3", 4, { client_id: CB });
    db.rows("lead_marks").push({ client_id: CA, session_id: "s1", status: "won" }, { client_id: CB, session_id: "s2", status: "won" });
    db.rows("quality_settings").push({ client_id: CA, tenant_id: TA, max_cost_per_qualified_lead: 500 }, { client_id: CB, tenant_id: TB, max_cost_per_qualified_lead: 1 });
    state.user = UA_MEMBER;
    const b = await (await get()).json();
    const [a1, a2] = ["AD1", "AD2"].map((id) => b.rows.find((r: any) => r.ad_id === id));
    expect(a1).toMatchObject({ source: "entylo", leads: 2, qualified: 1, sales: 1, cost_per_qualified_lead: 3000 });
    expect(a2).toMatchObject({ source: "marks", leads: 2, qualified: 1, sales: 1, cost_per_qualified_lead: 400, verdict: "good" });
    expect(b).toMatchObject({ limit: 500, limit_available: true, currency: "INR", window: { from: "2026-12-01", to: "2026-12-07" } });
  });

  it("without dates it covers the last 30 days", async () => {
    const b = await (await get("")).json();
    expect((Date.parse(b.window.to) - Date.parse(b.window.from)) / 86_400_000).toBe(29);
  });

  it("still works before the migration has been run", async () => {
    state.missing.add("quality_settings");
    ev("qualified", "p1");
    const r = await get();
    expect(r.status).toBe(200);
    expect(await r.json()).toMatchObject({ limit: null, limit_available: false, note: null });
    const w = await put({ max_cost_per_qualified_lead: 500 });
    expect(w.status).toBe(409);
    expect((await w.json()).error).toMatch(/014/);
  });

  it("502 with a plain message when the numbers cannot be loaded", async () => {
    hub.callTool.mockRejectedValue(new Error("internal 10.0.0.9"));
    const r = await get();
    expect(r.status).toBe(502);
    expect(await r.text()).not.toMatch(/10\.0/);
  });
});

describe("PUT quality limit", () => {
  it("saves and clears the limit for the session's agency", async () => {
    expect((await put({ max_cost_per_qualified_lead: 900 })).status).toBe(200);
    expect(db.rows("quality_settings")).toMatchObject([{ client_id: CA, tenant_id: TA, max_cost_per_qualified_lead: 900 }]);
    await put({ max_cost_per_qualified_lead: null });
    expect(db.rows("quality_settings")).toMatchObject([{ max_cost_per_qualified_lead: null }]);
  });
  it("read-only roles, other agencies, other sites and bad values change nothing", async () => {
    for (const role of ["analyst", "creative_editor"]) {
      db.rows("memberships")[0].role = role;
      expect((await put({ max_cost_per_qualified_lead: 900 })).status, role).toBe(403);
    }
    db.rows("memberships")[0].role = "owner";
    for (const v of [0, -1, "900", undefined, 1e12]) expect((await put({ max_cost_per_qualified_lead: v })).status, String(v)).toBe(400);
    expect((await put({ max_cost_per_qualified_lead: 5, tenant_id: TB })).status).toBe(400);
    state.user = UB_OWNER;
    expect((await put({ max_cost_per_qualified_lead: 900 })).status).toBe(404);
    state.user = UA_OWNER;
    const evil = await PUT(new Request(`http://localhost/x`, { method: "PUT", headers: { origin: "https://evil.example" }, body: "{}" }), params({ clientId: CA }));
    expect(evil.status).toBe(403);
    expect(db.rows("quality_settings")).toHaveLength(0);
  });
});
