import { beforeEach, describe, expect, it, vi } from "vitest";
import { FakeDb } from "@/test/fakeDb";

const state: { db: FakeDb; apply: (...a: any[]) => Promise<any> } = { db: new FakeDb(), apply: async () => ({ status: 200, body: {} }) };
vi.mock("@/lib/supabase/service", () => ({ createServiceClient: () => state.db }));
vi.mock("@/lib/actions/apply", async (orig) => ({ ...(await orig<any>()), applyAction: (...a: any[]) => state.apply(...a) }));

import { approveDecision, buildPayload, createDecision, executeDecision, hashPayload, listDecisions, rejectDecision } from "./store";
import { DECISION_TTL_MS, MAX_PROPOSAL_AGE_MS } from "./types";

const NOW = new Date("2026-12-08T10:00:00Z");
const T = "t1", C = "c1", U = "u1";
const ad: any = {
  ad_id: "a1", name: "Ad one", thumbnail_url: null, campaign_id: null, adset_id: null, verdict: "pause", confidence: "high",
  reasons: ["Spent 500 with no results"], signals: { frequency: false, ctr_drop: false, cost_rise: false },
  recent: { spend: 500, impressions: 10000, results: 0, cost_per_result: null }, previous: {}, suggestion: "",
};
const ctx = { currency: "INR", windowDays: 7, now: NOW };
const mk = (a = ad, kind: "pause" | "scale" = "pause") => {
  const b = buildPayload(a, kind, ctx);
  if (!b.ok) throw new Error("build");
  return b;
};
const client: any = { id: C };
const A = () => ({ ctx: { tenantId: T, userId: U }, db: state.db as any });
async function seed(kind: "pause" | "scale" = "pause") {
  const b = mk({ ...ad, verdict: kind }, kind);
  const r = await createDecision(state.db as any, { tenantId: T, clientId: C, userId: U, payload: b.payload, hash: b.hash, now: NOW });
  if (!r.ok) throw new Error("seed");
  return { ...r, hash: b.hash };
}
const approved = async () => {
  const s = await seed();
  await approveDecision(state.db as any, { clientId: C, id: s.decision.id, userId: U, payloadHash: s.hash, now: NOW });
  return s;
};

beforeEach(() => {
  state.db = new FakeDb();
  state.apply = async () => ({ status: 200, body: { ok: true, dry_run: true } });
});

describe("hash / payload", () => {
  it("hash is stable regardless of key order and changes with content", () => {
    const p = mk().payload;
    const shuffled = Object.fromEntries(Object.entries(p).reverse()) as typeof p;
    expect(hashPayload(shuffled)).toBe(hashPayload(p));
    expect(hashPayload({ ...p, ad_id: "other" })).not.toBe(hashPayload(p));
    expect(hashPayload(p)).toMatch(/^[0-9a-f]{64}$/);
  });
  it("scale carries the fixed maximum percent, pause has none", () => {
    expect(mk({ ...ad, verdict: "scale" }, "scale").payload.percent).toBe(20);
    expect(mk().payload.percent).toBeUndefined();
  });
  it("refuses when verdict does not match the kind", () => {
    const r = buildPayload({ ...ad, verdict: "keep" }, "pause", ctx);
    expect(r).toMatchObject({ ok: false, status: 409 });
  });
  it("refuses stale data, accepts the boundary", () => {
    const old = new Date(NOW.getTime() - MAX_PROPOSAL_AGE_MS - 1000);
    expect(buildPayload(ad, "pause", { ...ctx, dataAt: old })).toMatchObject({ ok: false, status: 409 });
    expect(buildPayload(ad, "pause", { ...ctx, dataAt: new Date(NOW.getTime() - MAX_PROPOSAL_AGE_MS) }).ok).toBe(true);
  });
});

