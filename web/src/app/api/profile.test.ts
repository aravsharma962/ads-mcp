import { describe, it, expect, vi, beforeEach } from "vitest";
import { seedDb, req, params, UA_OWNER, UA_MEMBER, UB_OWNER, TA, TB, CA, CB } from "@/test/harness";
import type { FakeDb } from "@/test/fakeDb";

const state = vi.hoisted(() => ({ db: null as any, user: null as string | null }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => state.db.session(state.user) }));
vi.mock("@/lib/supabase/service", () => ({ createServiceClient: () => state.db }));

import { GET, PUT } from "./clients/[clientId]/profile/route";

const UA_MANAGER = "aaaaaaaa-0000-4000-8000-0000000000a1";
const UA_ANALYST = "aaaaaaaa-0000-4000-8000-0000000000a2";
const UA_CREATIVE = "aaaaaaaa-0000-4000-8000-0000000000a3";
let db: FakeDb;
beforeEach(() => {
  db = seedDb();
  db.rows("memberships").push(
    { user_id: UA_MANAGER, tenant_id: TA, role: "manager" },
    { user_id: UA_ANALYST, tenant_id: TA, role: "analyst" },
    { user_id: UA_CREATIVE, tenant_id: TA, role: "creative_editor" },
  );
  state.db = db;
  state.user = UA_OWNER;
});
const get = (id = CA) => GET(req(`/api/clients/${id}/profile`), params({ clientId: id }));
const put = (body: unknown, id = CA) => PUT(req(`/api/clients/${id}/profile`, { method: "PUT", body }), params({ clientId: id }));
const good = { objective: "Get 100 qualified leads a month", monthly_budget: 60000, margin_pct: 30 };

describe("GET profile", () => {
  it("401 signed out, 404 for another agency's client", async () => {
    state.user = null;
    expect((await get()).status).toBe(401);
    state.user = UA_OWNER;
    expect((await get(CB)).status).toBe(404);
    expect((await get("not-a-uuid")).status).toBe(404);
  });
  it("empty client: no profile, empty history, checklist, can_edit true for the owner, default currency", async () => {
    const body = await (await get()).json();
    expect(body).toMatchObject({ profile: null, history: [], can_edit: true, default_currency: "INR" });
    expect(body.checklist.total).toBe(5);
    expect(body.checklist.items.find((i: any) => i.id === "ad_account").done).toBe(true);   // seed has an account for CA
  });
  it.each([[UA_MEMBER, false], [UA_ANALYST, false], [UA_CREATIVE, false], [UA_MANAGER, true], [UA_OWNER, true]])("can_edit for %s is %s", async (user, can) => {
    state.user = user;
    const res = await get();
    expect(res.status).toBe(200);
    expect((await res.json()).can_edit).toBe(can);
  });
  it("returns the latest version and history, never another client's or agency's profile", async () => {
    state.user = UA_OWNER;
    await put({ ...good, objective: "First goal here" });
    await put({ ...good, objective: "Second goal here" });
    db.rows("business_profiles").push({ id: "z", tenant_id: TB, client_id: CB, version: 1, objective: "Secret of B", currency: "INR", created_at: "2026-01-01" });
    const body = await (await get()).json();
    expect(body.profile.objective).toBe("Second goal here");
    expect(body.history.map((h: any) => h.version)).toEqual([2, 1]);
    expect(JSON.stringify(body)).not.toContain("Secret of B");
  });
  it("a read failure is a plain 500 with no internal detail", async () => {
    state.db = { ...db, session: () => db.session(UA_OWNER), from: () => { throw new Error("secret internal detail"); } };
    const res = await get();
    expect(res.status).toBe(500);
    expect(JSON.stringify(await res.json())).not.toContain("secret");
  });
});

describe("PUT profile", () => {
  it("401 signed out, 404 other agency's client", async () => {
    state.user = null;
    expect((await put(good)).status).toBe(401);
    state.user = UA_OWNER;
    expect((await put(good, CB)).status).toBe(404);
    expect(db.rows("business_profiles")).toHaveLength(0);
  });
  it.each([[UA_MEMBER], [UA_ANALYST], [UA_CREATIVE]])("403 for %s and nothing is written", async (user) => {
    state.user = user;
    expect((await put(good)).status).toBe(403);
    expect(db.rows("business_profiles")).toHaveLength(0);
  });
  it.each([[UA_OWNER], [UA_MANAGER]])("%s may save: 201 with version 1 and the author recorded", async (user) => {
    state.user = user;
    const res = await put(good);
    expect(res.status).toBe(201);
    const body = await res.json();
    expect(body.created).toBe(true);
    expect(body.profile).toMatchObject({ version: 1, tenant_id: TA, client_id: CA, created_by: user, currency: "INR", margin_pct: 30 });
  });
  it("the cross-origin check runs first", async () => {
    const r = new Request("http://localhost/x", { method: "PUT", headers: { "content-type": "application/json", origin: "https://evil.example" }, body: JSON.stringify(good) });
    expect((await PUT(r, params({ clientId: CA }))).status).toBe(403);
    expect(db.rows("business_profiles")).toHaveLength(0);
  });
  it("saving again: a change makes version 2, an identical save is 200 and creates nothing", async () => {
    await put(good);
    expect((await put({ ...good, margin_pct: 35 })).status).toBe(201);
    const same = await put({ ...good, margin_pct: 35 });
    expect(same.status).toBe(200);
    expect((await same.json()).created).toBe(false);
    expect(db.rows("business_profiles").map((r) => r.version)).toEqual([1, 2]);
    expect(db.rows("business_profiles")[0].margin_pct).toBe(30);   // old version unchanged
  });
  it("400 with field messages for bad input, and nothing is written", async () => {
    const res = await put({ objective: "ab", margin_pct: 500 });
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.fields.objective).toMatch(/at least 3/);
    expect(body.fields.margin_pct).toBeTruthy();
    expect(db.rows("business_profiles")).toHaveLength(0);
  });
  it("400 for a body that is not JSON or not an object", async () => {
    const bad = new Request("http://localhost/x", { method: "PUT", headers: { "content-type": "application/json", origin: "http://localhost" }, body: "{oops" });
    expect((await PUT(bad, params({ clientId: CA }))).status).toBe(400);
    expect((await put([1, 2])).status).toBe(400);
    expect((await put(null)).status).toBe(400);
  });
  it("tenant_id, client_id, version and created_by in the body are refused, not trusted", async () => {
    for (const extra of [{ tenant_id: TB }, { client_id: CB }, { version: 9 }, { created_by: UB_OWNER }]) {
      expect((await put({ ...good, ...extra })).status).toBe(400);
    }
    expect(db.rows("business_profiles")).toHaveLength(0);
  });
  it("approval owner must belong to this agency", async () => {
    expect((await put({ ...good, approval_owner: UB_OWNER })).status).toBe(400);
    expect((await put({ ...good, approval_owner: UA_MEMBER })).status).toBe(201);
  });
  it("an explicit currency wins over the client's default", async () => {
    const body = await (await put({ ...good, currency: "usd" })).json();
    expect(body.profile.currency).toBe("USD");
  });
  it("a database failure is a plain 500", async () => {
    db.hooks.business_profiles = () => ({ message: "pg internal detail", code: "XX000" });
    const res = await put(good);
    expect(res.status).toBe(500);
    expect(JSON.stringify(await res.json())).not.toContain("pg internal");
  });
  it("a collision that does not clear is 409", async () => {
    db.hooks.business_profiles = () => ({ message: "dup", code: "23505" });
    expect((await put(good)).status).toBe(409);
  });
});
