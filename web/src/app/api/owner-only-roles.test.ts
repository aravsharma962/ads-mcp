import { describe, it, expect, vi, beforeEach } from "vitest";
import { seedDb, req, params, UA_OWNER, TA, CA } from "@/test/harness";
import type { FakeDb } from "@/test/fakeDb";

// Regression guard: the new roles (manager, analyst, creative_editor) must NOT gain any owner-only power.
const state = vi.hoisted(() => ({ db: null as any, user: null as string | null, svcCalls: 0, hubCalls: 0 }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => state.db.session(state.user) }));
vi.mock("@/lib/supabase/service", () => ({
  createServiceClient: () => { state.svcCalls++; return { from: (t: string) => state.db.from(t), auth: { admin: { listUsers: async () => ({ data: { users: [] }, error: null }), inviteUserByEmail: async () => ({ data: { user: { id: "x" } }, error: null }) } } }; },
}));
vi.mock("@/lib/hub", () => {
  class HubError extends Error { status: number; constructor(s: number, m: string) { super(m); this.status = s; } }
  return { HubError, callTool: async () => { state.hubCalls++; return {}; } };
});

import { POST as clientsPost } from "./clients/route";
import { PATCH as clientPatch } from "./clients/[clientId]/route";
import { POST as applyPost } from "./clients/[clientId]/apply/route";
import { PUT as rulesPut } from "./clients/[clientId]/rules/route";
import { POST as audiencesPost } from "./clients/[clientId]/audiences/route";
import { POST as decisionsPost } from "./clients/[clientId]/decisions/route";
import { POST as approvePost } from "./clients/[clientId]/decisions/[id]/approve/route";
import { POST as rejectPost } from "./clients/[clientId]/decisions/[id]/reject/route";
import { POST as executePost } from "./clients/[clientId]/decisions/[id]/execute/route";
import { POST as sitePost, PUT as sitePut } from "./clients/[clientId]/site/route";
import { POST as accountsPost, DELETE as accountsDelete } from "./clients/[clientId]/accounts/route";
import { POST as launchPost } from "./clients/[clientId]/launch/route";
import { PUT as autopilotPut } from "./clients/[clientId]/autopilot/route";
import { POST as invitePost } from "./team/invite/route";
import { PATCH as memberPatch } from "./team/members/[userId]/route";

const DEC = "dec00000-0000-4000-8000-000000000001";
const ROLES = [["manager", "aaaaaaaa-0000-4000-8000-0000000000c1"], ["analyst", "aaaaaaaa-0000-4000-8000-0000000000c2"], ["creative_editor", "aaaaaaaa-0000-4000-8000-0000000000c3"]] as const;
let db: FakeDb;
beforeEach(() => {
  db = seedDb();
  for (const [role, id] of ROLES) db.rows("memberships").push({ user_id: id, tenant_id: TA, role });
  state.db = db; state.svcCalls = 0; state.hubCalls = 0;
});

const c = { clientId: CA };
const call = (fn: (r: Request, ctx: any) => Promise<Response>, method: string, p: Record<string, string>, body: unknown = {}) => () => fn(req("/api/x", { method, body }), params(p));
const CASES: [string, () => Promise<Response>][] = [
  ["POST /clients", () => clientsPost(req("/api/clients", { method: "POST", body: { name: "N", currency: "INR", timezone: "Asia/Kolkata" } }))],
  ["PATCH /clients/:id", call(clientPatch, "PATCH", c, { business_type: "lead_gen" })],
  ["POST apply", call(applyPost, "POST", c, { ad_id: "a1", action: "pause" })],
  ["PUT rules", call(rulesPut, "PUT", c, { frequency_max: 2 })],
  ["POST audiences", call(audiencesPost, "POST", c, {})],
  ["POST decisions", call(decisionsPost, "POST", c, { ad_id: "a1", kind: "pause" })],
  ["POST approve", call(approvePost, "POST", { ...c, id: DEC })],
  ["POST reject", call(rejectPost, "POST", { ...c, id: DEC })],
  ["POST execute", call(executePost, "POST", { ...c, id: DEC })],
  ["POST site", call(sitePost, "POST", c, {})],
  ["PUT site", call(sitePut, "PUT", c, {})],
  ["POST accounts", call(accountsPost, "POST", c, { external_id: "act_1" })],
  ["DELETE accounts", call(accountsDelete, "DELETE", c, { external_id: "act_111" })],
  ["POST launch", call(launchPost, "POST", c, {})],
  ["PUT autopilot", call(autopilotPut, "PUT", c, { mode: "dry_run", max_pauses_per_run: 1, max_pauses_per_day: 1 })],
  ["POST team/invite", () => invitePost(req("/api/team/invite", { method: "POST", body: { email: "x@y.com", role: "manager" } }))],
  ["PATCH team/members", call(memberPatch, "PATCH", { userId: "aaaaaaaa-0000-4000-8000-000000000002" }, { role: "manager" })],
];

describe("owner-only routes stay owner-only for every new role", () => {
  for (const [role, userId] of ROLES) {
    for (const [name, run] of CASES) {
      it(`${role}: ${name} is 403 and changes nothing`, async () => {
        state.user = userId;
        const before = JSON.stringify(Object.fromEntries(Object.entries(db.tables).filter(([, v]) => v.length)));
        const res = await run();
        expect(res.status).toBe(403);
        expect(state.hubCalls).toBe(0);
        const after = JSON.stringify(Object.fromEntries(Object.entries(db.tables).filter(([, v]) => v.length)));
        expect(after).toBe(before);
      });
    }
  }
  it("the same calls are not blanket-refused for the owner (sanity: the check is the role, not the setup)", async () => {
    state.user = UA_OWNER;
    const res = await call(rulesPut, "PUT", c, { frequency_max: 2 })();
    expect(res.status).not.toBe(403);
  });
});