describe("create / list", () => {
  it("creates pending with expiry; duplicate returns the existing one", async () => {
    const s = await seed();
    expect(s.created).toBe(true);
    expect(s.decision.status).toBe("pending");
    expect(Date.parse(s.decision.expires_at)).toBe(NOW.getTime() + DECISION_TTL_MS);
    expect(s.decision).not.toHaveProperty("tenant_id");
    const again = await seed();
    expect(again.created).toBe(false);
    expect(again.decision.id).toBe(s.decision.id);
    expect(state.db.rows("decisions")).toHaveLength(1);
  });
  it("a unique violation from a race resolves to the winner", async () => {
    const s = await seed();
    state.db.tables.decisions = [];
    let first = true;
    state.db.hooks.decisions = () => { if (first) { first = false; state.db.tables.decisions.push({ ...s.decision, tenant_id: T }); return { message: "duplicate key", code: "23505" }; } return null; };
    const b = mk();
    // findOpen runs once before the insert (empty), then insert fails and the winner is found
    const r = await createDecision(state.db as any, { tenantId: T, clientId: C, userId: U, payload: b.payload, hash: b.hash, now: NOW });
    expect(r).toMatchObject({ ok: true, created: false });
  });
  it("list is per client, newest first, filters by status and expires old rows", async () => {
    const s = await seed();
    await createDecision(state.db as any, { tenantId: T, clientId: "c2", userId: U, payload: mk().payload, hash: mk().hash, now: NOW });
    const later = new Date(NOW.getTime() + DECISION_TTL_MS + 1000);
    const l = await listDecisions(state.db as any, C, { now: later });
    expect(l).toHaveLength(1);
    expect(l[0].status).toBe("expired");
    expect(await listDecisions(state.db as any, C, { statuses: ["pending"], now: later })).toHaveLength(0);
    expect((await listDecisions(state.db as any, "c2", { now: NOW }))).toHaveLength(1);
    expect(s.decision.client_id).toBe(C);
  });
});

describe("approve / reject", () => {
  it("approves with matching hash", async () => {
    const s = await seed();
    const r = await approveDecision(state.db as any, { clientId: C, id: s.decision.id, userId: U, payloadHash: s.hash, now: NOW });
    expect(r.ok && r.decision.status).toBe("approved");
    expect(state.db.rows("decisions")[0].approved_by).toBe(U);
  });
  it("hash mismatch, unknown id and other client are refused", async () => {
    const s = await seed();
    expect(await approveDecision(state.db as any, { clientId: C, id: s.decision.id, userId: U, payloadHash: "bad", now: NOW })).toMatchObject({ ok: false, status: 409 });
    expect(await approveDecision(state.db as any, { clientId: C, id: "nope", userId: U, payloadHash: s.hash, now: NOW })).toMatchObject({ ok: false, status: 404 });
    expect(await approveDecision(state.db as any, { clientId: "other", id: s.decision.id, userId: U, payloadHash: s.hash, now: NOW })).toMatchObject({ ok: false, status: 404 });
  });
  it("tampered stored payload cannot be approved", async () => {
    const s = await seed();
    state.db.rows("decisions")[0].payload.percent = 99;
    expect(await approveDecision(state.db as any, { clientId: C, id: s.decision.id, userId: U, payloadHash: s.hash, now: NOW })).toMatchObject({ ok: false, status: 409 });
  });
  it("expired is refused with 410 and marked expired; double approve is 409", async () => {
    const s = await seed();
    const later = new Date(NOW.getTime() + DECISION_TTL_MS);
    expect(await approveDecision(state.db as any, { clientId: C, id: s.decision.id, userId: U, payloadHash: s.hash, now: later })).toMatchObject({ ok: false, status: 410 });
    expect(state.db.rows("decisions")[0].status).toBe("expired");
    const s2 = await seed();
    await approveDecision(state.db as any, { clientId: C, id: s2.decision.id, userId: U, payloadHash: s2.hash, now: NOW });
    expect(await approveDecision(state.db as any, { clientId: C, id: s2.decision.id, userId: U, payloadHash: s2.hash, now: NOW })).toMatchObject({ ok: false, status: 409 });
  });
  it("reject works from pending/approved, not after terminal", async () => {
    const s = await seed();
    const r = await rejectDecision(state.db as any, { clientId: C, id: s.decision.id, userId: U, reason: "  not now ", now: NOW });
    expect(r.ok && r.decision.status).toBe("rejected");
    expect(state.db.rows("decisions")[0].reject_reason).toBe("not now");
    expect(await rejectDecision(state.db as any, { clientId: C, id: s.decision.id, userId: U, reason: null, now: NOW })).toMatchObject({ ok: false, status: 409 });
    expect(await rejectDecision(state.db as any, { clientId: C, id: "nope", userId: U, reason: null, now: NOW })).toMatchObject({ ok: false, status: 404 });
  });
});

