import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { seedDb, CA, CB, TA } from "@/test/harness";
import type { FakeDb } from "@/test/fakeDb";
import { deriveSecret, signPayload } from "@/lib/revenue/webhook";

const state = vi.hoisted(() => ({ db: null as any }));
vi.mock("@/lib/supabase/service", () => ({
  createServiceClient: () => ({
    from: (t: string) => state.db.from(t),
    // stand-in for the database function erase_conversion_event (service role only)
    rpc: async (name: string, a: { p_client: string; p_event_name: string; p_dedup_key: string }) => {
      if (name !== "erase_conversion_event") return { data: null, error: { message: "no such function" } };
      if (state.db.rpcFails) return { data: null, error: { message: "boom" } };
      const rows = state.db.rows("conversion_events");
      const keep = rows.filter((r: any) => !(r.client_id === a.p_client && r.event_name === a.p_event_name && r.dedup_key === a.p_dedup_key));
      state.db.tables.conversion_events = keep;
      return { data: rows.length - keep.length, error: null };
    },
  }),
}));

import { POST } from "./webhooks/entylo/route";

const KEY = "entylo-master-key-for-tests-0123456789";
let db: FakeDb;
const T0 = new Date(Date.now() - 3600_000).toISOString();    // fixed, so a retry carries the same event_time
const event = (o: Record<string, unknown> = {}) => ({
  dedup_key: "evt-1", lead_ref: "L-1", campaign_id: "120001", ad_id: "120003", event_name: "sale",
  event_time: T0, revenue: 4500, currency: "INR", consent: true, ...o,
});
let callNo = 0;                                  // every call comes from its own address unless a test says otherwise
const nowSec = () => String(Math.floor(Date.now() / 1000));

function call(body: unknown, o: { client?: string; version?: number; secret?: string; ts?: string; sig?: string | null; raw?: string; headers?: Record<string, string> } = {}) {
  const raw = o.raw ?? JSON.stringify(body);
  const client = o.client ?? CA;
  const ts = o.ts ?? nowSec();
  const secret = o.secret ?? deriveSecret(KEY, client, o.version ?? 1);
  const headers: Record<string, string> = { "content-type": "application/json", "x-entylo-client": client, "x-entylo-timestamp": ts, "x-forwarded-for": `10.${(callNo >> 16) & 255}.${(callNo >> 8) & 255}.${callNo++ & 255}`, ...o.headers };
  if (o.sig !== null) headers["x-entylo-signature"] = o.sig ?? signPayload(secret, ts, raw);
  return POST(new Request("http://localhost/api/webhooks/entylo", { method: "POST", headers, body: raw }));
}
const events = () => db.rows("conversion_events");
const enable = (client = CA, version = 1, tenant = TA) => db.rows("revenue_settings").push({ client_id: client, tenant_id: tenant, enabled: true, secret_version: version });

beforeEach(() => {
  db = seedDb();
  state.db = db;
  db.hooks.conversion_events = (row, rows) =>
    rows.some((r) => r.client_id === row.client_id && r.event_name === row.event_name && r.dedup_key === row.dedup_key) ? { message: "duplicate key value violates unique constraint", code: "23505" } : null;
  process.env.ENTYLO_WEBHOOK_MASTER_KEY = KEY;
  enable();
});
afterEach(() => { delete process.env.ENTYLO_WEBHOOK_MASTER_KEY; });

