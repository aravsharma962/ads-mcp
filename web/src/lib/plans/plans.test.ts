import { describe, it, expect, afterEach } from "vitest";
import { FakeDb } from "@/test/fakeDb";
import { PLANS, PLAN_KEYS, getPlan, formatInr } from "./plans";
import { getUsage, countDistinctAccounts } from "./usage";
import { checkAccountLimit, planEnforced } from "./enforce";

const T = "11111111-1111-4111-8111-111111111111";
const T2 = "22222222-2222-4222-8222-222222222222";
const C1 = "c1000000-0000-4000-8000-000000000001";
const C2 = "c2000000-0000-4000-8000-000000000002";
const C3 = "c3000000-0000-4000-8000-000000000003";
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const seed = (accounts: [string, string][] = [], plan?: Record<string, unknown>): any => new FakeDb({
  clients: [{ id: C1, tenant_id: T }, { id: C2, tenant_id: T }, { id: C3, tenant_id: T2 }],
  client_accounts: accounts.map(([client_id, external_id]) => ({ client_id, platform: "meta", external_id })),
  tenant_subscriptions: plan ? [{ tenant_id: T, ...plan }] : [],
});
afterEach(() => { delete process.env.PLAN_ENFORCEMENT; });

describe("PLANS table", () => {
  it("has the four proposed plans with prices and growing limits", () => {
    expect(PLAN_KEYS).toEqual(["starter", "growth", "agency", "agency_pro"]);
    expect(PLANS.starter).toMatchObject({ name: "Starter", price_inr_month: 1499, limits: { ad_accounts: 1 } });
    expect(PLANS.growth).toMatchObject({ name: "Growth", price_inr_month: 3999, limits: { ad_accounts: 3 } });
    expect(PLANS.agency).toMatchObject({ name: "Agency", price_inr_month: 9999, limits: { ad_accounts: 10 } });
    expect(PLANS.agency_pro).toMatchObject({ name: "Agency Pro", price_inr_month: 19999, limits: { ad_accounts: 25 } });
    for (let i = 1; i < PLAN_KEYS.length; i++) {
      const a = PLANS[PLAN_KEYS[i - 1]].limits, b = PLANS[PLAN_KEYS[i]].limits;
      for (const k of Object.keys(a) as (keyof typeof a)[]) expect(b[k]).toBeGreaterThan(a[k]);
    }
  });
  it("formats rupees with Indian grouping", () => {
    expect(formatInr(1499)).toBe("₹1,499");
    expect(formatInr(19999)).toBe("₹19,999");
  });
});

describe("getPlan", () => {
  it("defaults to starter on a trial when the tenant has no row", async () => {
    expect(await getPlan(seed(), T)).toMatchObject({ plan: "starter", status: "trial", limits: PLANS.starter.limits });
  });
  it("reads the tenant's own row", async () => {
    const p = await getPlan(seed([], { plan: "agency", status: "active", period_end: "2027-01-01T00:00:00Z" }), T);
    expect(p).toMatchObject({ plan: "agency", status: "active", name: "Agency", period_end: "2027-01-01T00:00:00Z", limits: PLANS.agency.limits });
  });
  it("ignores another tenant's row and falls back safely on unknown values", async () => {
    expect((await getPlan(seed([], { plan: "agency", status: "active" }), T2)).plan).toBe("starter");
    const p = await getPlan(seed([], { plan: "platinum", status: "weird" }), T);
    expect(p).toMatchObject({ plan: "starter", status: "trial" });
  });
});

