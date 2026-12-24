import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { seedDb, req, params, UA_OWNER, UA_MEMBER, UB_OWNER, CA, CB, TA, TB } from "@/test/harness";
import type { FakeDb } from "@/test/fakeDb";
import { deriveSecret, signPayload } from "@/lib/revenue/webhook";

const state = vi.hoisted(() => ({ db: null as any, user: null as string | null, missing: new Set<string>(), bumps: [] as string[], beforeUpdate: null as null | (() => void) }));
const from = vi.hoisted(() => (t: string) => {
  if (!state.missing.has(t)) return state.db.from(t);
  const q: any = new Proxy({}, { get: (_x, k) => (k === "then" ? (ok: any) => Promise.resolve({ data: null, error: { code: "PGRST205", message: "no table" } }).then(ok) : () => q) });
  return q;
});
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ ...state.db.session(state.user), from }) }));
vi.mock("@/lib/supabase/service", () => ({
  createServiceClient: () => ({
    from,
    rpc: async (name: string, a: any) => {
      if (name === "bump_meta_feedback") { state.bumps.push(a.p_reason); return { data: null, error: null }; }
      const rows = state.db.rows("conversion_events");
      const keep = rows.filter((r: any) => !(r.client_id === a.p_client && r.event_name === a.p_event_name && r.dedup_key === a.p_dedup_key));
      state.db.tables.conversion_events = keep;
      return { data: rows.length - keep.length, error: null };
    },
  }),
}));
const hub = vi.hoisted(() => ({ callTool: vi.fn() }));
vi.mock("@/lib/hub", () => {
  class HubError extends Error { status: number; constructor(status: number, m: string) { super(m); this.status = status; } }
  return { HubError, callTool: hub.callTool };
});

import { HubError } from "@/lib/hub";
import { POST as webhook } from "./webhooks/entylo/route";
import { GET, PUT } from "./clients/[clientId]/revenue/meta/route";
import { POST as sendRoute } from "./clients/[clientId]/revenue/meta/send/route";
import { GET as cronGet, POST as cron } from "./cron/meta-feedback/route";
import { eventIdFor, runMetaFeedback, sendQueued } from "@/lib/revenue/meta-feedback";
import { createServiceClient } from "@/lib/supabase/service";

const KEY = "entylo-master-key-for-tests-0123456789";
const LEAD = "12345678901234567";
const HOUR = 3600_000, DAY = 24 * HOUR;
let db: FakeDb;
let ipNo = 0;
const ago = (ms: number) => new Date(Date.now() - ms).toISOString();
const body = (o: Record<string, unknown> = {}) => ({ dedup_key: "e1", lead_ref: "L1", ad_id: "120003", event_name: "qualified", event_time: T0, consent: true, meta_lead_id: LEAD, ...o });
const T0 = ago(HOUR);
function post(o: Record<string, unknown> = {}, client = CA) {
  const raw = JSON.stringify(body(o)), ts = String(Math.floor(Date.now() / 1000));
  ipNo++;
  return webhook(new Request("http://localhost/api/webhooks/entylo", { method: "POST", body: raw, headers: {
    "x-entylo-client": client, "x-entylo-timestamp": ts, "x-entylo-signature": signPayload(deriveSecret(KEY, client, 1), ts, raw), "x-forwarded-for": `10.1.${ipNo >> 8}.${ipNo & 255}` } }));
}
const queue = () => db.rows("meta_feedback_queue");
const settings = (o: Record<string, unknown> = {}) => { const r = { client_id: CA, tenant_id: TA, enabled: true, dataset_id: "55555", external_id: "act_111", no_consent_count: 0, already_sent_count: 0, ...o }; db.rows("meta_feedback_settings").push(r); return db.rows("meta_feedback_settings").at(-1)!; };
const svc = () => createServiceClient() as any;
const send = (o = {}) => sendQueued(svc(), TA, CA, o);
const call = (fn: any, path: string, id = CA, init: { method?: string; body?: unknown } = {}) => fn(req(`/api/clients/${id}/${path}`, init), params({ clientId: id }));

