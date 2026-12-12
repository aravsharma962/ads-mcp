import { describe, it, expect, vi, beforeEach } from "vitest";
import { seedDb, req, params, UA_MEMBER, UA_OWNER, TA, CA } from "@/test/harness";
import type { FakeDb } from "@/test/fakeDb";

const state = vi.hoisted(() => ({ db: null as any, user: null as string | null }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => state.db.session(state.user) }));

import { PUT } from "./clients/[clientId]/targets/route";

const IDS = { manager: "aaaaaaaa-0000-4000-8000-0000000000c1", analyst: "aaaaaaaa-0000-4000-8000-0000000000c2", creative_editor: "aaaaaaaa-0000-4000-8000-0000000000c3" } as const;
let db: FakeDb;
const put = () => PUT(req(`/api/clients/${CA}/targets`, { method: "PUT", body: { targets: { cpc: { min: null, max: 15 } } } }), params({ clientId: CA }));
beforeEach(() => {
  db = seedDb();
  for (const [role, id] of Object.entries(IDS)) db.rows("memberships").push({ user_id: id, tenant_id: TA, role });
  state.db = db;
});

describe("PUT targets by role", () => {
  it.each([["owner", UA_OWNER], ["member", UA_MEMBER], ["manager", IDS.manager]])("%s may save", async (_r, id) => {
    state.user = id;
    expect((await put()).status).toBe(200);
  });
  it.each([["analyst", IDS.analyst], ["creative_editor", IDS.creative_editor]])("%s is read only and nothing is written", async (_r, id) => {
    state.user = id;
    const before = JSON.stringify(db.rows("targets"));
    expect((await put()).status).toBe(403);
    expect(JSON.stringify(db.rows("targets"))).toBe(before);
  });
});
