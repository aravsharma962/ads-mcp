import { describe, it, expect, vi, beforeEach } from "vitest";
import { seedDb, req, params, UA_OWNER, UA_MEMBER, CA, CB } from "@/test/harness";
import type { FakeDb } from "@/test/fakeDb";

const state = vi.hoisted(() => ({ db: null as any, user: null as string | null }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => state.db.session(state.user) }));
const hub = vi.hoisted(() => ({ callTool: vi.fn() }));
vi.mock("@/lib/hub", () => {
  class HubError extends Error {
    status: number;
    constructor(status: number, m: string) { super(m); this.status = status; }
  }
  return { HubError, callTool: hub.callTool };
});

import { GET } from "./clients/[clientId]/recommendations/route";
import { HubError } from "@/lib/hub";

let db: FakeDb;
const adRow = (o: Record<string, unknown> = {}) => ({
  id: "a1", name: "Ad 1", campaign_id: "c1", adset_id: "s1", ad_id: "a1", thumbnail_url: null,
  spend: 1000, impressions: 20000, link_clicks: 340, landing_page_views: 300, add_to_cart: 50, purchases: 20, purchase_value: 8000,
  ctr: 1.7, cpc: 2.5, cpm: 50, roas: 8, frequency: 1.5, reach: 13000, ...o,
});
const failing = () => adRow({ link_clicks: 240, purchases: 12, purchase_value: 4800, frequency: 3.4 });   // all three warning signs
/** The recent window starts later than the previous one: give each its own rows. */
const feed = (recent: Record<string, unknown>[], previous: Record<string, unknown>[]) =>
  hub.callTool.mockImplementation(async (_t: string, _tool: string, args: { date_from: string }) => {
    const froms = hub.callTool.mock.calls.map((c) => c[2].date_from as string);
    const isRecent = args.date_from === froms.reduce((a, b) => (a > b ? a : b));
    return { currency: "INR", rows: isRecent ? recent : previous };
  });
const call = (id = CA) => GET(req(`/api/clients/${id}/recommendations`), params({ clientId: id }));

beforeEach(() => {
  db = seedDb();
  state.db = db;
  state.user = UA_OWNER;
  hub.callTool.mockReset();
});

describe("GET recommendations (dry run)", () => {
  it("401 signed out, 404 for another agency's client, hub untouched", async () => {
    state.user = null;
    expect((await call()).status).toBe(401);
    state.user = UA_OWNER;
    expect((await call(CB)).status).toBe(404);
    expect(hub.callTool).not.toHaveBeenCalled();
  });
  it("a member can read it", async () => {
    state.user = UA_MEMBER;
    feed([adRow()], [adRow()]);
    expect((await call()).status).toBe(200);
  });
  it("proposes a pause for an ad with all warning signs, and writes nothing", async () => {
    feed([failing()], [adRow()]);
    const rowsOf = () => JSON.stringify(Object.fromEntries(Object.entries(db.tables).filter(([, v]) => (v as unknown[]).length > 0)));
    const before = rowsOf();
    const res = await call();
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.dry_run).toBe(true);
    expect(body.recommendations[0]).toMatchObject({ ad_id: "a1", action: "pause", change_pct: null });
    expect(body.counts.pause).toBe(1);
    expect(rowsOf()).toBe(before);   // no row added, changed or removed
    for (const c of hub.callTool.mock.calls) expect(c[1]).toMatch(/insights|performance/);   // read tools only
  });
  it("holds an ad that was paused in the last week", async () => {
    feed([failing()], [adRow()]);
    db.rows("action_log").push({ id: "l1", client_id: CA, ad_id: "a1", action: "pause", status: "ok", created_at: new Date().toISOString() });
    const body = await (await call()).json();
    expect(body.recommendations[0].action).toBe("hold");
    expect(body.recommendations[0].hold_reason).toMatch(/last 7 days/);
  });
  it("ignores a failed log row", async () => {
    feed([failing()], [adRow()]);
    db.rows("action_log").push({ id: "l1", client_id: CA, ad_id: "a1", action: "pause", status: "error", created_at: new Date().toISOString() });
    expect((await (await call()).json()).recommendations[0].action).toBe("pause");
  });
  it("another client's log rows do not leak in", async () => {
    feed([failing()], [adRow()]);
    db.rows("action_log").push({ id: "l1", client_id: CB, ad_id: "a1", action: "pause", status: "ok", created_at: new Date().toISOString() });
    expect((await (await call()).json()).recommendations[0].action).toBe("pause");
  });
  it("no ad account is an empty answer, not an error", async () => {
    db.tables.client_accounts = [];
    const res = await call();
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.ad_account).toBe(false);
    expect(body.recommendations).toEqual([]);
  });
  it("502 with a plain message when the hub fails, 429 stays 429", async () => {
    hub.callTool.mockRejectedValue(new Error("secret internal detail"));
    const r = await call();
    expect(r.status).toBe(502);
    expect(JSON.stringify(await r.json())).not.toContain("secret");
    hub.callTool.mockReset().mockRejectedValue(new HubError(429, "slow down"));
    expect((await call()).status).toBe(429);
  });
});