beforeEach(() => {
  db = seedDb(); state.db = db; state.user = UA_OWNER; state.missing.clear(); state.bumps = [];
  const unique = (row: any, rows: any[]) => rows.some((r) => r.client_id === row.client_id && r.event_name === row.event_name && r.dedup_key === row.dedup_key) ? { message: "duplicate key", code: "23505" } : null;
  db.hooks.conversion_events = unique;
  db.hooks.meta_feedback_queue = unique;
  db.rows("revenue_settings").push({ client_id: CA, tenant_id: TA, enabled: true, secret_version: 1 }, { client_id: CB, tenant_id: TB, enabled: true, secret_version: 1 });
  Object.assign(process.env, { ENTYLO_WEBHOOK_MASTER_KEY: KEY, META_WRITES_ENABLED: "1", ENABLE_META_CAPI: "1", CRON_SECRET: "cron-secret-123" });
  hub.callTool.mockReset().mockResolvedValue({ ok: true, events_received: 1 });
});
afterEach(() => { for (const k of ["ENTYLO_WEBHOOK_MASTER_KEY", "META_WRITES_ENABLED", "ENABLE_META_CAPI", "CRON_SECRET"]) delete process.env[k]; });

describe("webhook: meta_lead_id and the queue", () => {
  it("accepts 15 to 17 digits as text only, and names the field when wrong", async () => {
    for (const v of ["12345678901234", "123456789012345678", 1234567890123456, "12345678901234x", "0123456789012345", ""]) {
      const r = await post({ meta_lead_id: v });
      expect(r.status, String(v)).toBe(422);
      expect(await r.json()).toMatchObject({ fields: ["meta_lead_id"] });
    }
    expect((await post({ dedup_key: "123456789012345" })).status).toBe(422);     // the phone guard on dedup_key stays
    for (const [i, v] of ["123456789012345", "1234567890123456", LEAD, null].entries()) expect((await post({ dedup_key: `ok${i}`, meta_lead_id: v })).status).toBe(201);
    expect(db.rows("conversion_events").map((e) => e.meta_lead_id ?? null)).toEqual(["123456789012345", "1234567890123456", LEAD, null]);
  });

  it("queues nothing unless this client is switched on", async () => {
    await post();
    settings({ enabled: false });
    await post({ dedup_key: "e2" });
    expect(queue()).toHaveLength(0);
  });

  it("queues once per event, and records why others are skipped, without the lead id", async () => {
    settings();
    await post(); await post();
    await post({ dedup_key: "e2", meta_lead_id: undefined });
    await post({ dedup_key: "e3", event_time: ago(8 * DAY) });
    expect(queue().map((q) => [q.dedup_key, q.status, q.reason])).toEqual([["e1", "waiting", null], ["e2", "skipped", "no_lead_id"], ["e3", "skipped", "too_old"]]);
    expect(JSON.stringify(queue())).not.toContain(LEAD);
    expect((await post({ dedup_key: "e4", consent: false })).status).toBe(202);
    expect(queue()).toHaveLength(3);
    expect(state.bumps).toEqual(["no_consent"]);
    expect(hub.callTool).not.toHaveBeenCalled();                                  // the webhook itself never talks to Meta
  });

  it("works before migration 014: the event is saved without the lead id", async () => {
    state.missing.add("meta_feedback_settings"); state.missing.add("meta_feedback_queue");
    db.hooks.conversion_events = (row) => ("meta_lead_id" in row ? { code: "PGRST204", message: "no column" } : null);
    expect((await post()).status).toBe(201);
    expect(db.rows("conversion_events")).toHaveLength(1);
    expect((await post({ dedup_key: "e2", consent: false })).status).toBe(202);
  });

  it("a queue failure answers 500, and the retry queues the event", async () => {
    settings();
    const unique = db.hooks.meta_feedback_queue;
    db.hooks.meta_feedback_queue = () => ({ message: "db down" });
    expect((await post()).status).toBe(500);
    db.hooks.meta_feedback_queue = unique;
    expect((await post()).status).toBe(200);
    expect(queue()).toHaveLength(1);
  });

  it("the same event with another Meta lead id is a conflict", async () => {
    await post();
    expect((await post({ meta_lead_id: "99999999999999999" })).status).toBe(409);
  });

  it("withdrawn consent cancels this event and every unsent one of the same lead, for this client only", async () => {
    settings(); settings({ client_id: CB, tenant_id: TB, external_id: "act_999777" });
    await post(); await post({ dedup_key: "e2", event_name: "sale" }); await post({ dedup_key: "other", meta_lead_id: "99999999999999999" });
    await post({}, CB);
    const r = await post({ consent: false, meta_lead_id: undefined });
    expect(r.status).toBe(202);
    expect(queue().map((q) => [q.client_id === CA ? "A" : "B", q.dedup_key, q.status])).toEqual([["A", "e1", "cancelled"], ["A", "e2", "cancelled"], ["A", "other", "waiting"], ["B", "e1", "waiting"]]);
    await send();
    expect(hub.callTool).toHaveBeenCalledTimes(1);
    expect(hub.callTool.mock.calls[0][2].lead_id).toBe("99999999999999999");
    await post();                                                                 // the same event again does not revive it
    expect(queue()[0].status).toBe("cancelled");
  });
});

