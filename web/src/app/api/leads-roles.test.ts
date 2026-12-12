import { describe, it, expect, vi, beforeEach } from "vitest";
import { seedDb, req, params, UA_MEMBER, UA_OWNER, TA, CA } from "@/test/harness";
import type { FakeDb } from "@/test/fakeDb";

const state = vi.hoisted(() => ({ db: null as any, user: null as string | null }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => state.db.session(state.user) }));
vi.mock("@/lib/hub", () => {
  class HubError extends Error { status: number; constructor(s: number, m: string) { super(m); this.status = s; } }
  return { HubError, callTool: async () => ({ rows: [] }) };
});

import { PUT } from "./clients/[clientId]/leads/route";

const IDS = { manager: "aaaaaaaa-0000-4000-8000-0000000000c1", analyst: "aaaaaaaa-0000-4000-8000-0000000000c2", creative_editor: "aaaaaaaa-0000-4000-8000-0000000000c3" } as const;
let db: FakeDb;
const put = () => PUT(req(`/api/clients/${CA}/leads`, { method: "PUT", body: { session_id: "L1", status: "won" } }), params({ clientId: CA }));
beforeEach(() => {
  db = seedDb();
  for (const [role, id] of Object.entries(IDS)) db.rows("memberships").push({ user_id: id, tenant_id: TA, role });
  db.rows("events").push({ client_id: CA, session_id: "L1", name: "lead", ad_id: null, url: "https://x.com/", ts: "2026-12-01T10:00:00Z" });
  state.db = db;
});

describe("PUT leads by role", () => {
  it.each([["owner", UA_OWNER], ["member", UA_MEMBER], ["manager", IDS.manager]])("%s may mark a lead", async (_r, id) => {
    state.user = id;
    expect((await put()).status).toBe(200);
    expect(db.rows("lead_marks")).toHaveLength(1);
  });
  it.each([["analyst", IDS.analyst], ["creative_editor", IDS.creative_editor]])("%s is read only: 403 and nothing written", async (_r, id) => {
    state.user = id;
    expect((await put()).status).toBe(403);
    expect(db.rows("lead_marks")).toHaveLength(0);
  });
});
