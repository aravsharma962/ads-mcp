import { describe, it, expect, vi, beforeEach } from "vitest";
import { seedDb, req, params, UA_OWNER, UA_MEMBER, CA, CB } from "@/test/harness";
import type { FakeDb } from "@/test/fakeDb";

const state = vi.hoisted(() => ({ db: null as any, user: null as string | null }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => state.db.session(state.user) }));
vi.mock("@/lib/supabase/service", () => ({ createServiceClient: () => state.db }));
const hub = vi.hoisted(() => ({ callTool: vi.fn() }));
vi.mock("@/lib/hub", () => {
  class HubError extends Error {
    status: number;
    constructor(status: number, m: string) { super(m); this.status = status; }
  }
  return { HubError, callTool: hub.callTool };
});

import { POST } from "./clients/[clientId]/recommendations/propose/route";

let db: FakeDb;
const adRow = (o: Record<string, unknown> = {}) => ({
  id: "a1", name: "Ad 1", campaign_id: "c1", adset_id: "s1", ad_id: "a1", thumbnail_url: null,
  spend: 1000, impressions: 20000, link_clicks: 340, landing_page_views: 300, add_to_cart: 50, purchases: 20, purchase_value: 8000,
  ctr: 1.7, cpc: 2.5, cpm: 50, roas: 8, frequency: 1.5, reach: 13000, ...o,
});
const failing = () => adRow({ link_clicks: 240, purchases: 12, purchase_value: 4800, frequency: 3.4 });
const feed = (recent: Record<string, unknown>[], previous: Record<string, unknown>[]) =>
  hub.callTool.mockImplementation(async (_t: string, _tool: string, args: { date_from: string }) => {
    const froms = hub.callTool.mock.calls.map((c) => c[2].date_from as string);
    const isRecent = args.date_from === froms.reduce((a, b) => (a > b ? a : b));
    return { currency: "INR", rows: isRecent ? recent : previous };
  });
const call = (body: unknown, id = CA, origin?: string) => {
  const r = req(`/api/clients/${id}/recommendations/propose`, { method: "POST", body });
  const h = new Headers(r.headers);
  if (origin) h.set("origin", origin);
  return POST(new Request(r.url, { method: "POST", headers: h, body: JSON.stringify(body) }), params({ clientId: id }));
};

beforeEach(() => {
  db = seedDb();
  state.db = db;
  state.user = UA_OWNER;
  hub.callTool.mockReset();
});

describe("POST recommendations/propose", () => {
  it("401 signed out, 404 other agency, 403 member, 403 bad origin; no decision written", async () => {
    feed([failing()], [adRow()]);
    state.user = null;
    expect((await call({ ad_id: "a1", action: "pause" })).status).toBe(401);
    state.user = UA_OWNER;
    expect((await call({ ad_id: "a1", action: "pause" }, CB)).status).toBe(404);
    state.user = UA_MEMBER;
    expect((await call({ ad_id: "a1", action: "pause" })).status).toBe(403);
    state.user = UA_OWNER;
    expect((await call({ ad_id: "a1", action: "pause" }, CA, "https://evil.example")).status).toBe(403);
    expect(db.rows("decisions")).toHaveLength(0);
  });
  it("creates exactly one pending decision for a current pause suggestion", async () => {
    feed([failing()], [adRow()]);
    const res = await call({ ad_id: "a1", action: "pause" });
    expect(res.status).toBe(201);
    expect((await res.json()).decision).toMatchObject({ ad_id: "a1", kind: "pause", status: "pending" });
    expect(db.rows("decisions")).toHaveLength(1);
    expect(db.rows("decisions")[0]).toMatchObject({ tenant_id: expect.any(String), client_id: CA, created_by: UA_OWNER });
    for (const c of hub.callTool.mock.calls) expect(c[1]).toMatch(/insights|performance/);   // never a write tool
  });
  it("a second click returns the existing proposal (200), not a duplicate", async () => {
    feed([failing()], [adRow()]);
    const first = await (await call({ ad_id: "a1", action: "pause" })).json();
    const again = await call({ ad_id: "a1", action: "pause" });
    expect(again.status).toBe(200);
    expect((await again.json()).decision.id).toBe(first.decision.id);
    expect(db.rows("decisions")).toHaveLength(1);
  });
  it("409 when the current suggestion differs from the one clicked", async () => {
    feed([failing()], [adRow()]);
    const r = await call({ ad_id: "a1", action: "scale" });
    expect(r.status).toBe(409);
    expect(db.rows("decisions")).toHaveLength(0);
  });
  it("409 for reduce, hold, and unknown actions", async () => {
    feed([failing()], [adRow()]);
    for (const action of ["reduce", "hold", "delete"]) expect((await call({ ad_id: "a1", action })).status).toBe(409);
    expect((await call({ ad_id: "a1", action: "pause", status: "approved" })).status).toBe(409);
    expect(db.rows("decisions")).toHaveLength(0);
  });
  it("409 for a held ad (recently paused) and 404 for an unknown ad", async () => {
    feed([failing()], [adRow()]);
    db.rows("action_log").push({ id: "l1", client_id: CA, ad_id: "a1", action: "pause", status: "ok", created_at: new Date().toISOString() });
    expect((await call({ ad_id: "a1", action: "pause" })).status).toBe(409);
    expect((await call({ ad_id: "zzz", action: "pause" })).status).toBe(404);
    expect(db.rows("decisions")).toHaveLength(0);
  });
});