describe("sending", () => {
  beforeEach(() => { settings(); });

  it("sends exactly the allowed fields once, with a steady event id", async () => {
    await post();
    expect(await send()).toMatchObject({ sent: 1, failed: 0, left: 0, problem: null });
    expect(hub.callTool.mock.calls).toEqual([[TA, "meta_send_crm_event", {
      external_id: "act_111", dataset_id: "55555", event_name: "qualified", event_time: Math.floor(Date.parse(T0) / 1000), lead_id: LEAD,
      event_id: eventIdFor(CA, { event_name: "qualified", dedup_key: "e1" }) }]]);
    expect(queue()[0]).toMatchObject({ status: "sent", attempts: 1 });
    await send(); await post(); await send();
    expect(hub.callTool).toHaveBeenCalledTimes(1);
    expect(state.bumps).toEqual(["already_sent"]);
    expect(eventIdFor(CA, { event_name: "qualified", dedup_key: "e1" })).toMatch(/^[0-9a-f]{64}$/);
    expect(eventIdFor(CB, { event_name: "qualified", dedup_key: "e1" })).not.toBe(eventIdFor(CA, { event_name: "qualified", dedup_key: "e1" }));
  });

  it("needs both platform switches, the client's switch and a connected account", async () => {
    await post();
    for (const k of ["META_WRITES_ENABLED", "ENABLE_META_CAPI"]) {
      process.env[k] = "true";
      expect(await send()).toMatchObject({ enabled: false, problem: "platform_off" });
      process.env[k] = "1";
    }
    db.rows("meta_feedback_settings")[0].enabled = false;
    expect((await send()).problem).toBe("not_on");
    db.rows("meta_feedback_settings")[0].enabled = true;
    db.tables.client_accounts = [];
    expect((await send()).problem).toBe("no_account");
    expect(hub.callTool).not.toHaveBeenCalled();
    expect(queue()[0]).toMatchObject({ status: "waiting", attempts: 0 });
  });

  it("never sends for another agency's client or a demo client", async () => {
    await post();
    expect((await sendQueued(svc(), TB, CA)).problem).toBe("not_on");
    db.rows("clients")[0].is_demo = true;
    expect((await send()).problem).toBe("not_on");
    expect(hub.callTool).not.toHaveBeenCalled();
  });

  it("an erased event is never sent, even if its queue row survived", async () => {
    await post();
    db.tables.conversion_events = [];
    await send();
    expect(hub.callTool).not.toHaveBeenCalled();
    expect(queue()[0]).toMatchObject({ status: "cancelled", reason: "consent_withdrawn" });
  });

  it("consent withdrawn while a send is in flight stops any retry", async () => {
    await post();
    hub.callTool.mockImplementation(async () => { await post({ consent: false }); throw new HubError(200, "unknown: no answer"); });
    await send();
    expect(queue()[0].status).toBe("cancelled");
  });

  it("two runs at once send an event once", async () => {
    await post();
    await Promise.all([send(), send()]);
    expect(hub.callTool).toHaveBeenCalledTimes(1);
  });

  it("skips what became older than 7 days while waiting; future events wait", async () => {
    await post();
    await post({ dedup_key: "later", event_time: new Date(Date.now() + 5 * HOUR).toISOString() });
    await send({ now: () => Date.now() + 4 * HOUR });
    expect(queue().map((q) => q.status)).toEqual(["sent", "waiting"]);
    await send({ now: () => Date.now() + 8 * DAY });
    expect(queue()[1]).toMatchObject({ status: "skipped", reason: "too_old" });
    expect(hub.callTool).toHaveBeenCalledTimes(1);
  });

  it("no clear answer: waits, retries with the same event id, and gives up after 5 tries", async () => {
    await post();
    hub.callTool.mockRejectedValue(new HubError(503, "The data service is unavailable. Try again later."));
    let t = Date.now();
    expect(await send({ now: () => t })).toMatchObject({ problem: "no_answer", left: 1 });
    expect(queue()[0]).toMatchObject({ status: "waiting", attempts: 1, reason: "no_answer" });
    await send({ now: () => t + 60_000 });
    expect(hub.callTool).toHaveBeenCalledTimes(1);                                // too soon
    for (let i = 0; i < 6; i++) { t += 17 * HOUR / 2; await send({ now: () => t }); if (i === 0) expect(hub.callTool).toHaveBeenCalledTimes(2); }
    expect(hub.callTool.mock.calls.length).toBeLessThanOrEqual(5);
    expect(queue()[0].status).toBe("failed");
    expect(new Set(hub.callTool.mock.calls.map((c) => c[2].event_id)).size).toBe(1);
  });

  it("does not repeat an unclear send after 47 hours", async () => {
    await post();
    hub.callTool.mockRejectedValue(new HubError(200, "unknown: x"));
    await send();
    await send({ now: () => Date.now() + 2 * DAY });
    expect(hub.callTool).toHaveBeenCalledTimes(1);
    expect(queue()[0]).toMatchObject({ status: "failed", reason: "no_answer" });
  });

  it("a run that died mid-send is picked up again after 10 minutes, not before", async () => {
    await post();
    Object.assign(queue()[0], { status: "sending", attempts: 1, locked_at: ago(60_000), first_attempt_at: ago(60_000) });
    await send();
    expect(hub.callTool).not.toHaveBeenCalled();
    queue()[0].locked_at = ago(11 * 60_000);
    await send();
    expect(queue()[0]).toMatchObject({ status: "sent", attempts: 2 });
  });

  it("a rejected event fails for good and the next one still goes", async () => {
    await post({ event_time: ago(2 * HOUR) }); await post({ dedup_key: "e2" });
    hub.callTool.mockRejectedValueOnce(new HubError(200, `rejected: Meta did not accept this event (code 100).`));
    expect(await send()).toMatchObject({ sent: 1, failed: 1, left: 0 });
    expect(queue().map((q) => [q.status, q.reason])).toEqual([["failed", "rejected"], ["sent", null]]);
  });

  it("setup problems stop the run, do not use up tries and store only a fixed word", async () => {
    for (const [msg, status, reason] of [
      ["forbidden: this dataset is not connected to the ad account.", 200, "wrong_dataset"], ["permission: EAAsecret", 200, "no_permission"],
      ["You do not have access to this account.", 200, "no_account"], ["Sending lead results to Meta is not enabled on this platform.", 200, "platform_off"], ["Unknown tool", 404, "platform_off"],
    ] as const) {
      db.tables.meta_feedback_queue = []; db.tables.conversion_events = []; hub.callTool.mockReset().mockRejectedValue(new HubError(status, msg));
      await post(); await post({ dedup_key: "e2" });
      expect(await send(), msg).toMatchObject({ sent: 0, failed: 0, left: 2, problem: reason });
      expect(hub.callTool).toHaveBeenCalledTimes(1);
      expect(queue().map((q) => q.status)).toEqual(["waiting", "waiting"]);
      expect(queue().some((q) => q.reason === reason && q.attempts === 0)).toBe(true);
      expect(JSON.stringify(queue())).not.toContain("EAA");
    }
  });
});

