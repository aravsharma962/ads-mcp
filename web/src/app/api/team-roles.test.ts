import { describe, it, expect, vi, beforeEach } from "vitest";
import { seedDb, req, params, UA_OWNER, UA_MEMBER, UB_OWNER, TA, TB } from "@/test/harness";
import type { FakeDb } from "@/test/fakeDb";

const state = vi.hoisted(() => ({ db: null as any, user: null as string | null, authUsers: [] as { id: string; email: string }[] }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => state.db.session(state.user) }));
vi.mock("@/lib/supabase/service", () => ({
  createServiceClient: () => ({
    from: (t: string) => state.db.from(t),
    auth: {
      admin: {
        listUsers: async () => ({ data: { users: state.authUsers }, error: null }),
        inviteUserByEmail: async (email: string) => {
          const u = { id: `dddddddd-0000-4000-8000-${String(state.authUsers.length + 1).padStart(12, "0")}`, email };
          state.authUsers.push(u);
          return { data: { user: u }, error: null };
        },
      },
    },
  }),
}));

import { POST as invitePost } from "./team/invite/route";
import { PATCH } from "./team/members/[userId]/route";

const UA_OWNER2 = "aaaaaaaa-0000-4000-8000-0000000000b1";
const UA_MANAGER = "aaaaaaaa-0000-4000-8000-0000000000a1";
let db: FakeDb;
beforeEach(() => {
  db = seedDb();
  db.rows("memberships").push({ user_id: UA_OWNER2, tenant_id: TA, role: "owner" }, { user_id: UA_MANAGER, tenant_id: TA, role: "manager" });
  state.db = db;
  state.user = UA_OWNER;
  state.authUsers = [{ id: UA_OWNER, email: "a-owner@agency-a.com" }];
});
const roleOf = (id: string) => db.rows("memberships").find((m) => m.user_id === id)?.role;

describe("POST /api/team/invite with a role", () => {
  const invite = (body: unknown) => invitePost(req("/api/team/invite", { method: "POST", body }));
  it.each(["manager", "analyst", "creative_editor", "member"])("owner can invite as %s", async (role) => {
    expect((await invite({ email: "new@x.com", role })).status).toBe(201);
    expect(db.rows("memberships").find((m) => m.user_id.startsWith("dddddddd"))).toMatchObject({ tenant_id: TA, role });
  });
  it("no role means member, as before", async () => {
    await invite({ email: "new@x.com" });
    expect(db.rows("memberships").find((m) => m.user_id.startsWith("dddddddd"))?.role).toBe("member");
  });
  it.each(["owner", "admin", "OWNER", "", 5, null])("a role that cannot be assigned (%j) falls back to the least powerful role", async (role) => {
    expect((await invite({ email: "new@x.com", role })).status).toBe(201);
    expect(db.rows("memberships").find((m) => m.user_id.startsWith("dddddddd"))?.role).toBe("member");
  });
  it("a manager cannot invite anyone", async () => {
    state.user = UA_MANAGER;
    expect((await invite({ email: "new@x.com", role: "manager" })).status).toBe(403);
  });
});

