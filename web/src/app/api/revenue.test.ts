import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { seedDb, req, params, UA_OWNER, UA_MEMBER, UB_OWNER, CA, CB, TA, TB } from "@/test/harness";
import type { FakeDb } from "@/test/fakeDb";
import { deriveSecret } from "@/lib/revenue/webhook";

const state = vi.hoisted(() => ({ db: null as any, user: null as string | null }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => state.db.session(state.user) }));
vi.mock("@/lib/supabase/service", () => ({ createServiceClient: () => ({ from: (t: string) => state.db.from(t) }) }));
const hub = vi.hoisted(() => ({ callTool: vi.fn() }));
vi.mock("@/lib/hub", () => {
  class HubError extends Error {
    status: number;
    constructor(status: number, m: string) { super(m); this.status = status; }
  }
  return { HubError, callTool: hub.callTool };
});

import { GET as revenueGet } from "./clients/[clientId]/revenue/route";
import { GET as settingsGet, PUT as settingsPut } from "./clients/[clientId]/revenue/settings/route";

const KEY = "entylo-master-key-for-tests-0123456789";
let db: FakeDb;
const Q = "?from=2026-12-01&to=2026-12-07";
const call = (fn: any, path: string, id = CA, init: { method?: string; body?: unknown } = {}) =>
  fn(req(`/api/clients/${id}/${path}`, init), params({ clientId: id }));
let evId = 0;
const ev = (o: Record<string, unknown>) => db.rows("conversion_events").push({
  id: `e${++evId}`, tenant_id: TA, client_id: CA, source: "entylo", dedup_key: `k${evId}`, event_name: "lead", event_time: "2026-12-03T10:00:00.000Z",
  ad_id: null, campaign_id: null, adset_id: null, revenue: null, currency: null, ...o,
});
const perf = (level: string) => level === "campaign"
  ? { currency: "INR", rows: [{ id: "C1", campaign_id: "C1", name: "Campaign One", spend: 1000, impressions: 10000, link_clicks: 100 }] }
  : { currency: "INR", rows: [{ id: "AD1", ad_id: "AD1", campaign_id: "C1", name: "Ad One", spend: 1000, impressions: 10000, link_clicks: 100 }] };

beforeEach(() => {
  db = seedDb();
  state.db = db;
  state.user = UA_OWNER;
  evId = 0;
  process.env.ENTYLO_WEBHOOK_MASTER_KEY = KEY;
  hub.callTool.mockReset().mockImplementation(async (_t: string, _tool: string, args: { level: string }) => perf(args.level));
});
afterEach(() => { delete process.env.ENTYLO_WEBHOOK_MASTER_KEY; });

describe("GET revenue", () => {
  it("401 signed out, 404 for another agency's client (hub untouched), 400 for bad dates", async () => {
    state.user = null;
    expect((await call(revenueGet, "revenue" + Q)).status).toBe(401);
    state.user = UA_OWNER;
    expect((await call(revenueGet, "revenue" + Q, CB)).status).toBe(404);
    expect(hub.callTool).not.toHaveBeenCalled();
    for (const q of ["", "?from=2026-12-01", "?from=bad&to=2026-12-07", "?from=2026-12-09&to=2026-12-01", "?from=2020-01-01&to=2026-12-01"]) {
      expect((await call(revenueGet, "revenue" + q)).status, q).toBe(400);
    }
  });

  it("a member can read; spend from the ad platform joins ENTYLO outcomes for the same client and days", async () => {
    state.user = UA_MEMBER;
    for (let i = 0; i < 4; i++) ev({ event_name: "lead", ad_id: "AD1" });
    ev({ event_name: "sale", ad_id: "AD1", revenue: 5000, currency: "INR" });
    ev({ event_name: "lead", campaign_id: "C1" });
    ev({ event_name: "lead", ad_id: "AD1", event_time: "2026-11-20T10:00:00.000Z" });       // before the window
    ev({ event_name: "sale", ad_id: "AD1", revenue: 999999, currency: "INR", client_id: CB, tenant_id: TB });   // another client
    const r = await call(revenueGet, "revenue" + Q);
    expect(r.status).toBe(200);
    const b = await r.json();
    expect(b.ad_account).toBe(true);
    expect(b.currency).toBe("INR");
    expect(b.rows).toHaveLength(1);
    expect(b.rows[0]).toMatchObject({ campaign_id: "C1", name: "Campaign One", spend: 1000, leads: 5, sales: 1, revenue: 5000, cpl: 200, cost_per_sale: 1000, roas: 5 });
    expect(b.totals.revenue).toBe(5000);
    expect(b.reconcile.total_events).toBe(6);
    expect(b.window).toEqual({ from: "2026-12-01", to: "2026-12-07" });
  });

  it("works without an ad account: events are shown as unattributed and a warning says why", async () => {
    db.tables.client_accounts = [];
    ev({ event_name: "lead", ad_id: "AD1" });
    const r = await call(revenueGet, "revenue" + Q);
    expect(r.status).toBe(200);
    const b = await r.json();
    expect(b.ad_account).toBe(false);
    expect(b.rows).toEqual([]);
    expect(b.reconcile.unattributed_events).toBe(1);
    expect(b.warnings.join(" ")).toMatch(/No ad account/);
    expect(hub.callTool).not.toHaveBeenCalled();
  });

  it("502 with a plain message on hub failure, nothing internal", async () => {
    hub.callTool.mockRejectedValue(new Error("secret internal detail 10.0.0.9"));
    const r = await call(revenueGet, "revenue" + Q);
    expect(r.status).toBe(502);
    expect(JSON.stringify(await r.json())).not.toMatch(/secret|10\.0/);
  });
});

