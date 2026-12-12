import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { hardenedSession, seedDb, req, params, TA, UA_OWNER, UA_MEMBER, UB_OWNER, CA, CB } from "@/test/harness";
import type { FakeDb } from "@/test/fakeDb";

const state = vi.hoisted(() => ({ db: null as any, user: null as string | null }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => hardenedSession(state.db, state.user) }));
vi.mock("@/lib/supabase/service", () => ({ createServiceClient: () => state.db }));
const hub = vi.hoisted(() => ({ addAccount: vi.fn(), listAccounts: vi.fn(), removeAccount: vi.fn(), callTool: vi.fn() }));
vi.mock("@/lib/hub", () => {
  class HubError extends Error {
    status: number;
    constructor(status: number, m: string) { super(m); this.status = status; }
  }
  return { HubError, addAccount: hub.addAccount, removeAccount: hub.removeAccount, listAccounts: hub.listAccounts, callTool: hub.callTool };
});

import { GET as planGet } from "./clients/[clientId]/plan/route";
import { POST as postAccount } from "./clients/[clientId]/accounts/route";
import { PLANS } from "@/lib/plans/plans";

let db: FakeDb;
const p = params({ clientId: CA });
const post = (b: unknown) => postAccount(req(`/api/clients/${CA}/accounts`, { method: "POST", body: b }), p);
const plan = (id = CA) => planGet(req(`/api/clients/${id}/plan`), params({ clientId: id }));

beforeEach(() => {
  db = seedDb();                                   // tenant A already has one ad account (act_111)
  state.db = db;
  state.user = UA_OWNER;
  hub.listAccounts.mockReset().mockResolvedValue([]);
  hub.addAccount.mockReset().mockResolvedValue({ external_id: "act_555" });
  hub.removeAccount.mockReset().mockResolvedValue(true);
  hub.callTool.mockReset().mockResolvedValue({ currency: "INR", rows: [] });
});
afterEach(() => { delete process.env.PLAN_ENFORCEMENT; });

describe("GET plan", () => {
  it("401 signed out, 404 for another agency's client", async () => {
    state.user = null;
    expect((await plan()).status).toBe(401);
    state.user = UA_OWNER;
    expect((await plan(CB)).status).toBe(404);
  });
  it("a member sees the default Starter trial, usage, the price list and an honest payments flag", async () => {
    state.user = UA_MEMBER;
    const r = await plan();
    expect(r.status).toBe(200);
    const b = await r.json();
    expect(b.plan).toMatchObject({ key: "starter", name: "Starter", status: "trial", price_inr_month: 1499, limits: PLANS.starter.limits });
    expect(b.usage.ad_accounts).toBe(1);
    expect(b.plans.map((x: { key: string }) => x.key)).toEqual(["starter", "growth", "agency", "agency_pro"]);
    expect(b.enforcement).toBe(false);
    expect(b.payments_connected).toBe(false);
  });
  it("shows the tenant's own plan and tells whether limits are enforced", async () => {
    db.rows("tenant_subscriptions").push({ tenant_id: TA, plan: "agency", status: "active" }, { tenant_id: "other", plan: "growth", status: "active" });
    process.env.PLAN_ENFORCEMENT = "1";
    const b = await (await plan()).json();
    expect(b.plan).toMatchObject({ key: "agency", status: "active" });
    expect(b.enforcement).toBe(true);
  });
  it("a failed read is a generic 500", async () => {
    const real = db.from.bind(db);
    (db as any).from = (t: string) => { if (t === "tenant_subscriptions") throw new Error("boom 10.0.0.5"); return real(t); };
    const r = await plan();
    expect(r.status).toBe(500);
    expect(JSON.stringify(await r.json())).not.toContain("10.0.0.5");
  });
});

describe("adding an ad account and plan limits", () => {
  it("enforcement off (default): nothing changes, even past the plan", async () => {
    db.rows("client_accounts").push({ client_id: CA, platform: "meta", external_id: "act_222" });   // already 2 on a 1-account plan
    const r = await post({ account: "act_555", token: "tok" });
    expect(r.status).toBe(201);
    expect(hub.addAccount).toHaveBeenCalled();
  });
  it("enforcement on: over the limit is a 409 with an upgrade message, before the ad platform is contacted", async () => {
    process.env.PLAN_ENFORCEMENT = "1";
    const r = await post({ account: "act_555", token: "tok" });
    expect(r.status).toBe(409);
    expect((await r.json()).error).toMatch(/Starter plan allows 1 ad account.*Upgrade your plan/);
    expect(hub.listAccounts).not.toHaveBeenCalled();
    expect(hub.addAccount).not.toHaveBeenCalled();
    expect(db.rows("client_accounts").some((a) => a.external_id === "act_555")).toBe(false);
  });
  it("enforcement on: a bigger plan allows it", async () => {
    process.env.PLAN_ENFORCEMENT = "1";
    db.rows("tenant_subscriptions").push({ tenant_id: TA, plan: "growth", status: "active" });
    expect((await post({ account: "act_555", token: "tok" })).status).toBe(201);
  });
  it("enforcement on: a cancelled subscription is refused", async () => {
    process.env.PLAN_ENFORCEMENT = "1";
    db.rows("tenant_subscriptions").push({ tenant_id: TA, plan: "agency", status: "cancelled" });
    const r = await post({ account: "act_555", token: "tok" });
    expect(r.status).toBe(409);
    expect((await r.json()).error).toMatch(/cancelled/i);
    expect(hub.addAccount).not.toHaveBeenCalled();
  });
  it("enforcement on: re-using an account the agency already has does not count as a new one", async () => {
    process.env.PLAN_ENFORCEMENT = "1";
    hub.listAccounts.mockResolvedValue([{ platform: "meta", external_id: "act_111" }]);
    hub.addAccount.mockResolvedValue({ external_id: "act_111" });
    // a second client of the same agency
    db.rows("clients").push({ id: "c9000000-0000-4000-8000-000000000009", tenant_id: TA, name: "Client A2", currency: "INR", timezone: "Asia/Kolkata", roas_source: "tracking" });
    const r = await postAccount(req(`/api/clients/c9000000-0000-4000-8000-000000000009/accounts`, { method: "POST", body: { account: "act_111", token: "tok" } }), params({ clientId: "c9000000-0000-4000-8000-000000000009" }));
    expect(r.status).toBe(201);
  });
  it("enforcement on: other agencies' accounts do not count against this agency", async () => {
    process.env.PLAN_ENFORCEMENT = "1";
    db.tables.client_accounts = [{ client_id: CB, platform: "meta", external_id: "act_999777" }];
    expect((await post({ account: "act_555", token: "tok" })).status).toBe(201);
  });
  it("the owner check still comes first: a member gets 403, not a plan message", async () => {
    process.env.PLAN_ENFORCEMENT = "1";
    state.user = UA_MEMBER;
    expect((await post({ account: "act_555", token: "tok" })).status).toBe(403);
  });
  it("another agency's owner cannot add to this client (404, plan untouched)", async () => {
    process.env.PLAN_ENFORCEMENT = "1";
    state.user = UB_OWNER;
    expect((await post({ account: "act_555", token: "tok" })).status).toBe(404);
  });
});