describe("PATCH /api/team/members/:userId", () => {
  const patch = (userId: string, body: unknown) => PATCH(req(`/api/team/members/${userId}`, { method: "PATCH", body }), params({ userId }));
  it("401 signed out", async () => {
    state.user = null;
    expect((await patch(UA_MEMBER, { role: "manager" })).status).toBe(401);
  });
  it.each([[UA_MEMBER], [UA_MANAGER]])("403 when the caller is %s (not an owner); nothing changes", async (caller) => {
    state.user = caller;
    expect((await patch(UA_MEMBER, { role: "analyst" })).status).toBe(403);
    expect(roleOf(UA_MEMBER)).toBe("member");
  });
  it("cross-origin requests are refused", async () => {
    const r = new Request("http://localhost/x", { method: "PATCH", headers: { "content-type": "application/json", origin: "https://evil.example" }, body: JSON.stringify({ role: "analyst" }) });
    expect((await PATCH(r, params({ userId: UA_MEMBER }))).status).toBe(403);
    expect(roleOf(UA_MEMBER)).toBe("member");
  });
  it.each(["manager", "analyst", "creative_editor", "member"])("owner changes a teammate to %s", async (role) => {
    const res = await patch(UA_MANAGER, { role });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, user_id: UA_MANAGER, role });
    expect(roleOf(UA_MANAGER)).toBe(role);
  });
  it("owner cannot be assigned through this route", async () => {
    const res = await patch(UA_MEMBER, { role: "owner" });
    expect(res.status).toBe(400);
    expect(roleOf(UA_MEMBER)).toBe("member");
  });
  it.each([{ role: "admin" }, { role: "" }, { role: 1 }, {}, null, "manager", { role: "manager", tenant_id: TB }])("rejects bad body %j", async (body) => {
    expect((await patch(UA_MEMBER, body)).status).toBe(400);
    expect(roleOf(UA_MEMBER)).toBe("member");
  });
  it("cannot change your own role", async () => {
    const res = await patch(UA_OWNER, { role: "member" });
    expect(res.status).toBe(400);
    expect(roleOf(UA_OWNER)).toBe("owner");
  });
  it("another agency's user is a 404 and stays untouched", async () => {
    const res = await patch(UB_OWNER, { role: "member" });
    expect(res.status).toBe(404);
    expect(roleOf(UB_OWNER)).toBe("owner");
  });
  it("an unknown or malformed user id is a 404", async () => {
    expect((await patch("not-a-uuid", { role: "member" })).status).toBe(404);
    expect((await patch("cccccccc-0000-4000-8000-000000000099", { role: "member" })).status).toBe(404);
  });
  it("demoting a second owner is allowed while another owner remains", async () => {
    expect((await patch(UA_OWNER2, { role: "manager" })).status).toBe(200);
    expect(roleOf(UA_OWNER2)).toBe("manager");
    expect(roleOf(UA_OWNER)).toBe("owner");
  });
  it("the same role again is a harmless 200", async () => {
    expect((await patch(UA_MEMBER, { role: "member" })).status).toBe(200);
  });
  it("never leaves the agency without an owner, even if the other owner is demoted at the same moment", async () => {
    const orig = db.from.bind(db);
    (db as any).from = (t: string) => {
      const q: any = orig(t);
      if (t === "memberships") {
        const update = q.update.bind(q);
        q.update = (p: unknown) => {
          const r = update(p);
          db.rows("memberships").find((m) => m.user_id === UA_OWNER)!.role = "member";   // the caller is demoted by someone else in parallel
          return r;
        };
      }
      return q;
    };
    const res = await patch(UA_OWNER2, { role: "analyst" });
    expect(res.status).toBe(409);
    expect(roleOf(UA_OWNER2)).toBe("owner");   // put back
  });
  it("the database's own last-owner refusal is a plain 409", async () => {
    const orig = db.from.bind(db);
    (db as any).from = (t: string) => {
      const q: any = orig(t);
      if (t === "memberships") q.update = () => { const r: any = { eq: () => r, then: (f: any) => Promise.resolve({ data: null, error: { code: "P0001", message: "last owner: the agency must keep at least one owner" } }).then(f) }; return r; };
      return q;
    };
    const res = await patch(UA_OWNER2, { role: "analyst" });
    expect(res.status).toBe(409);
    expect((await res.json()).error).toBe("The agency must keep at least one owner.");
  });
  it("a database failure is a plain 500 without detail", async () => {
    const orig = db.from.bind(db);
    (db as any).from = (t: string) => { if (t === "memberships") { const q: any = orig(t); const u = q.update.bind(q); q.update = () => { const r: any = u({}); return { eq: () => ({ eq: () => Promise.resolve({ data: null, error: { message: "pg secret detail" } }) }) }; }; return q; } return orig(t); };
    const res = await patch(UA_MEMBER, { role: "analyst" });
    expect(res.status).toBe(500);
    expect(JSON.stringify(await res.json())).not.toContain("secret");
  });
});
