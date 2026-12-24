import { beforeEach, describe, expect, it, vi } from "vitest";
import { CA, CB, UA_MEMBER, UA_OWNER, params, req, seedDb } from "@/test/harness";

const state = vi.hoisted(() => ({ db: null as any, user: null as string | null }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => state.db.session(state.user) }));
vi.mock("@/lib/supabase/service", () => ({ createServiceClient: () => state.db }));
const hub = vi.hoisted(() => ({ callTool: vi.fn() }));
vi.mock("@/lib/hub", () => {
  class HubError extends Error { status: number; constructor(status: number, m: string) { super(m); this.status = status; } }
  return { HubError, callTool: hub.callTool };
});
import { GET } from "./clients/[clientId]/today/route";
import { POST as PROPOSE } from "./clients/[clientId]/recommendations/propose/route";
import { POST as APPROVE } from "./clients/[clientId]/decisions/[id]/approve/route";

const ad = (id: string, spend: number, leads: number) => ({
  id, ad_id: id, name: `Ad ${id}`, campaign_id: "c1", adset_id: "s1", thumbnail_url: null, spend, impressions: 40000, link_clicks: 600, landing_page_views: 0,
  add_to_cart: 0, purchases: 0, purchase_value: 0, leads, frequency: 1.8, reach: 22000,
});
const call = (id = CA) => GET(req(`/api/clients/${id}/today`), params({ clientId: id }));

beforeEach(() => {
  state.db = seedDb(); state.user = UA_OWNER;
  hub.callTool.mockReset();
  hub.callTool.mockResolvedValue({ currency: "INR", rows: [ad("empty", 3000, 0), ad("costly", 15000, 15), ad("good", 9000, 30), ad("idle", 0, 0)] });
  Object.assign(state.db.rows("clients").find((c: any) => c.id === CA), { business_type: "lead_gen" });
  state.db.rows("targets").push({ client_id: CA, metric: "cpl", min_value: null, max_value: 400 });
});

describe("GET today", () => {
  it("401 signed out, 404 for another agency's client", async () => {
    state.user = null; expect((await call()).status).toBe(401);
    state.user = UA_OWNER; expect((await call(CB)).status).toBe(404);
    expect(hub.callTool).not.toHaveBeenCalled();
  });
  it("totals, target and suggestions, with reads only", async () => {
    state.user = UA_MEMBER;
    const b = await (await call()).json();
    expect(b).toMatchObject({ currency: "INR", result_label: "lead", limit: 400, roas_target: null, totals: { spend: 27000, results: 45, cost: 600 }, idle_ads: 1, ad_account: true, writes_enabled: false });
    expect(Object.fromEntries(b.ads.map((a: any) => [a.ad_id, a.action]))).toEqual({ empty: "pause", costly: "pause", good: "scale" });
    for (const c of hub.callTool.mock.calls) expect(c[1]).toMatch(/insights|performance/);
  });
  it("a target-based pause can be proposed and approved, and then shows as approved", async () => {
    const p = await PROPOSE(req(`/api/clients/${CA}/recommendations/propose`, { method: "POST", body: { ad_id: "empty", action: "pause" } }), params({ clientId: CA }));
    expect(p.status).toBe(201);
    const { decision } = await p.json();
    const ok = await APPROVE(req(`/api/clients/${CA}/decisions/${decision.id}/approve`, { method: "POST", body: { payload_hash: decision.payload_hash } }), params({ clientId: CA, id: decision.id }));
    expect(ok.status).toBe(200);
    const b = await (await call()).json();
    expect(b.ads.find((a: any) => a.ad_id === "empty").decision).toEqual({ status: "approved" });
    for (const c of hub.callTool.mock.calls) expect(c[1]).not.toMatch(/set_status|raise|build/);
  });
});