describe("owner routes", () => {
  const ON = { enabled: true, dataset_id: "55555", external_id: "act_111", people_agreed: true };
  const put = (b: unknown, id = CA) => call(PUT, "revenue/meta", id, { method: "PUT", body: b });
  const now = (id = CA) => call(sendRoute, "revenue/meta/send", id, { method: "POST" });

  it("owner only, own clients only, signed in only", async () => {
    for (const [user, id, want] of [[null, CA, 401], [UA_MEMBER, CA, 403], [UB_OWNER, CA, 404], [UA_OWNER, CB, 404]] as const) {
      state.user = user;
      expect((await call(GET, "revenue/meta", id)).status).toBe(want);
      expect((await put(ON, id)).status).toBe(want);
      expect((await now(id)).status).toBe(want);
    }
    db.rows("memberships")[0].role = "manager"; state.user = UA_OWNER;
    expect((await put(ON)).status).toBe(403);
    expect((await now()).status).toBe(403);
    expect(db.rows("meta_feedback_settings")).toHaveLength(0);
    expect(hub.callTool).not.toHaveBeenCalled();
  });

  it("refuses requests from other sites", async () => {
    for (const [fn, method] of [[PUT, "PUT"], [sendRoute, "POST"]] as const) {
      expect((await fn(new Request("http://localhost/x", { method, headers: { origin: "https://evil.example" }, body: "{}" }), params({ clientId: CA }))).status).toBe(403);
    }
  });

  it("turning on needs a numeric dataset, this client's account and the agreement", async () => {
    for (const b of [{ ...ON, people_agreed: false }, { ...ON, people_agreed: undefined }, { ...ON, dataset_id: "abc" }, { ...ON, dataset_id: "12" }, { ...ON, extra: 1 }, { enabled: true }, {}]) expect((await put(b)).status, JSON.stringify(b)).toBe(400);
    expect((await put({ ...ON, external_id: "act_999777" })).status).toBe(404);
    expect(db.rows("meta_feedback_settings")).toHaveLength(0);
    const r = await put(ON);
    expect(r.status).toBe(200);
    expect(await r.json()).toMatchObject({ available: true, enabled: true, dataset_id: "55555", accounts: ["act_111"] });
    expect(db.rows("meta_feedback_settings")[0]).toMatchObject({ client_id: CA, tenant_id: TA, confirmed_by: UA_OWNER });
    expect(await (await put({ enabled: false })).json()).toMatchObject({ enabled: false, dataset_id: "55555" });
  });

  it("a demo client cannot be switched on", async () => {
    db.rows("clients")[0].is_demo = true;
    expect((await put(ON)).status).toBe(409);
  });

  it("shows counts with reasons, this client's only", async () => {
    settings({ no_consent_count: 2, already_sent_count: 1 });
    await post(); await post({ dedup_key: "e2", meta_lead_id: null });
    queue().push({ client_id: CB, status: "sent", reason: null });
    const b = await (await call(GET, "revenue/meta")).json();
    expect(b.counts).toEqual({ sent: 0, waiting: 1, failed: 0, skipped: { no_lead_id: 1, no_consent: 2, already_sent: 1 }, last_problem: null });
    expect(JSON.stringify(b)).not.toContain(LEAD);
  });

  it("says plainly when the migration has not been run or the platform is off", async () => {
    state.missing.add("meta_feedback_settings");
    expect(await (await call(GET, "revenue/meta")).json()).toMatchObject({ available: false, enabled: false });
    expect((await put(ON)).status).toBe(409);
    delete process.env.ENABLE_META_CAPI;
    expect((await now()).status).toBe(409);
  });

  it("Send now sends what is waiting", async () => {
    settings(); await post();
    expect(await (await now()).json()).toMatchObject({ sent: 1, left: 0 });
  });
});