describe("POST /api/webhooks/entylo: authentication", () => {
  it("503 with a generic message when the master key is missing or too short", async () => {
    delete process.env.ENTYLO_WEBHOOK_MASTER_KEY;
    const r = await call(event());
    expect(r.status).toBe(503);
    expect(JSON.stringify(await r.json())).not.toMatch(/master|key|secret/i);
    process.env.ENTYLO_WEBHOOK_MASTER_KEY = "short";
    expect((await call(event())).status).toBe(503);
  });

  it("every authentication failure gives the same 401 and body (no oracle)", async () => {
    db.rows("revenue_settings").push({ client_id: CB, tenant_id: "t2", enabled: false, secret_version: 1 });
    const cases = [
      await call(event(), { sig: null }),                                      // no signature
      await call(event(), { sig: "sha256=" + "0".repeat(64) }),                // wrong signature
      await call(event(), { ts: String(Math.floor(Date.now() / 1000) - 400) }), // stale timestamp
      await call(event(), { ts: "abc" }),                                      // junk timestamp
      await call(event(), { client: "not-a-uuid" }),                           // bad client id
      await call(event(), { client: "99999999-9999-4999-8999-999999999999" }), // unknown client
      await call(event(), { client: CB }),                                     // known client, disabled
      await call(event(), { secret: deriveSecret(KEY, CA, 2) }),               // wrong secret version
    ];
    const bodies = await Promise.all(cases.map((r) => r.text()));
    for (const r of cases) expect(r.status).toBe(401);
    expect(new Set(bodies).size).toBe(1);
    expect(events()).toHaveLength(0);
  });

  it("a tampered body fails the signature", async () => {
    const ts = nowSec();
    const sig = signPayload(deriveSecret(KEY, CA, 1), ts, JSON.stringify(event()));
    expect((await call(event({ revenue: 999999 }), { ts, sig })).status).toBe(401);
    expect(events()).toHaveLength(0);
  });

  it("a signature made with client A's secret cannot post for client B", async () => {
    enable(CB, 1, "t2");
    expect((await call(event(), { client: CB, secret: deriveSecret(KEY, CA, 1) })).status).toBe(401);
  });

  it("rotating the secret (version bump) kills the old secret at once", async () => {
    db.rows("revenue_settings")[0].secret_version = 2;
    expect((await call(event(), { version: 1 })).status).toBe(401);
    expect((await call(event(), { version: 2 })).status).toBe(201);
  });

  it("413 for a body over 32 KB, 401-free and nothing stored", async () => {
    const r = await call(null, { raw: JSON.stringify(event({ dedup_key: "x".repeat(40_000) })) });
    expect(r.status).toBe(413);
    expect(events()).toHaveLength(0);
  });
});