describe("execute", () => {
  it("runs applyAction once with the stored kind and ends executed", async () => {
    const s = await approved();
    const calls: any[] = [];
    state.apply = async (...a) => { calls.push(a); return { status: 200, body: { ok: true } }; };
    const r = await executeDecision(A(), client, { id: s.decision.id, now: NOW });
    expect(r.ok && r.decision.status).toBe("executed");
    expect(calls).toHaveLength(1);
    expect(calls[0][2]).toEqual({ ad_id: "a1", action: "pause" });
    expect(state.db.rows("decisions")[0].result).toEqual({ ok: true });
  });
  it("refuses pending, expired, unknown, and already executed", async () => {
    const p = await seed();
    expect(await executeDecision(A(), client, { id: p.decision.id, now: NOW })).toMatchObject({ ok: false, status: 409 });
    expect(await executeDecision(A(), client, { id: "nope", now: NOW })).toMatchObject({ ok: false, status: 404 });
    const s = await approved();   // dup of p's open row -> same id
    const later = new Date(NOW.getTime() + DECISION_TTL_MS + 1);
    expect(await executeDecision(A(), client, { id: s.decision.id, now: later })).toMatchObject({ ok: false, status: 410 });
    expect(state.db.rows("decisions")[0].status).toBe("expired");
  });
  it("second execute is refused and applyAction runs only once", async () => {
    const s = await approved();
    let n = 0;
    state.apply = async () => { n++; return { status: 200, body: {} }; };
    await executeDecision(A(), client, { id: s.decision.id, now: NOW });
    expect(await executeDecision(A(), client, { id: s.decision.id, now: NOW })).toMatchObject({ ok: false, status: 409 });
    expect(n).toBe(1);
  });
  it("concurrent execute: only one wins the claim", async () => {
    const s = await approved();
    let n = 0;
    state.apply = async () => { n++; await new Promise((r) => setTimeout(r, 5)); return { status: 200, body: {} }; };
    const [a, b] = await Promise.all([executeDecision(A(), client, { id: s.decision.id, now: NOW }), executeDecision(A(), client, { id: s.decision.id, now: NOW })]);
    expect([a.ok, b.ok].filter(Boolean)).toHaveLength(1);
    expect(n).toBe(1);
  });
  it("409 from applyAction -> blocked with message; other status -> failed; throw -> failed", async () => {
    let s = await approved();
    state.apply = async () => ({ status: 409, body: { error: "Writes are off." } });
    let r = await executeDecision(A(), client, { id: s.decision.id, now: NOW });
    expect(r.ok && r.decision.status).toBe("blocked");
    expect(r.ok && r.decision.error).toBe("Writes are off.");
    s = await approved();
    state.apply = async () => ({ status: 502, body: { error: "Meta said no." } });
    r = await executeDecision(A(), client, { id: s.decision.id, now: NOW });
    expect(r.ok && r.decision.status).toBe("failed");
    s = await approved();
    state.apply = async () => { throw new Error("secret token abc"); };
    r = await executeDecision(A(), client, { id: s.decision.id, now: NOW });
    expect(r.ok && r.decision.status).toBe("failed");
    expect(JSON.stringify(r)).not.toContain("secret");
  });
  it("tampered payload is blocked and never applied", async () => {
    const s = await approved();
    state.db.rows("decisions")[0].payload.ad_id = "evil";
    let n = 0;
    state.apply = async () => { n++; return { status: 200, body: {} }; };
    expect(await executeDecision(A(), client, { id: s.decision.id, now: NOW })).toMatchObject({ ok: false, status: 409 });
    expect(n).toBe(0);
    expect(state.db.rows("decisions")[0].status).toBe("blocked");
  });
  it("another client's decision is not found", async () => {
    const s = await approved();
    expect(await executeDecision(A(), { id: "other" } as any, { id: s.decision.id, now: NOW })).toMatchObject({ ok: false, status: 404 });
  });
});

it("says which database update is missing when the approvals table is not there", async () => {
  const gone = { code: "42P01", message: 'relation "public.decisions" does not exist' };
  // As the real PostgREST answers: a read names the missing table, a write is a 404 with an empty body.
  const make = (error: any): any => { const q: any = new Proxy({}, { get: (_t, k) => (k === "then" ? (ok: any) => ok({ data: null, error }) : k === "insert" ? () => make({}) : () => q) }); return q; };
  const b = mk();
  const r = await createDecision({ from: () => make(gone) } as any, { tenantId: T, clientId: C, userId: U, payload: b.payload, hash: b.hash, now: NOW });
  expect(r).toMatchObject({ ok: false, status: 409, error: expect.stringContaining("008_decisions.sql") });
});