describe("scheduler route", () => {
  const hit = (secret?: string) => cron(new Request("http://localhost/api/cron/meta-feedback", { method: "POST", headers: secret ? { "x-cron-secret": secret } : {} }));
  it("is protected like the autopilot one", async () => {
    expect((await hit()).status).toBe(401);
    expect((await hit("wrong")).status).toBe(401);
    expect((await cronGet()).status).toBe(405);
    delete process.env.CRON_SECRET;
    expect((await hit("cron-secret-123")).status).toBe(404);
  });
  it("sends for every switched-on client under its own agency, and one failure does not stop the rest", async () => {
    settings(); settings({ client_id: CB, tenant_id: TB, external_id: "act_999777", dataset_id: "77777" });
    await post(); await post({}, CB);
    hub.callTool.mockImplementation(async (tenant: string) => { if (tenant === TA) throw new HubError(200, "forbidden: x"); return { ok: true }; });
    expect(await (await hit("cron-secret-123")).json()).toMatchObject({ enabled: true, clients: 2, sent: 1, errors: 1 });
    expect(hub.callTool.mock.calls.map((c) => [c[0], c[2].external_id, c[2].dataset_id]).sort()).toEqual([[TA, "act_111", "55555"], [TB, "act_999777", "77777"]]);
  });
  it("does nothing when switched off or before the migration", async () => {
    settings(); await post();
    state.missing.add("meta_feedback_settings");
    expect(await runMetaFeedback(svc())).toMatchObject({ clients: 0, errors: 0 });
    state.missing.clear();
    delete process.env.ENABLE_META_CAPI;
    expect(await (await hit("cron-secret-123")).json()).toMatchObject({ enabled: false, sent: 0 });
    expect(hub.callTool).not.toHaveBeenCalled();
  });
});