describe("GET/PUT revenue settings", () => {
  it("owner only: members get 403 and never see a secret", async () => {
    state.user = UA_MEMBER;
    const g = await call(settingsGet, "revenue/settings");
    expect(g.status).toBe(403);
    expect(await g.text()).not.toContain(deriveSecret(KEY, CA, 1));
    expect((await call(settingsPut, "revenue/settings", CA, { method: "PUT", body: { enabled: true } })).status).toBe(403);
    expect(db.rows("revenue_settings")).toHaveLength(0);
  });

  it("404 for another agency's client on both verbs", async () => {
    expect((await call(settingsGet, "revenue/settings", CB)).status).toBe(404);
    expect((await call(settingsPut, "revenue/settings", CB, { method: "PUT", body: { enabled: true } })).status).toBe(404);
    expect(db.rows("revenue_settings")).toHaveLength(0);
  });

  it("owner reads the defaults, the webhook url and the derived secret, uncached", async () => {
    const r = await call(settingsGet, "revenue/settings");
    expect(r.status).toBe(200);
    expect(r.headers.get("cache-control")).toBe("no-store");
    const b = await r.json();
    expect(b).toMatchObject({ enabled: false, secret_version: 1, configured: true, secret: deriveSecret(KEY, CA, 1) });
    expect(b.webhook_url).toBe("http://localhost/api/webhooks/entylo");
  });

  it("builds the webhook url from the forwarded host and protocol (https on Vercel)", async () => {
    const r = await settingsGet(new Request(`http://localhost/api/clients/${CA}/revenue/settings`, { headers: { "x-forwarded-host": "app.example.com", "x-forwarded-proto": "https" } }), params({ clientId: CA }));
    expect((await r.json()).webhook_url).toBe("https://app.example.com/api/webhooks/entylo");
  });

  it("without the master key the secret is null and configured is false", async () => {
    delete process.env.ENTYLO_WEBHOOK_MASTER_KEY;
    const b = await (await call(settingsGet, "revenue/settings")).json();
    expect(b).toMatchObject({ configured: false, secret: null });
  });

  it("PUT enable then disable; the response never contains the secret", async () => {
    const on = await call(settingsPut, "revenue/settings", CA, { method: "PUT", body: { enabled: true } });
    expect(on.status).toBe(200);
    const text = await on.text();
    expect(JSON.parse(text)).toEqual({ enabled: true, secret_version: 1 });
    expect(text).not.toContain(deriveSecret(KEY, CA, 1));
    expect(db.rows("revenue_settings")[0]).toMatchObject({ client_id: CA, tenant_id: TA, enabled: true, secret_version: 1 });
    await call(settingsPut, "revenue/settings", CA, { method: "PUT", body: { enabled: false } });
    expect(db.rows("revenue_settings")[0].enabled).toBe(false);
    expect(db.rows("revenue_settings")).toHaveLength(1);
  });

  it("rotate bumps the version, changes the secret and keeps enabled as it was", async () => {
    await call(settingsPut, "revenue/settings", CA, { method: "PUT", body: { enabled: true } });
    const before = (await (await call(settingsGet, "revenue/settings")).json()).secret;
    const r = await call(settingsPut, "revenue/settings", CA, { method: "PUT", body: { rotate: true } });
    expect(await r.json()).toEqual({ enabled: true, secret_version: 2 });
    const after = (await (await call(settingsGet, "revenue/settings")).json()).secret;
    expect(after).toBe(deriveSecret(KEY, CA, 2));
    expect(after).not.toBe(before);
  });

  it("400 for empty, unknown or malformed bodies", async () => {
    for (const body of [{}, { rotate: false }, { enabled: "yes" }, { enabled: true, extra: 1 }, { secret_version: 9 }, [], "x"]) {
      expect((await call(settingsPut, "revenue/settings", CA, { method: "PUT", body })).status, JSON.stringify(body)).toBe(400);
    }
    expect(db.rows("revenue_settings")).toHaveLength(0);
  });

  it("refuses a cross-origin PUT and changes nothing", async () => {
    const r = await settingsPut(new Request(`http://localhost/api/clients/${CA}/revenue/settings`, {
      method: "PUT", headers: { "content-type": "application/json", origin: "https://evil.example" }, body: JSON.stringify({ enabled: true }),
    }), params({ clientId: CA }));
    expect(r.status).toBe(403);
    expect(db.rows("revenue_settings")).toHaveLength(0);
  });

  it("another agency's owner cannot change this client", async () => {
    state.user = UB_OWNER;
    expect((await call(settingsPut, "revenue/settings", CA, { method: "PUT", body: { enabled: true } })).status).toBe(404);
  });
});
