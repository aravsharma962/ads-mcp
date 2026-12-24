import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { seedDb, req, params, UA_MEMBER, UA_OWNER, CA, CB } from "@/test/harness";
import type { FakeDb } from "@/test/fakeDb";

const state = vi.hoisted(() => ({ db: null as any, user: null as string | null }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => state.db.session(state.user) }));
vi.mock("@/lib/supabase/service", () => ({ createServiceClient: () => state.db }));
const hub = vi.hoisted(() => ({ callTool: vi.fn() }));
vi.mock("@/lib/hub", () => {
  class HubError extends Error { status: number; constructor(status: number, m: string) { super(m); this.status = status; } }
  return { HubError, callTool: hub.callTool };
});

import { POST as propose } from "./clients/[clientId]/recommendations/propose/route";
import { POST as create } from "./clients/[clientId]/decisions/route";
import { POST as approve } from "./clients/[clientId]/decisions/[id]/approve/route";
import { POST as execute } from "./clients/[clientId]/decisions/[id]/execute/route";
import { POST as resolve } from "./clients/[clientId]/decisions/[id]/resolve/route";
import { POST as apply } from "./clients/[clientId]/apply/route";
import { GET as today } from "./clients/[clientId]/today/route";

let db: FakeDb;
const row = (o: Record<string, unknown> = {}) => ({
  id: "a1", name: "Tiring ad", campaign_id: "c1", adset_id: "s1", ad_id: "a1", spend: 4800, impressions: 26000, link_clicks: 300, leads: 10, reach: 12000, frequency: 2.1, ...o,
});
const PREV = row({ link_clicks: 520, leads: 13 });       // clicks fell by 42% and the cost rose by 30%: two warning signs
let recent: unknown[];
let write: any;
const send = (h: any, body: unknown, extra: Record<string, string> = {}, id = CA) => h(req(`/api/clients/${id}/x`, { method: "POST", body }), params({ clientId: id, ...extra }));
const writes = () => hub.callTool.mock.calls.filter((c) => !/insights|performance/.test(c[1]));
const ago = (ms: number) => new Date(Date.now() - ms).toISOString();
const DAY = 86_400_000, MIN = 60_000;
const log = (o: Record<string, unknown>) => db.rows("action_log").push({ id: crypto.randomUUID(), client_id: CA, ad_id: "a1", action: "reduce", level: "adset", object_id: "s1", status: "ok", created_at: ago(DAY), ...o });

beforeEach(() => {
  db = seedDb();
  db.tables.targets = [{ client_id: CA, metric: "cpl", min_value: null, max_value: 400 }];
  db.rows("clients").forEach((c) => (c.business_type = "lead_gen"));
  db.hooks.action_log = (r) => { r.created_at ??= new Date().toISOString(); return null; };
  state.db = db;
  state.user = UA_OWNER;
  process.env.META_WRITES_ENABLED = "1";
  recent = [row()];
  write = vi.fn().mockResolvedValue({ before: { daily_budget: 100_000 }, after: { daily_budget: 80_000 } });
  hub.callTool.mockReset().mockImplementation(async (_t: string, tool: string, args: any) => {
    if (/insights|performance/.test(tool)) return { currency: "INR", rows: Date.parse(args.date_from) > Date.now() - 10 * DAY ? recent : [PREV] };
    return write(tool, args);
  });
});
afterEach(() => { delete process.env.META_WRITES_ENABLED; });

async function approved() {
  const p = await send(propose, { ad_id: "a1", action: "reduce" });
  expect(p.status).toBe(201);
  const d = (await p.json()).decision;
  expect((await send(approve, { payload_hash: d.payload_hash }, { id: d.id })).status).toBe(200);
  return d;
}