describe("POST /api/webhooks/entylo: events", () => {
  it("stores a signed, consented event with the tenant taken from our settings, not the body", async () => {
    const r = await call(event());
    expect(r.status).toBe(201);
    expect(await r.json()).toEqual({ ok: true });
    expect(events()).toHaveLength(1);
    expect(events()[0]).toMatchObject({ tenant_id: TA, client_id: CA, source: "entylo", dedup_key: "evt-1", event_name: "sale", revenue: 4500, currency: "INR", ad_id: "120003" });
  });

  it("a body that tries to set tenant or client is refused as an unknown field", async () => {
    const r = await call(event({ tenant_id: "t2", client_id: CB }));
    expect(r.status).toBe(422);
    expect((await r.json()).fields.sort()).toEqual(["client_id", "tenant_id"]);
    expect(events()).toHaveLength(0);
  });

  it("a repeated dedup_key (or a replayed request) is a harmless duplicate", async () => {
    expect((await call(event())).status).toBe(201);
    const again = await call(event());
    expect(again.status).toBe(200);
    expect(await again.json()).toEqual({ ok: true, duplicate: true });
    expect(events()).toHaveLength(1);
  });

  it("unknown or personal fields give 422 naming the fields, never the values, and store nothing", async () => {
    const r = await call(event({ email: "raj@example.com", patient_name: "Raj Kumar", diagnosis: "secret" }));
    expect(r.status).toBe(422);
    const text = await r.text();
    expect(JSON.parse(text).fields.sort()).toEqual(["diagnosis", "email", "patient_name"]);
    expect(text).not.toContain("raj@example.com");
    expect(text).not.toContain("Raj Kumar");
    expect(events()).toHaveLength(0);
  });

  it("422 for invalid values, naming the field", async () => {
    const r = await call(event({ revenue: -5 }));
    expect(r.status).toBe(422);
    expect((await r.json()).fields).toContain("revenue");
    expect((await call(event({ lead_ref: "9876543210" }))).status).toBe(422);
    expect((await call(event({ event_name: "refund" }))).status).toBe(422);
  });

  it("422 when the body is not a single JSON object; 400 when it is not JSON", async () => {
    expect((await call([event()])).status).toBe(422);
    expect((await call(null, { raw: "not json {" })).status).toBe(400);
  });

  it("the same dedup_key with a different amount, currency or time is a 409 conflict; the first event is kept", async () => {
    const first = event();
    expect((await call(first)).status).toBe(201);
    for (const change of [{ revenue: 9999 }, { currency: "USD" }, { event_time: new Date(Date.now() - 7200_000).toISOString() }]) {
      const r = await call(event(change));
      expect(r.status).toBe(409);
      expect(await r.json()).toEqual({ error: "conflict" });
    }
    expect(events()).toHaveLength(1);
    expect(events()[0]).toMatchObject({ revenue: 4500, currency: "INR" });
    expect((await call(first)).status).toBe(200);        // the identical retry is still a harmless duplicate
  });

  it("the same dedup_key under a different event_name is a separate event", async () => {
    expect((await call(event({ event_name: "lead", revenue: undefined, currency: undefined }))).status).toBe(201);
    expect((await call(event())).status).toBe(201);
    expect(events()).toHaveLength(2);
  });

  it("without consent and nothing stored the event is acknowledged and nothing is kept", async () => {
    const r = await call(event({ consent: false }));
    expect(r.status).toBe(202);
    expect(await r.json()).toEqual({ accepted: true, stored: false });
    expect(events()).toHaveLength(0);
  });

  it("consent withdrawn erases that one stored event (and only it)", async () => {
    expect((await call(event())).status).toBe(201);
    expect((await call(event({ dedup_key: "evt-keep" }))).status).toBe(201);
    enable(CB, 1, "t2");
    expect((await call(event({ dedup_key: "evt-1" }), { client: CB })).status).toBe(201);
    const r = await call(event({ consent: false }));
    expect(r.status).toBe(202);
    expect(await r.json()).toEqual({ accepted: true, stored: false, erased: true });
    expect(events().map((e: any) => `${e.client_id}:${e.dedup_key}`).sort()).toEqual([`${CA}:evt-keep`, `${CB}:evt-1`].sort());
  });

  it("erasing needs a valid signature like everything else", async () => {
    expect((await call(event())).status).toBe(201);
    expect((await call(event({ consent: false }), { sig: "sha256=" + "0".repeat(64) })).status).toBe(401);
    expect(events()).toHaveLength(1);
  });

  it("a failing erase is a generic 500, not a silent success", async () => {
    expect((await call(event())).status).toBe(201);
    (db as any).rpcFails = true;
    expect((await call(event({ consent: false }))).status).toBe(500);
    expect(events()).toHaveLength(1);
  });

  it("consent does not excuse a forbidden field", async () => {
    expect((await call(event({ consent: false, phone: "9876543210" }))).status).toBe(422);
  });

  it("a database failure is a generic 500", async () => {
    db.hooks.conversion_events = () => ({ message: "connection to 10.0.0.5 refused: password=hunter2" });
    const r = await call(event());
    expect(r.status).toBe(500);
    const text = await r.text();
    expect(text).not.toMatch(/10\.0\.0\.5|hunter2|password/);
  });

  it("responses never contain the secret, the signature or the event content", async () => {
    const secret = deriveSecret(KEY, CA, 1);
    for (const r of [await call(event()), await call(event()), await call(event({ consent: false, dedup_key: "evt-2" })), await call(event({ foo: 1 })), await call(event(), { sig: null })]) {
      const text = await r.text();
      expect(text).not.toContain(secret);
      expect(text).not.toContain("sha256=");
      expect(text).not.toContain("evt-1");
      expect(text).not.toContain("4500");
    }
  });
});

describe("POST /api/webhooks/entylo: rate limit", () => {
  const ip = (n: number) => ({ "x-forwarded-for": `203.0.113.${n}, 10.0.0.1` });

  it("429 for one network address after too many requests, before any database work", async () => {
    let last = 0;
    for (let i = 0; i < 70; i++) last = (await call(event(), { sig: null, headers: ip(7) })).status;
    expect(last).toBe(429);
    expect((await call(event(), { headers: ip(8) })).status).toBe(201);         // another address is unaffected
  });

  it("unsigned requests naming a victim client do not use up the victim's allowance", async () => {
    for (let i = 0; i < 59; i++) await call(event(), { sig: null, headers: ip(100 + (i % 50)) });       // spread over many addresses
    for (let i = 0; i < 300; i++) await call(event(), { sig: null, headers: ip(100 + (i % 50)) });
    const ok = await call(event({ dedup_key: "after-attack" }), { headers: ip(200) });
    expect(ok.status).toBe(201);
  });

  it("signed requests are limited per client", async () => {
    let last = 0;
    for (let i = 0; i < 130; i++) last = (await call(event({ dedup_key: `k-${i}` }), { headers: ip(i % 250) })).status;
    expect(last).toBe(429);
  });
});
