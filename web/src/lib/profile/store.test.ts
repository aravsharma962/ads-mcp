import { describe, it, expect, beforeEach } from "vitest";
import { FakeDb } from "@/test/fakeDb";
import { ProfileInput, type ProfileInput as In } from "./types";
import { getLatestProfile, getProfileHistory, saveProfile } from "./store";

const T1 = "11111111-1111-4111-8111-111111111111";
const T2 = "22222222-2222-4222-8222-222222222222";
const C1 = "ca000000-0000-4000-8000-000000000001";
const C2 = "cb000000-0000-4000-8000-000000000001";
const U = "aaaaaaaa-0000-4000-8000-000000000001";
const parse = (o: Record<string, unknown>): In => ProfileInput.parse({ objective: "Get qualified leads", ...o });

let db: FakeDb;
beforeEach(() => { db = new FakeDb(); });
const save = (input: In, o: { tenantId?: string; clientId?: string } = {}) =>
  saveProfile(db as never, { tenantId: o.tenantId ?? T1, clientId: o.clientId ?? C1, userId: U, defaultCurrency: "INR", input });

describe("ProfileInput", () => {
  it("fills defaults and normalizes empties to null", () => {
    const p = parse({ tone: "   ", exclusions: "", monthly_budget: null });
    expect(p).toMatchObject({ kpi_target: {}, offers: [], tone: null, exclusions: null, monthly_budget: null, margin_pct: null, capacity_per_month: null, approval_owner: null });
    expect(p.currency).toBeUndefined();
  });
  it("trims, uppercases currency, strips control characters", () => {
    const p = parse({ objective: "  Grow\u0000 sales  ", currency: " inr ", tone: "calm\u0007 voice" });
    expect(p.objective).toBe("Grow sales");
    expect(p.currency).toBe("INR");
    expect(p.tone).toBe("calm voice");
  });
  it.each([
    [{ objective: "ab" }], [{ objective: "x".repeat(501) }], [{ currency: "RUPEE" }], [{ margin_pct: 101 }], [{ margin_pct: -1 }],
    [{ monthly_budget: -5 }], [{ capacity_per_month: 1.5 }], [{ approval_owner: "not-a-uuid" }], [{ extra: 1 }],
    [{ offers: Array.from({ length: 21 }, () => ({ name: "o" })) }], [{ offers: [{ name: "" }] }], [{ kpi_target: { cpl_max: 0 } }], [{ kpi_target: { bogus: 1 } }],
    [{ margin_pct: Number.NaN }], [{ monthly_budget: Number.POSITIVE_INFINITY }], [{ tone: "x".repeat(501) }],
  ])("rejects %j", (bad) => {
    expect(ProfileInput.safeParse({ objective: "Get qualified leads", ...bad }).success).toBe(false);
  });
  it("accepts unicode (Hindi) text", () => {
    expect(parse({ objective: "अधिक लीड्स चाहिए", tone: "दोस्ताना" }).tone).toBe("दोस्ताना");
  });
});

describe("saveProfile", () => {
  it("first save is version 1 with tenant, client, author and the client's currency as default", async () => {
    const r = await save(parse({ monthly_budget: 50000, offers: [{ name: "Free audit" }] }));
    expect(r).toMatchObject({ ok: true, created: true });
    if (!r.ok) return;
    expect(r.profile).toMatchObject({ version: 1, tenant_id: T1, client_id: C1, created_by: U, currency: "INR", monthly_budget: 50000 });
    expect(r.profile.offers).toEqual([{ name: "Free audit", description: null, price: null }]);
  });
  it("a change appends version 2 and leaves version 1 untouched", async () => {
    await save(parse({ objective: "First goal here" }));
    const r = await save(parse({ objective: "Second goal here" }));
    expect(r).toMatchObject({ ok: true, created: true });
    const rows = db.rows("business_profiles");
    expect(rows.map((x) => [x.version, x.objective])).toEqual([[1, "First goal here"], [2, "Second goal here"]]);
  });
  it("saving the same content again creates nothing (double submit)", async () => {
    await save(parse({ monthly_budget: 100 }));
    const r = await save(parse({ monthly_budget: 100 }));
    expect(r).toMatchObject({ ok: true, created: false });
    expect(db.rows("business_profiles")).toHaveLength(1);
  });
  it("versions are per client and per tenant", async () => {
    await save(parse({}));
    await save(parse({}), { tenantId: T2, clientId: C2 });
    expect(db.rows("business_profiles").map((r) => [r.client_id, r.version])).toEqual([[C1, 1], [C2, 1]]);
  });
  it("retries when another save took the same version in the meantime", async () => {
    await save(parse({ objective: "First goal here" }));
    let fired = false;
    db.hooks.business_profiles = (row, rows) => {
      if (!fired) {
        fired = true;
        rows.push({ id: "x", tenant_id: T1, client_id: C1, version: row.version, objective: "Other writer", currency: "INR", created_at: "2026-01-01" });
        return { message: "duplicate key", code: "23505" };
      }
      return null;
    };
    const r = await save(parse({ objective: "Third goal here" }));
    expect(r).toMatchObject({ ok: true, created: true });
    expect(db.rows("business_profiles").map((x) => [x.version, x.objective])).toEqual([[1, "First goal here"], [2, "Other writer"], [3, "Third goal here"]]);
  });
  it("gives up with a clear message when it keeps colliding", async () => {
    db.hooks.business_profiles = () => ({ message: "duplicate key", code: "23505" });
    const r = await save(parse({}));
    expect(r).toEqual({ ok: false, error: "Another change was saved at the same time. Reload the page and try again." });
    expect(db.rows("business_profiles")).toHaveLength(0);
  });
  it("returns a plain failure when the database refuses", async () => {
    db.hooks.business_profiles = () => ({ message: "boom internal detail", code: "XX000" });
    const r = await save(parse({}));
    expect(r).toEqual({ ok: false, error: "Could not save the profile. Try again." });
  });
});

describe("reads", () => {
  it("getLatestProfile returns the highest version of that client only", async () => {
    await save(parse({ objective: "Goal number one" }));
    await save(parse({ objective: "Goal number two" }));
    await save(parse({ objective: "Other client" }), { tenantId: T2, clientId: C2 });
    expect((await getLatestProfile(db as never, T1, C1))?.objective).toBe("Goal number two");
    expect((await getLatestProfile(db as never, T1, C2))).toBeNull();      // right client, wrong tenant
    expect((await getLatestProfile(db as never, T2, C1))).toBeNull();      // right tenant, wrong client
  });
  it("getProfileHistory lists newest first with only summary fields", async () => {
    await save(parse({ objective: "Goal number one" }));
    await save(parse({ objective: "Goal number two" }));
    const h = await getProfileHistory(db as never, T1, C1);
    expect(h.map((x) => x.version)).toEqual([2, 1]);
    expect(Object.keys(h[0]).sort()).toEqual(["created_at", "created_by", "objective", "version"]);
  });
  it("returns null / empty when nothing is saved", async () => {
    expect(await getLatestProfile(db as never, T1, C1)).toBeNull();
    expect(await getProfileHistory(db as never, T1, C1)).toEqual([]);
  });
});