describe("budget cut through Approvals", () => {
  it("propose, approve, execute: a fixed 20% cut on the ad set, recorded in the change log", async () => {
    const d = await approved();
    expect(d).toMatchObject({ kind: "reduce", payload: { percent: 20, verdict: "refresh_creative" } });
    expect(writes()).toHaveLength(0);
    const r = await (await send(execute, undefined, { id: d.id })).json();
    expect(r.decision).toMatchObject({ status: "executed", result: { action: "reduce", level: "adset", note: "Ad set budget lowered from INR 1,000 to INR 800 (-20%)." } });
    expect(writes().map((c) => [c[1], c[2]])).toEqual([["meta_lower_budget", { external_id: "act_111", object_id: "s1", level: "adset", percent: 20 }]]);
    expect(db.rows("action_log")).toMatchObject([{ action: "reduce", status: "ok", object_id: "s1", before: { daily_budget: 100_000 } }]);
  });
  it("falls back to the campaign when the budget sits there", async () => {
    write.mockRejectedValueOnce(new Error("budget_not_here: no daily budget")).mockResolvedValueOnce({ before: { daily_budget: 1000 }, after: { daily_budget: 800 } });
    const d = await approved();
    await send(execute, undefined, { id: d.id });
    expect(writes().map((c) => c[2].object_id)).toEqual(["s1", "c1"]);
    expect(db.rows("action_log")).toHaveLength(1);
  });
  it("is blocked, not failed, when the hub says the minimum is reached", async () => {
    write.mockRejectedValue(new Error("unchanged: this budget is already close to the smallest one allowed, so it was not lowered."));
    const d = await approved();
    const r = await (await send(execute, undefined, { id: d.id })).json();
    expect(r.decision).toMatchObject({ status: "blocked", error: "this budget is already close to the smallest one allowed, so it was not lowered." });
  });
  it("only once in 3 days, and a raise counts too, on any ad of the ad set", async () => {
    for (const o of [{}, { action: "scale" }, { ad_id: "other" }, { status: "unknown" }, { object_id: "c1", level: "campaign" }]) {
      db.tables.action_log = []; db.tables.decisions = [];
      const d = await approved();
      log(o);
      const r = await (await send(execute, undefined, { id: d.id })).json();
      expect(r.decision.status, JSON.stringify(o)).toBe("blocked");
      expect(r.decision.error).toMatch(/already (raised|lowered) in the last 3 days/);
    }
    expect(writes()).toHaveLength(0);
    db.tables.action_log = []; db.tables.decisions = [];
    log({ created_at: ago(3 * DAY + MIN) });
    const d = await approved();
    expect((await (await send(execute, undefined, { id: d.id })).json()).decision.status).toBe("executed");
  });
  it("a cut also blocks a raise, and Today leaves the ad alone meanwhile", async () => {
    log({});
    recent = [row({ leads: 30, link_clicks: 520 })];
    const r = await send(apply, { ad_id: "a1", action: "scale" });
    expect(r.status).toBe(409);
    expect((await r.json()).error).toMatch(/already lowered in the last 3 days.*before raising it\.$/);
    recent = [row()];
    const t = await (await today(req(`/api/clients/${CA}/today`), params({ clientId: CA }))).json();
    expect(t.ads[0].action).toBe("hold");
  });
  it("a change that finished between the check and the claim is caught", async () => {
    const d = await approved();
    db.hooks.action_log = (r, rows) => {
      r.created_at ??= new Date().toISOString();
      if (r.status === "pending" && rows.length === 0) rows.push({ id: "x", client_id: CA, action: "reduce", object_id: "s1", status: "ok", created_at: ago(1000) });
      return null;
    };
    expect((await (await send(execute, undefined, { id: d.id })).json()).decision.status).toBe("blocked");
    expect(writes()).toHaveLength(0);
    expect(db.rows("action_log").map((r) => r.id)).toEqual(["x"]);
  });
  it("cannot skip Approvals, is refused when the numbers changed, and is owner and tenant only", async () => {
    expect((await send(apply, { ad_id: "a1", action: "reduce" })).status).toBe(400);
    const d = await approved();
    recent = [row({ leads: 30, link_clicks: 520 })];
    expect((await (await send(execute, undefined, { id: d.id })).json()).decision.status).toBe("blocked");
    expect((await send(create, { ad_id: "a1", kind: "reduce" })).status).toBe(409);
    state.user = UA_MEMBER;
    expect((await send(propose, { ad_id: "a1", action: "reduce" })).status).toBe(403);
    state.user = UA_OWNER;
    expect((await send(propose, { ad_id: "a1", action: "reduce" }, {}, CB)).status).toBe(404);
    expect(writes()).toHaveLength(0);
  });
  it("writes off: nothing runs", async () => {
    const d = await approved();
    delete process.env.META_WRITES_ENABLED;
    expect((await send(execute, undefined, { id: d.id })).status).toBe(409);
    expect(writes()).toHaveLength(0);
  });
  it("before migration 017 the database refuses the new kind: a plain message says what to run", async () => {
    db.hooks.decisions = (r) => (r.kind === "reduce" ? { message: "violates check constraint", code: "23514" } : null);
    const r = await send(propose, { ad_id: "a1", action: "reduce" });
    expect(r.status).toBe(409);
    expect((await r.json()).error).toContain("017_demo_reduce.sql");
  });
});

