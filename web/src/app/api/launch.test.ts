import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { seedDb, req, params, UA_OWNER, UA_MEMBER, UB_OWNER, CA, CB } from "@/test/harness";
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

import { POST } from "./clients/[clientId]/launch/route";
import { extractId } from "@/lib/launch/launch";

let db: FakeDb;
const post = (body: unknown, id = CA) => POST(req(`/api/clients/${id}/launch`, { method: "POST", body }), params({ clientId: id }));
const CAMPAIGN = { step: "campaign", account: "act_111", name: "Diwali traffic", daily_budget: 500 };
const ADSET = { step: "adset", account: "act_111", campaign_id: "120200000001", name: "India 21-45", countries: ["IN"], age_min: 21, age_max: 45, gender: "female" };

beforeEach(() => {
  db = seedDb();
  state.db = db;
  state.user = UA_OWNER;
  process.env.META_WRITES_ENABLED = "1";
  hub.callTool.mockReset().mockResolvedValue({ ok: true, data: { id: "120200000001" } });
});
afterEach(() => { delete process.env.META_WRITES_ENABLED; });

const AD = { step: "ad", account: "act_111", ad_set_id: "120200000002", name: "Diwali ad", page_id: "1000000000001", image_url: "https://cdn.example.com/a.jpg", link_url: "https://example.com/offer", message: "Big sale", headline: "50% off", call_to_action_type: "SHOP_NOW" };

describe("POST launch ad step", () => {
  it("creates the creative then a PAUSED ad, nothing ACTIVE anywhere", async () => {
    hub.callTool.mockReset().mockResolvedValueOnce({ ok: true, data: { id: "555000111" } }).mockResolvedValueOnce({ ok: true, data: { id: "777000222" } });
    const r = await post(AD);
    expect(r.status).toBe(201);
    expect(await r.json()).toEqual({ ok: true, id: "777000222", step: "ad", creative_id: "555000111" });
    const [, t1, a1] = hub.callTool.mock.calls[0];
    const [, t2, a2] = hub.callTool.mock.calls[1];
    expect(a1.tool).toBe("ads_create_ad_creative");
    expect(a1.arguments).toEqual({ name: "Diwali ad", page_id: "1000000000001", image_url: AD.image_url, link_url: AD.link_url, message: "Big sale", headline: "50% off", call_to_action_type: "SHOP_NOW" });
    expect(a2.tool).toBe("ads_create_ad");
    expect(a2.arguments).toEqual({ name: "Diwali ad", ad_set_id: "120200000002", creative_id: "555000111", status: "PAUSED" });
    expect(t1).toBe("meta_build"); expect(t2).toBe("meta_build");
    expect(JSON.stringify(hub.callTool.mock.calls)).not.toContain("ACTIVE");
  });
  it("rejects http, localhost, private IPs, bad button, long text before the hub", async () => {
    for (const bad of [
      { image_url: "http://cdn.example.com/a.jpg" }, { image_url: "https://localhost/a.jpg" }, { link_url: "https://127.0.0.1/x" },
      { link_url: "https://10.0.0.5/x" }, { image_url: "https://user:pw@example.com/a.jpg" }, { call_to_action_type: "BUY_NOW" },
      { message: "x".repeat(501) }, { headline: "x".repeat(101) }, { page_id: "abc" }, { ad_set_id: "12" },
    ]) expect((await post({ ...AD, ...bad })).status).toBe(400);
    expect(hub.callTool).not.toHaveBeenCalled();
  });
  it("if the ad fails the creative id is shown", async () => {
    hub.callTool.mockReset().mockResolvedValueOnce({ ok: true, data: { id: "555000111" } }).mockRejectedValueOnce(new Error("boom internal"));
    const r = await post(AD);
    const b = await r.json();
    expect(r.status).toBe(502);
    expect(b.error).toContain("555000111");
    expect(b.error).not.toContain("boom");
  });
  it("owner only and writes flag respected", async () => {
    state.user = UA_MEMBER;
    expect((await post(AD)).status).toBe(403);
    state.user = UA_OWNER; delete process.env.META_WRITES_ENABLED;
    expect((await post(AD)).status).toBe(409);
    expect(hub.callTool).not.toHaveBeenCalled();
  });
});