describe("usage", () => {
  it("counts distinct ad accounts across the tenant's clients, not other tenants'", async () => {
    const db = seed([[C1, "act_1"], [C2, "act_1"], [C2, "act_2"], [C3, "act_9"]]);
    expect(await countDistinctAccounts(db, T)).toBe(2);
  });
  it("reports tokens, brain sources and analyses when the tables exist", async () => {
    const db = seed([[C1, "act_1"]]);
    const month = new Date().toISOString();
    db.rows("usage_events").push({ tenant_id: T, tokens_in: 100, tokens_out: 50, created_at: month }, { tenant_id: T2, tokens_in: 9999, tokens_out: 0, created_at: month });
    db.rows("brain_sources").push({ id: "s1", tenant_id: T, deleted_at: null }, { id: "s2", tenant_id: T, deleted_at: null }, { id: "s3", tenant_id: T2, deleted_at: null },
      { id: "s4", tenant_id: T, deleted_at: "2026-01-01T00:00:00Z" });                       // deleted sources do not count
    db.rows("competitor_observations").push(
      { id: "o1", tenant_id: T, source: "landing_page", created_at: month },
      { id: "o2", tenant_id: T, source: "landing_page", created_at: "2020-01-01T00:00:00Z" },  // old month
      { id: "o3", tenant_id: T, source: "note", created_at: month },                          // manual notes are not analyses
      { id: "o4", tenant_id: T, source: "ad_manual", created_at: month });
    expect(await getUsage(db, T)).toEqual({ ad_accounts: 1, ai_tokens_month: 150, brain_sources: 2, competitor_analyses_month: 1 });
  });
  it("tolerates missing tables and failing reads: those values are null, never a crash", async () => {
    const db = seed([[C1, "act_1"]]);
    const real = db.from.bind(db);
    (db as any).from = (t: string) => {
      if (["brain_sources", "competitor_observations", "usage_events"].includes(t)) {
        const q: any = new Proxy({}, { get: (_x, k) => (k === "then" ? (res: any) => Promise.resolve({ data: null, error: { message: `relation "${t}" does not exist`, code: "42P01" } }).then(res) : () => q) });
        return q;
      }
      return real(t);
    };
    expect(await getUsage(db, T)).toEqual({ ad_accounts: 1, ai_tokens_month: null, brain_sources: null, competitor_analyses_month: null });
  });
});

describe("checkAccountLimit", () => {
  it("enforcement is off by default: always ok, and the database is not even read", async () => {
    expect(planEnforced()).toBe(false);
    const db = seed([[C1, "act_1"], [C1, "act_2"], [C2, "act_3"]]);
    (db as any).from = () => { throw new Error("must not read"); };
    expect(await checkAccountLimit(db, T, "act_new")).toEqual({ ok: true });
  });
  it("only the exact value 1 turns enforcement on", () => {
    for (const v of ["true", "yes", "0", "", " 1"]) { process.env.PLAN_ENFORCEMENT = v; expect(planEnforced(), v).toBe(false); }
    process.env.PLAN_ENFORCEMENT = "1";
    expect(planEnforced()).toBe(true);
  });
  it("on: blocks the account that would exceed the plan with an upgrade message", async () => {
    process.env.PLAN_ENFORCEMENT = "1";
    const r = await checkAccountLimit(seed([[C1, "act_1"]]), T, "act_2");       // starter allows 1
    expect(r).toMatchObject({ ok: false, status: 409 });
    expect((r as { error: string }).error).toMatch(/Starter plan allows 1 ad account/);
    expect((r as { error: string }).error).toMatch(/upgrade/i);
  });
  it("on: allows adding up to the limit and respects a bigger plan", async () => {
    process.env.PLAN_ENFORCEMENT = "1";
    expect(await checkAccountLimit(seed(), T, "act_1")).toEqual({ ok: true });
    const growth = seed([[C1, "act_1"], [C1, "act_2"]], { plan: "growth", status: "active" });
    expect(await checkAccountLimit(growth, T, "act_3")).toEqual({ ok: true });
    growth.rows("client_accounts").push({ client_id: C2, platform: "meta", external_id: "act_3" });
    expect((await checkAccountLimit(growth, T, "act_4")).ok).toBe(false);
  });
  it("on: an account the tenant already uses on another client does not count again", async () => {
    process.env.PLAN_ENFORCEMENT = "1";
    expect(await checkAccountLimit(seed([[C1, "act_1"]]), T, "act_1")).toEqual({ ok: true });
  });
  it("on: other tenants' accounts never count against this tenant", async () => {
    process.env.PLAN_ENFORCEMENT = "1";
    expect(await checkAccountLimit(seed([[C3, "act_9"]]), T, "act_1")).toEqual({ ok: true });
  });
  it("on: a cancelled subscription blocks adding accounts", async () => {
    process.env.PLAN_ENFORCEMENT = "1";
    const r = await checkAccountLimit(seed([], { plan: "agency", status: "cancelled" }), T, "act_1");
    expect(r).toMatchObject({ ok: false, status: 409 });
    expect((r as { error: string }).error).toMatch(/cancelled/i);
  });
  it("on: if usage cannot be read the answer is a safe refusal, not a silent allow", async () => {
    process.env.PLAN_ENFORCEMENT = "1";
    const db = seed();
    (db as any).from = () => { throw new Error("db down"); };
    expect(await checkAccountLimit(db, T, "act_1")).toMatchObject({ ok: false, status: 503 });
  });
});
