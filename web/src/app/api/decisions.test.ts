import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { seedDb, req, params, UA_OWNER, UA_MEMBER, UB_OWNER, CA, CB } from "@/test/harness";

const state = vi.hoisted(() => ({ db: null as any, user: null as string | null }));
const SVC = vi.hoisted(() => ({ svc: true }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => state.db.session(state.user) }));
vi.mock("@/lib/supabase/service", () => ({ createServiceClient: () => SVC }));
vi.mock("@/lib/hub", () => {
  class HubError extends Error {
    status: number;
    constructor(status: number, m: string) { super(m); this.status = status; }
  }
  return { HubError, callTool: vi.fn() };
});
const data = vi.hoisted(() => ({ loadActionsData: vi.fn() }));
vi.mock("@/lib/actions/data", () => ({
  loadActionsData: data.loadActionsData,
  hubFailure: () => new Response(JSON.stringify({ error: "Could not load performance data right now. Try again in a moment." }), { status: 502 }),
}));
const store = vi.hoisted(() => ({
  buildPayload: vi.fn(), createDecision: vi.fn(), listDecisions: vi.fn(),
  approveDecision: vi.fn(), rejectDecision: vi.fn(), executeDecision: vi.fn(),
}));
vi.mock("@/lib/decisions/store", () => store);

import { GET, POST } from "./clients/[clientId]/decisions/route";
import { POST as approvePost } from "./clients/[clientId]/decisions/[id]/approve/route";
import { POST as rejectPost } from "./clients/[clientId]/decisions/[id]/reject/route";
import { POST as executePost } from "./clients/[clientId]/decisions/[id]/execute/route";

const ID = "dddddddd-0000-4000-8000-000000000001";
const HASH = "a".repeat(64);
const DECISION = { id: ID, client_id: CA, kind: "pause", ad_id: "ad1", status: "pending" };
const AD = { ad_id: "ad1", name: "Ad one", verdict: "pause" };
const PAYLOAD = { kind: "pause", ad_id: "ad1" };