describe("POST launch", () => {
  it("creates a PAUSED campaign with the budget in minor units, through meta_build", async () => {
    const r = await post(CAMPAIGN);
    expect(r.status).toBe(201);
    expect(await r.json()).toEqual({ ok: true, id: "120200000001", step: "campaign" });
    const [tenant, tool, args] = hub.callTool.mock.calls[0];
    expect(tool).toBe("meta_build");
    expect(args.external_id).toBe("act_111");
    expect(args.tool).toBe("ads_create_campaign");
    expect(args.arguments).toMatchObject({ name: "Diwali traffic", objective: "OUTCOME_TRAFFIC", status: "PAUSED", daily_budget: 50000 });
    expect(JSON.stringify(args)).not.toContain("ACTIVE");
    expect(tenant).toBeTruthy();
  });

  it("creates a PAUSED ad set with targeting", async () => {
    const r = await post(ADSET);
    expect(r.status).toBe(201);
    const a = hub.callTool.mock.calls[0][2];
    expect(a.tool).toBe("ads_create_ad_set");
    expect(a.arguments).toMatchObject({ campaign_id: "120200000001", status: "PAUSED", destination_type: "WEBSITE", optimization_goal: "LINK_CLICKS" });
    expect(a.arguments.targeting).toMatchObject({ geo_locations: { countries: ["IN"] }, age_min: 21, age_max: 45, genders: [2], targeting_automation: { advantage_audience: 0 } });
    expect(a.arguments.daily_budget).toBeUndefined();
  });

  it("'all' gender sends no genders filter", async () => {
    await post({ ...ADSET, gender: "all" });
    expect(hub.callTool.mock.calls[0][2].arguments.targeting.genders).toBeUndefined();
  });

  it("is off unless META_WRITES_ENABLED=1, hub untouched", async () => {
    delete process.env.META_WRITES_ENABLED;
    const r = await post(CAMPAIGN);
    expect(r.status).toBe(409);
    expect(hub.callTool).not.toHaveBeenCalled();
  });

  it("members, signed-out users and other agencies cannot launch", async () => {
    state.user = UA_MEMBER;
    expect((await post(CAMPAIGN)).status).toBe(403);
    state.user = null;
    expect((await post(CAMPAIGN)).status).toBe(401);
    state.user = UB_OWNER;
    expect((await post(CAMPAIGN)).status).toBe(404);
    expect(hub.callTool).not.toHaveBeenCalled();
  });

  it("an ad account that is not this client's is refused before the hub", async () => {
    const r = await post({ ...CAMPAIGN, account: "act_999777" });
    expect(r.status).toBe(404);
    expect(hub.callTool).not.toHaveBeenCalled();
  });

  it("rejects bad input before the hub", async () => {
    for (const bad of [
      { ...CAMPAIGN, daily_budget: 0 }, { ...CAMPAIGN, daily_budget: -5 }, { ...CAMPAIGN, name: "  " },
      { ...CAMPAIGN, account: "nope" }, { step: "activate", account: "act_111" },
      { ...ADSET, age_min: 50, age_max: 30 }, { ...ADSET, age_min: 10 }, { ...ADSET, countries: [] },
      { ...ADSET, countries: ["India"] }, { ...ADSET, campaign_id: "abc" }, {},
    ]) {
      expect((await post(bad)).status, JSON.stringify(bad)).toBe(400);
    }
    expect(hub.callTool).not.toHaveBeenCalled();
  });

  it("refuses currencies whose minor unit is not confirmed", async () => {
    db.rows("clients").find((c: any) => c.id === CA)!.currency = "JPY";
    const r = await post(CAMPAIGN);
    expect(r.status).toBe(409);
    expect(hub.callTool).not.toHaveBeenCalled();
  });

  it("turns hub errors into plain messages without internals", async () => {
    hub.callTool.mockRejectedValueOnce(new Error("forbidden: daily_budget must be between 1 and 100000 (minor units)"));
    let r = await post(CAMPAIGN);
    expect(r.status).toBe(400);
    expect((await r.json()).error).toMatch(/safety limit/);
    hub.callTool.mockRejectedValueOnce(new Error("Builder is unreachable. It may be waking up; try again in a minute."));
    r = await post(CAMPAIGN);
    expect(r.status).toBe(503);
    hub.callTool.mockRejectedValueOnce(new Error("MCP error -32600 secret-internal-detail EAAabcdefghijklmnop"));
    r = await post(CAMPAIGN);
    expect(r.status).toBe(502);
    const text = JSON.stringify(await r.json());
    expect(text).not.toContain("secret-internal-detail");
    expect(text).not.toContain("EAA");
  });

  it("no id back means 'check Ads Manager', not success", async () => {
    hub.callTool.mockResolvedValueOnce({ ok: true, data: { something: "else" } });
    const r = await post(CAMPAIGN);
    expect(r.status).toBe(502);
    expect((await r.json()).error).toMatch(/Ads Manager/);
  });
});

describe("extractId", () => {
  it("reads the id from common shapes", () => {
    expect(extractId({ id: "123456" })).toBe("123456");
    expect(extractId('{"campaign_id":"123456"}')).toBe("123456");
    expect(extractId({ result: { adset_id: 987654 } })).toBe("987654");
    expect(extractId("987654")).toBe("987654");
    expect(extractId({ name: "x" })).toBeNull();
    expect(extractId(null)).toBeNull();
  });
});

