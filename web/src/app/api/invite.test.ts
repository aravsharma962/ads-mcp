import { describe, it, expect, vi, beforeEach } from "vitest";
import { seedDb, req, UA_OWNER, UA_MEMBER, UB_OWNER, TA, TB } from "@/test/harness";
import type { FakeDb } from "@/test/fakeDb";

const state = vi.hoisted(() => ({ db: null as any, user: null as string | null, authUsers: [] as { id: string; email: string }[], invited: [] as string[] }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => state.db.session(state.user) }));
vi.mock("@/lib/supabase/service", () => ({
  createServiceClient: () => ({
    from: (t: string) => state.db.from(t),
    auth: {
      admin: {
        listUsers: async ({ page = 1, perPage = 50 }: { page?: number; perPage?: number } = {}) => ({
          data: { users: state.authUsers.slice((page - 1) * perPage, page * perPage) }, error: null,
        }),
        inviteUserByEmail: async (email: string) => {
          state.invited.push(email);
          const u = { id: `dddddddd-0000-4000-8000-${String(state.authUsers.length + 1).padStart(12, "0")}`, email };
          state.authUsers.push(u);
          return { data: { user: u }, error: null };
        },
      },
    },
  }),
}));

import { POST } from "./team/invite/route";

let db: FakeDb;
beforeEach(() => {
  db = seedDb();
  state.db = db;
  state.user = UA_OWNER;
  state.authUsers = [
    { id: UB_OWNER, email: "b-owner@agency-b.com" },
    { id: UA_OWNER, email: "a-owner@agency-a.com" },
  ];
  state.invited = [];
  process.env.APP_URL = "https://app.example";
});
const invite = (body: unknown) => POST(req("/api/team/invite", { method: "POST", body }));

describe("POST /api/team/invite", () => {
  it("member cannot invite: 403", async () => {
    state.user = UA_MEMBER;
    expect((await invite({ email: "new@x.com" })).status).toBe(403);
    expect(state.invited).toEqual([]);
  });
  it("signed out: 401", async () => {
    state.user = null;
    expect((await invite({ email: "new@x.com" })).status).toBe(401);
  });
  it("owner invite creates a member membership for the owner's tenant, ignoring body tenant id and role", async () => {
    const res = await invite({ email: "New@X.com", tenant_id: TB, role: "owner" });
    expect(res.status).toBe(201);
    expect(state.invited).toEqual(["new@x.com"]);
    const m = db.rows("memberships").filter((r) => r.user_id.startsWith("dddddddd"));
    expect(m).toHaveLength(1);
    expect(m[0]).toMatchObject({ tenant_id: TA, role: "member" });
    expect(db.rows("memberships").some((r) => r.tenant_id === TB && r.user_id.startsWith("dddddddd"))).toBe(false);
  });
  it("email that belongs to another agency: the SAME answer as a new email, nothing granted, nothing sent", async () => {
    const before = db.rows("memberships").length;
    const fresh = await invite({ email: "brand-new@x.com" });
    const freshBody = await fresh.json();
    state.invited = [];
    const membershipsAfterFresh = db.rows("memberships").length;
    const res = await invite({ email: "b-owner@agency-b.com" });
    expect(res.status).toBe(fresh.status);
    expect(await res.json()).toEqual({ ...freshBody, email: "b-owner@agency-b.com" });
    expect(db.rows("memberships")).toHaveLength(membershipsAfterFresh);   // nothing added for the existing user
    expect(db.rows("memberships").some((r) => r.user_id === UB_OWNER && r.tenant_id === TA)).toBe(false);
    expect(state.invited).toEqual([]);
    expect(membershipsAfterFresh).toBe(before + 1);
  });
  it("email already in THIS agency: a clear 409 for the owner", async () => {
    const before = db.rows("memberships").length;
    const res = await invite({ email: "a-owner@agency-a.com" });
    expect(res.status).toBe(409);
    expect((await res.json()).error).toBe("This person is already on your team.");
    expect(db.rows("memberships")).toHaveLength(before);
    expect(state.invited).toEqual([]);
  });
  it("existing auth user without membership is NOT attached and gets the same neutral answer", async () => {
    state.authUsers.push({ id: "eeeeeeee-0000-4000-8000-000000000001", email: "free@x.com" });
    const before = db.rows("memberships").length;
    const res = await invite({ email: "free@x.com" });
    expect(res.status).toBe(201);
    expect(await res.json()).toEqual({ ok: true, email: "free@x.com" });
    expect(state.invited).toEqual([]);
    expect(db.rows("memberships")).toHaveLength(before);
  });
  it("invalid email: 400", async () => {
    expect((await invite({ email: "nope" })).status).toBe(400);
    expect((await invite({})).status).toBe(400);
  });
  it("finds existing users on later pages", async () => {
    for (let i = 0; i < 120; i++) state.authUsers.push({ id: `ffffffff-0000-4000-8000-${String(i).padStart(12, "0")}`, email: `u${i}@x.com` });
    db.rows("memberships").push({ user_id: "ffffffff-0000-4000-8000-000000000119", tenant_id: TB, role: "member" });
    const before = db.rows("memberships").length;
    const res = await invite({ email: "u119@x.com" });
    expect(res.status).toBe(201);   // belongs to another agency: neutral answer, nothing granted
    expect(db.rows("memberships")).toHaveLength(before);
    expect(state.invited).toEqual([]);
  });
  it("existing and new emails cannot be told apart by status or body shape", async () => {
    state.authUsers.push({ id: "eeeeeeee-0000-4000-8000-000000000002", email: "exists@x.com" });
    const a = await invite({ email: "exists@x.com" });
    const b = await invite({ email: "nobody@x.com" });
    expect(a.status).toBe(b.status);
    expect(Object.keys(await a.json()).sort()).toEqual(Object.keys(await b.json()).sort());
  });
  it("20 invitations per hour per agency, then 429 and nothing more is sent", async () => {
    vi.resetModules();
    const { POST: fresh } = await import("./team/invite/route");
    const go = (email: string) => fresh(req("/api/team/invite", { method: "POST", body: { email } }));
    for (let i = 0; i < 20; i++) expect((await go(`p${i}@x.com`)).status).toBe(201);
    const invitedBefore = state.invited.length;
    const over = await go("one-too-many@x.com");
    expect(over.status).toBe(429);
    expect((await over.json()).error).toMatch(/too many/i);
    expect(state.invited).toHaveLength(invitedBefore);
  });
  it("the limit is per agency: another agency is not blocked", async () => {
    vi.resetModules();
    const { POST: fresh } = await import("./team/invite/route");
    for (let i = 0; i < 20; i++) await fresh(req("/api/team/invite", { method: "POST", body: { email: `q${i}@x.com` } }));
    expect((await fresh(req("/api/team/invite", { method: "POST", body: { email: "q-over@x.com" } }))).status).toBe(429);
    state.user = UB_OWNER;
    expect((await fresh(req("/api/team/invite", { method: "POST", body: { email: "b-new@x.com" } }))).status).toBe(201);
  });
});