const mkReq = (url: string, method = "POST", body?: unknown, origin?: string | null) => {
  const r = req(url, { method, body });
  if (origin === undefined) return r;
  const headers = new Headers(r.headers);
  if (origin === null) headers.delete("origin"); else headers.set("origin", origin);
  return new Request(r.url, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
};
const list = (id = CA, qs = "") => GET(mkReq(`/api/clients/${id}/decisions${qs}`, "GET"), params({ clientId: id }));
const create = (body: unknown, id = CA, origin?: string | null) => POST(mkReq(`/api/clients/${id}/decisions`, "POST", body, origin), params({ clientId: id }));
const approve = (body: unknown, id = ID, cid = CA, origin?: string | null) => approvePost(mkReq(`/api/clients/${cid}/decisions/${id}/approve`, "POST", body, origin), params({ clientId: cid, id }));
const reject = (body: unknown, id = ID, cid = CA, origin?: string | null) => rejectPost(mkReq(`/api/clients/${cid}/decisions/${id}/reject`, "POST", body, origin), params({ clientId: cid, id }));
const execute = (id = ID, cid = CA, origin?: string | null) => executePost(mkReq(`/api/clients/${cid}/decisions/${id}/execute`, "POST", undefined, origin), params({ clientId: cid, id }));

beforeEach(() => {
  state.db = seedDb();
  state.user = UA_OWNER;
  process.env.META_WRITES_ENABLED = "1";
  for (const f of Object.values(store)) f.mockReset();
  data.loadActionsData.mockReset().mockResolvedValue({ currency: "INR", rules: { window_days: 7 }, actions: [AD] });
  store.buildPayload.mockReturnValue({ ok: true, payload: PAYLOAD, hash: HASH });
  store.createDecision.mockResolvedValue({ ok: true, decision: DECISION, created: true });
  store.listDecisions.mockResolvedValue([DECISION]);
  store.approveDecision.mockResolvedValue({ ok: true, decision: { ...DECISION, status: "approved" } });
  store.rejectDecision.mockResolvedValue({ ok: true, decision: { ...DECISION, status: "rejected" } });
  store.executeDecision.mockResolvedValue({ ok: true, decision: { ...DECISION, status: "executed" } });
});
afterEach(() => { delete process.env.META_WRITES_ENABLED; });

const mutations: [string, () => Promise<Response>][] = [
  ["create", () => create({ ad_id: "ad1", kind: "pause" })],
  ["approve", () => approve({ payload_hash: HASH })],
  ["reject", () => reject({})],
  ["execute", () => execute()],
];

describe("auth and tenant scope", () => {
  it("answers 401 when signed out, on every route", async () => {
    state.user = null;
    expect((await list()).status).toBe(401);
    for (const [, run] of mutations) expect((await run()).status).toBe(401);
  });
  it("a member (not owner) can read but gets 403 on every mutation", async () => {
    state.user = UA_MEMBER;
    expect((await list()).status).toBe(200);
    for (const [, run] of mutations) expect((await run()).status).toBe(403);
    expect(store.createDecision).not.toHaveBeenCalled();
    expect(store.approveDecision).not.toHaveBeenCalled();
    expect(store.rejectDecision).not.toHaveBeenCalled();
    expect(store.executeDecision).not.toHaveBeenCalled();
  });
  it("another tenant's client is 404 everywhere and the store is never reached", async () => {
    expect((await list(CB)).status).toBe(404);
    expect((await create({ ad_id: "ad1", kind: "pause" }, CB)).status).toBe(404);
    expect((await approve({ payload_hash: HASH }, ID, CB)).status).toBe(404);
    expect((await reject({}, ID, CB)).status).toBe(404);
    expect((await execute(ID, CB)).status).toBe(404);
    state.user = UB_OWNER;
    expect((await list(CA)).status).toBe(404);
    expect(store.listDecisions).not.toHaveBeenCalled();
    expect(store.executeDecision).not.toHaveBeenCalled();
  });
  it("cross-origin and missing-origin mutations are 403 before anything else", async () => {
    for (const origin of ["https://evil.example", null]) {
      expect((await create({ ad_id: "ad1", kind: "pause" }, CA, origin)).status).toBe(403);
      expect((await approve({ payload_hash: HASH }, ID, CA, origin)).status).toBe(403);
      expect((await reject({}, ID, CA, origin)).status).toBe(403);
      expect((await execute(ID, CA, origin)).status).toBe(403);
    }
    expect(data.loadActionsData).not.toHaveBeenCalled();
    expect(store.createDecision).not.toHaveBeenCalled();
    expect(store.approveDecision).not.toHaveBeenCalled();
    expect(store.rejectDecision).not.toHaveBeenCalled();
    expect(store.executeDecision).not.toHaveBeenCalled();
  });
});

describe("GET decisions", () => {
  it("returns decisions, now and writes_enabled using the service client", async () => {
    const r = await list();
    expect(r.status).toBe(200);
    const b = await r.json();
    expect(b.decisions).toEqual([DECISION]);
    expect(b.writes_enabled).toBe(true);
    expect(Number.isNaN(Date.parse(b.now))).toBe(false);
    const [svc, clientId, opts] = store.listDecisions.mock.calls[0];
    expect(svc).toBe(SVC);
    expect(clientId).toBe(CA);
    expect(opts.statuses).toBeUndefined();
    expect(opts.now).toBeInstanceOf(Date);
  });
  it("reports writes_enabled false when the platform switch is off", async () => {
    delete process.env.META_WRITES_ENABLED;
    expect((await (await list()).json()).writes_enabled).toBe(false);
  });
  it("passes a validated status list and rejects unknown statuses", async () => {
    expect((await list(CA, "?status=pending,approved")).status).toBe(200);
    expect(store.listDecisions.mock.calls[0][2].statuses).toEqual(["pending", "approved"]);
    expect((await list(CA, "?status=pending,hacked")).status).toBe(400);
    expect(store.listDecisions).toHaveBeenCalledTimes(1);
  });
});

describe("POST create proposal", () => {
  it("rejects bad bodies before loading any data", async () => {
    for (const bad of [undefined, {}, { ad_id: "ad1" }, { kind: "pause" }, { ad_id: "", kind: "pause" }, { ad_id: "ad1", kind: "resume" }, { ad_id: "ad1", kind: "scale", extra: 1 }].slice(0, 6)) {
      expect((await create(bad)).status).toBe(400);
    }
    expect(data.loadActionsData).not.toHaveBeenCalled();
  });
  it("recomputes the verdict server-side and creates with the service client (201)", async () => {
    const r = await create({ ad_id: "ad1", kind: "pause" });
    expect(r.status).toBe(201);
    expect((await r.json()).decision).toEqual(DECISION);
    expect(store.buildPayload.mock.calls[0][0]).toEqual(AD);
    expect(store.buildPayload.mock.calls[0][1]).toBe("pause");
    expect(store.buildPayload.mock.calls[0][2]).toMatchObject({ currency: "INR", windowDays: 7 });
    const [svc, input] = store.createDecision.mock.calls[0];
    expect(svc).toBe(SVC);
    expect(input).toMatchObject({ tenantId: expect.any(String), clientId: CA, userId: UA_OWNER, payload: PAYLOAD, hash: HASH });
    expect(input.now).toBeInstanceOf(Date);
  });
  it("answers 200 when the same proposal already exists", async () => {
    store.createDecision.mockResolvedValue({ ok: true, decision: DECISION, created: false });
    expect((await create({ ad_id: "ad1", kind: "pause" })).status).toBe(200);
  });
  it("404 when the ad is not in the current data, and nothing is stored", async () => {
    expect((await create({ ad_id: "nope", kind: "pause" })).status).toBe(404);
    expect(store.createDecision).not.toHaveBeenCalled();
  });
  it("passes the store's refusal status and message through (e.g. verdict no longer matches)", async () => {
    store.buildPayload.mockReturnValue({ ok: false, status: 409, error: "This ad is no longer recommended for pausing." });
    const r = await create({ ad_id: "ad1", kind: "pause" });
    expect(r.status).toBe(409);
    expect((await r.json()).error).toContain("no longer recommended");
    expect(store.createDecision).not.toHaveBeenCalled();
    store.buildPayload.mockReturnValue({ ok: true, payload: PAYLOAD, hash: HASH });
    store.createDecision.mockResolvedValue({ ok: false, status: 502, error: "Could not save." });
    expect((await create({ ad_id: "ad1", kind: "pause" })).status).toBe(502);
  });
  it("a hub failure while loading data is a plain 502 with no internals", async () => {
    data.loadActionsData.mockRejectedValue(new Error("secret token abc"));
    const r = await create({ ad_id: "ad1", kind: "pause" });
    expect(r.status).toBe(502);
    expect(JSON.stringify(await r.json())).not.toContain("secret");
  });
});

describe("POST approve", () => {
  it("passes the hash from the body, the service client and the client id", async () => {
    const r = await approve({ payload_hash: HASH.toUpperCase() });
    expect(r.status).toBe(200);
    expect((await r.json()).decision.status).toBe("approved");
    const [svc, input] = store.approveDecision.mock.calls[0];
    expect(svc).toBe(SVC);
    expect(input).toMatchObject({ clientId: CA, id: ID, userId: UA_OWNER, payloadHash: HASH });
    expect(input.now).toBeInstanceOf(Date);
  });
  it("400 for a missing or malformed hash and for a bad uuid", async () => {
    for (const bad of [undefined, {}, { payload_hash: "short" }, { payload_hash: 123 }]) expect((await approve(bad)).status).toBe(400);
    expect((await approve({ payload_hash: HASH }, "not-a-uuid")).status).toBe(400);
    expect(store.approveDecision).not.toHaveBeenCalled();
  });
  it("propagates store statuses (410 expired, 409 hash mismatch)", async () => {
    store.approveDecision.mockResolvedValue({ ok: false, status: 410, error: "This proposal has expired." });
    expect((await approve({ payload_hash: HASH })).status).toBe(410);
    store.approveDecision.mockResolvedValue({ ok: false, status: 409, error: "The proposal changed." });
    const r = await approve({ payload_hash: HASH });
    expect(r.status).toBe(409);
    expect((await r.json()).error).toBe("The proposal changed.");
  });
});

describe("POST reject", () => {
  it("rejects with an optional reason", async () => {
    expect((await reject({ reason: "  not now " })).status).toBe(200);
    expect(store.rejectDecision.mock.calls[0][0]).toBe(SVC);
    expect(store.rejectDecision.mock.calls[0][1]).toMatchObject({ clientId: CA, id: ID, userId: UA_OWNER, reason: "not now" });
    expect((await reject(undefined)).status).toBe(200);
    expect(store.rejectDecision.mock.calls[1][1].reason).toBeNull();
  });
  it("400 for a reason over 300 characters or a bad uuid", async () => {
    expect((await reject({ reason: "x".repeat(301) })).status).toBe(400);
    expect((await reject({}, "bad-id")).status).toBe(400);
    expect(store.rejectDecision).not.toHaveBeenCalled();
  });
  it("propagates the store status", async () => {
    store.rejectDecision.mockResolvedValue({ ok: false, status: 409, error: "Already executed." });
    expect((await reject({})).status).toBe(409);
  });
});

describe("POST execute", () => {
  it("409 with the not-enabled message and the store untouched when writes are off", async () => {
    delete process.env.META_WRITES_ENABLED;
    const r = await execute();
    expect(r.status).toBe(409);
    expect((await r.json()).error).toMatch(/not enabled/i);
    expect(store.executeDecision).not.toHaveBeenCalled();
  });
  it("400 for a bad uuid before the store", async () => {
    expect((await execute("nope")).status).toBe(400);
    expect(store.executeDecision).not.toHaveBeenCalled();
  });
  it("runs the store with the session context, client and id", async () => {
    const r = await execute();
    expect(r.status).toBe(200);
    expect((await r.json()).decision.status).toBe("executed");
    const [a, client, input] = store.executeDecision.mock.calls[0];
    expect(a.ctx.userId).toBe(UA_OWNER);
    expect(client.id).toBe(CA);
    expect(input.id).toBe(ID);
    expect(input.now).toBeInstanceOf(Date);
  });
  it("propagates store statuses (409 blocked, 410 expired)", async () => {
    store.executeDecision.mockResolvedValue({ ok: false, status: 410, error: "Expired." });
    expect((await execute()).status).toBe(410);
    store.executeDecision.mockResolvedValue({ ok: false, status: 409, error: "Not approved." });
    expect((await execute()).status).toBe(409);
  });
  it("an unexpected throw is a plain 502 with no internals", async () => {
    store.executeDecision.mockRejectedValue(new Error("Bearer EAAB1234567890SECRET"));
    const r = await execute();
    expect(r.status).toBe(502);
    expect(JSON.stringify(await r.json())).not.toContain("EAAB");
  });
});