describe("POST launch Sales and Leads", () => {
  const PX = "123456789012";
  it("Sales campaign sends OUTCOME_SALES, PAUSED", async () => {
    expect((await post({ ...CAMPAIGN, objective: "OUTCOME_SALES", pixel_id: PX })).status).toBe(201);
    const [, , a] = hub.callTool.mock.calls[0];
    expect(a.tool).toBe("ads_create_campaign");
    expect(a.arguments).toEqual({ name: "Diwali traffic", objective: "OUTCOME_SALES", status: "PAUSED", special_ad_categories: ["NONE"], daily_budget: 50000 });
  });
  it.each([["OUTCOME_SALES", "PURCHASE"], ["OUTCOME_LEADS", "LEAD"]])("%s ad set: OFFSITE_CONVERSIONS with the pixel and %s", async (objective, ev) => {
    expect((await post({ ...ADSET, objective, pixel_id: PX })).status).toBe(201);
    const [, , a] = hub.callTool.mock.calls[0];
    expect(a.tool).toBe("ads_create_ad_set");
    expect(a.arguments).toEqual({
      campaign_id: "120200000001", name: "India 21-45", status: "PAUSED", destination_type: "WEBSITE",
      billing_event: "IMPRESSIONS", optimization_goal: "OFFSITE_CONVERSIONS",
      promoted_object: { pixel_id: PX, custom_event_type: ev },
      targeting: { geo_locations: { countries: ["IN"] }, age_min: 21, age_max: 45, genders: [2], targeting_automation: { advantage_audience: 0 } },
    });
    expect(JSON.stringify(hub.callTool.mock.calls)).not.toContain("ACTIVE");
  });
  it("Traffic stays LINK_CLICKS with no promoted_object, even if a pixel is sent", async () => {
    await post({ ...ADSET, pixel_id: PX });
    const [, , a] = hub.callTool.mock.calls[0];
    expect(a.arguments.optimization_goal).toBe("LINK_CLICKS");
    expect(a.arguments.promoted_object).toBeUndefined();
  });
  it("pixel required and digits only for Sales and Leads; bad objective rejected; nothing reaches the hub", async () => {
    for (const bad of [
      { ...ADSET, objective: "OUTCOME_SALES" }, { ...ADSET, objective: "OUTCOME_LEADS", pixel_id: "abc12345" },
      { ...ADSET, objective: "OUTCOME_SALES", pixel_id: "12" }, { ...CAMPAIGN, objective: "OUTCOME_LEADS" },
      { ...CAMPAIGN, objective: "OUTCOME_APP_PROMOTION", pixel_id: PX }, { ...ADSET, objective: "OUTCOME_SALES", pixel_id: "1; DROP" },
    ]) expect((await post(bad)).status).toBe(400);
    expect(hub.callTool).not.toHaveBeenCalled();
  });
});

describe("cost goal", () => {
  const LEADS = { ...CAMPAIGN, objective: "OUTCOME_LEADS", pixel_id: "1234567890", cost_goal: 400 };
  const SET = { ...ADSET, objective: "OUTCOME_LEADS", pixel_id: "1234567890", cost_goal: 400 };
  it("campaign asks for a cost cap, the ad set carries the amount in minor units, both paused", async () => {
    expect((await post(LEADS)).status).toBe(201);
    expect(hub.callTool.mock.calls[0][2].arguments).toMatchObject({ bid_strategy: "COST_CAP", status: "PAUSED" });
    expect((await post(SET)).status).toBe(201);
    expect(hub.callTool.mock.calls[1][2].arguments).toMatchObject({ bid_amount: 40000, status: "PAUSED" });
  });
  it("without a goal nothing about bidding is sent", async () => {
    await post(CAMPAIGN); await post(ADSET);
    for (const c of hub.callTool.mock.calls) expect(JSON.stringify(c[2])).not.toMatch(/bid_/);
  });
  it("refused for Traffic, above the daily budget, or not positive", async () => {
    for (const bad of [{ ...CAMPAIGN, cost_goal: 100 }, { ...LEADS, cost_goal: 999999 }, { ...LEADS, cost_goal: 0 }, { ...SET, objective: "OUTCOME_TRAFFIC" }]) expect((await post(bad)).status).toBe(400);
    expect(hub.callTool).not.toHaveBeenCalled();
  });
  it("understands the builder's plain-text answer", async () => {
    hub.callTool.mockResolvedValueOnce({ data: "Campaign created successfully!\nID: 120200000077\nName: Diwali\nStatus: PAUSED" });
    expect(await (await post(CAMPAIGN)).json()).toMatchObject({ ok: true, id: "120200000077" });
  });
});