describe("a change stuck in executing", () => {
  const ID = "dddddddd-0000-4000-8000-000000000009";
  const stuck = (o: Record<string, unknown> = {}) => {
    db.tables.decisions = [{ id: ID, client_id: CA, kind: "pause", ad_id: "a1", payload: {}, payload_hash: "h", status: "executing", approved_at: ago(60 * MIN), executing_at: ago(16 * MIN), created_at: ago(DAY / 2), expires_at: ago(-DAY / 2), ...o }];
  };
  const settle = (outcome: unknown, id = ID, client = CA) => send(resolve, { outcome }, { id }, client);

  it("cannot be settled in the first 15 minutes", async () => {
    stuck({ executing_at: ago(14 * MIN) });
    expect((await settle("done")).status).toBe(409);
    expect(db.rows("decisions")[0].status).toBe("executing");
  });
  it("without a recorded start time it waits until 15 minutes after the expiry", async () => {
    stuck({ executing_at: null });
    expect((await settle("done")).status).toBe(409);
    stuck({ executing_at: undefined, expires_at: ago(16 * MIN) });
    expect((await settle("done")).status).toBe(200);
  });
  it("done: executed, and the open line in the change log becomes ok", async () => {
    stuck();
    log({ action: "pause", object_id: "a1", status: "pending", created_at: ago(15 * MIN) });
    log({ action: "pause", object_id: "a1", status: "unknown", created_at: ago(5 * DAY) });
    const r = await settle("done");
    expect(r.status).toBe(200);
    expect((await r.json()).decision).toMatchObject({ status: "executed", result: { note: "Marked as done by the owner after checking Meta." } });
    expect(db.rows("decisions")[0].resolved_by).toBe(UA_OWNER);
    expect(db.rows("action_log").map((l) => l.status)).toEqual(["ok", "unknown"]);
    expect(hub.callTool).not.toHaveBeenCalled();
  });
  it("not done: failed, never tried again, and the ad can be handled anew", async () => {
    stuck();
    log({ action: "pause", object_id: "a1", status: "unknown", created_at: ago(15 * MIN) });
    expect((await (await settle("not_done")).json()).decision).toMatchObject({ status: "failed", error: "Marked as not done by the owner after checking Meta." });
    expect(db.rows("action_log")[0].status).toBe("error");
    expect((await send(execute, undefined, { id: ID })).status).toBe(409);
    expect((await settle("done")).status).toBe(409);
    expect(hub.callTool).not.toHaveBeenCalled();
  });
  it("execute never picks it up again, and Today says to check Meta", async () => {
    stuck();
    const r = await send(execute, undefined, { id: ID });
    expect(r.status).toBe(409);
    expect((await r.json()).error).toMatch(/Check Meta Ads Manager/);
    const t = await (await today(req(`/api/clients/${CA}/today`), params({ clientId: CA }))).json();
    expect(t.ads[0].decision).toEqual({ status: "executing", check_meta: true });
    expect(writes()).toHaveLength(0);
  });
  it("owner only, own client only, valid input only, same origin only", async () => {
    stuck();
    expect((await settle("maybe")).status).toBe(400);
    expect((await settle("done", "nope")).status).toBe(400);
    expect((await settle("done", ID, CB)).status).toBe(404);
    state.user = UA_MEMBER;
    expect((await settle("done")).status).toBe(403);
    state.user = null;
    expect((await settle("done")).status).toBe(401);
    expect((await resolve(new Request(`http://localhost/x`, { method: "POST", headers: { origin: "https://evil.example" }, body: "{}" }), params({ clientId: CA, id: ID }))).status).toBe(403);
    expect(db.rows("decisions")[0].status).toBe("executing");
  });
});
