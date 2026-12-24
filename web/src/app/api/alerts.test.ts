import { createHmac } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CA, CB, TA, TB, UA_MEMBER, UA_OWNER, UB_OWNER, params, req, seedDb } from "@/test/harness";

const state = vi.hoisted(() => ({ db: null as any, user: null as string | null }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => state.db.session(state.user) }));
vi.mock("@/lib/supabase/service", () => ({ createServiceClient: () => state.db }));
const hub = vi.hoisted(() => ({ callTool: vi.fn() }));
vi.mock("@/lib/hub", () => {
  class HubError extends Error { status: number; constructor(status: number, m: string) { super(m); this.status = status; } }
  return { HubError, callTool: hub.callTool };
});
const net = vi.hoisted(() => ({ post: vi.fn() }));
vi.mock("@/lib/safe-fetch/safe-post", async (orig) => ({ ...(await orig<object>()), safePostJson: net.post }));

import { GET as alertsGet } from "./clients/[clientId]/alerts/route";
import { PUT as alertPut } from "./clients/[clientId]/alerts/[alertId]/route";
import { POST as seenPost } from "./clients/[clientId]/alerts/seen/route";
import { POST as rulePost } from "./clients/[clientId]/alerts/rules/route";
import { DELETE as ruleDelete, PUT as rulePut } from "./clients/[clientId]/alerts/rules/[ruleId]/route";
import { POST as checkPost } from "./clients/[clientId]/check/route";
import { GET as setGet, PUT as setPut } from "./alerts/settings/route";
import { DELETE as tgDelete, POST as tgPost, PUT as tgPut } from "./alerts/telegram/route";
import { GET as cronGet, POST as cronPost } from "./cron/checks/route";
import { deliverForTenant } from "@/lib/alerts/deliver";
import { EMPTY_RULE, starters } from "@/lib/alerts/rules";
import { webhookSecret } from "@/lib/reports/webhook";
import { HubError } from "@/lib/hub";
import { runChecks } from "@/lib/overview/checks";
import { loadOverview, urgency } from "@/lib/overview/load";

const NOW = new Date("2026-12-24T06:00:00Z");          // 11:30 in India
const later = (min: number, from = NOW) => new Date(from.getTime() + min * 60_000);
const TOKEN = "123456789:" + "A".repeat(35);
const ad = (id: string, spend: number, leads: number, o: object = {}) => ({
  id, ad_id: id, name: `Ad ${id}`, campaign_id: "c1", adset_id: "s1", spend, impressions: 40000, link_clicks: 600, purchases: 0, purchase_value: 0, leads, frequency: 1.8, reach: 22000, ...o,
});
const call = (fn: any, method = "GET", body?: unknown, id = CA, extra: object = {}) => fn(req(`/x`, { method, body }), params({ clientId: id, ...extra }));
const cron = (secret = "s3cret-s3cret") => cronPost(new Request("http://localhost/api/cron/checks", { method: "POST", headers: { "x-cron-secret": secret } }));
const NO_LEADS = starters(true)[1].rule;                // 2 times the target with no lead, 7 days, per ad
const addRule = (o: object = {}, clientId = CA, tenantId = TA) => {
  const r = { id: crypto.randomUUID(), tenant_id: tenantId, client_id: clientId, created_at: NOW.toISOString(), ...NO_LEADS, ...o };
  state.db.rows("alert_rules").push(r);
  return r;
};
const live = () => state.db.rows("alerts").filter((a: any) => a.status !== "closed");
const snap = (id = CA) => state.db.rows("client_snapshots").find((s: any) => s.client_id === id);
const missing = (tables: string[]) => {
  const real = state.db.from.bind(state.db);
  state.db.from = (t: string) => {
    if (!tables.includes(t)) return real(t);
    const q: any = new Proxy({}, { get: (_x, k) => (k === "then" ? (res: any) => Promise.resolve({ data: null, error: { message: "nope", code: "PGRST205" } }).then(res) : () => q) });
    return q;
  };
};
const TABLES = ["client_snapshots", "alert_rules", "alerts", "alert_settings", "alert_deliveries"];
const dup = { code: "23505", message: "duplicate key" };
const telegram = vi.fn();                                // (method, body) => { status, body }

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: NOW });
  state.db = seedDb(); state.user = UA_OWNER;
  for (const c of state.db.rows("clients")) c.business_type = "lead_gen";
  for (const id of [CA, CB]) state.db.rows("targets").push({ client_id: id, metric: "cpl", min_value: null, max_value: 400 });
  state.db.hooks.client_snapshots = (r: any, rows: any[]) => (rows.some((x) => x.client_id === r.client_id) ? dup : null);
  state.db.hooks.alerts = (r: any, rows: any[]) => (rows.some((x) => x.rule_id === r.rule_id && x.ad_id === r.ad_id && x.day === r.day) ? dup : null);
  hub.callTool.mockReset().mockResolvedValue({ currency: "INR", rows: [ad("empty", 3000, 0), ad("good", 9000, 30)] });
  net.post.mockReset().mockResolvedValue(200);
  telegram.mockReset().mockReturnValue({ status: 200, body: { ok: true, result: {} } });
  vi.stubGlobal("fetch", vi.fn(async (url: string, init: any) => {
    expect(url.startsWith(`https://api.telegram.org/bot${TOKEN}/`)).toBe(true);
    const r = telegram(url.split("/").pop(), JSON.parse(init.body));
    return new Response(JSON.stringify(r.body), { status: r.status });
  }));
  Object.assign(process.env, { CRON_SECRET: "s3cret-s3cret", REPORT_WEBHOOK_MASTER_KEY: "k".repeat(20), TELEGRAM_BOT_TOKEN: TOKEN });
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); for (const k of ["CRON_SECRET", "REPORT_WEBHOOK_MASTER_KEY", "TELEGRAM_BOT_TOKEN", "APP_URL"]) delete process.env[k]; });

describe("sign-in, tenant, role and origin", () => {
  const id = "d0000000-0000-4000-8000-000000000001";
  const routes: [string, any, string, unknown][] = [
    ["check", checkPost, "POST", {}], ["rule POST", rulePost, "POST", EMPTY_RULE], ["rule PUT", rulePut, "PUT", EMPTY_RULE], ["rule DELETE", ruleDelete, "DELETE", undefined],
    ["alert PUT", alertPut, "PUT", { status: "seen" }], ["seen", seenPost, "POST", {}],
  ];
  it.each(routes)("%s", async (_n, fn, method, body) => {
    const go = () => call(fn, method, body, CA, { ruleId: id, alertId: id });
    state.user = null; expect((await go()).status).toBe(401);
    state.user = UB_OWNER; expect((await go()).status).toBe(404);
    state.user = UA_MEMBER; expect((await go()).status).toBe(403);
    state.user = UA_OWNER;
    const evil = new Request("http://localhost/x", { method, headers: { origin: "https://evil.example" }, body: body === undefined ? undefined : JSON.stringify(body) });
    expect((await fn(evil, params({ clientId: CA, ruleId: id, alertId: id }))).status).toBe(403);
    expect(hub.callTool).not.toHaveBeenCalled();
    for (const t of TABLES) expect(state.db.rows(t)).toHaveLength(0);
  });
  it("a manager may edit rules and check, but not decide where alerts go", async () => {
    state.db.rows("memberships").find((m: any) => m.user_id === UA_MEMBER).role = "manager"; state.user = UA_MEMBER;
    expect((await call(rulePost, "POST", EMPTY_RULE)).status).toBe(201);
    expect((await call(checkPost, "POST")).status).toBe(200);
    for (const [fn, m] of [[setGet, "GET"], [setPut, "PUT"], [tgPost, "POST"], [tgPut, "PUT"], [tgDelete, "DELETE"]] as [any, string][]) expect((await fn(req("/x", { method: m, body: m === "GET" ? undefined : {} }))).status).toBe(403);
  });
  it("readers see their own client's alerts only", async () => {
    addRule(); await runChecks(state.db, NOW);
    state.user = UA_MEMBER;
    const r = await (await call(alertsGet)).json();
    expect(r).toMatchObject({ set_up: true, can_edit: false, is_owner: false, has_target: true });
    expect(r.alerts).toEqual([expect.objectContaining({ ad_name: "Ad empty", status: "open", text: "₹3,000 spent in the last 7 days and no leads." })]);
    expect(JSON.stringify(r)).not.toMatch(/act_|tenant/);
    state.user = UB_OWNER; expect((await call(alertsGet)).status).toBe(404);
  });
});

describe("rules", () => {
  it("are saved, changed, switched off and deleted; another client's rule cannot be touched", async () => {
    const { rule } = await (await call(rulePost, "POST", NO_LEADS)).json();
    expect(state.db.rows("alert_rules")[0]).toMatchObject({ tenant_id: TA, client_id: CA, created_by: UA_OWNER });
    await runChecks(state.db, NOW); expect(live()).toHaveLength(1);
    expect((await call(rulePut, "PUT", { ...NO_LEADS, enabled: false }, CA, { ruleId: rule.id })).status).toBe(200);
    expect(live()).toHaveLength(0); expect(snap().open_alerts).toBe(0);
    // Switched on again the same day: the same alert opens again, once.
    await call(rulePut, "PUT", NO_LEADS, CA, { ruleId: rule.id });
    await runChecks(state.db, later(61)); expect(live()).toHaveLength(1); expect(state.db.rows("alerts")).toHaveLength(1);
    state.user = UB_OWNER;
    expect((await call(rulePut, "PUT", NO_LEADS, CB, { ruleId: rule.id })).status).toBe(404);
    expect((await call(ruleDelete, "DELETE", undefined, CB, { ruleId: rule.id })).status).toBe(404);
    state.user = UA_OWNER;
    expect((await call(ruleDelete, "DELETE", undefined, CA, { ruleId: rule.id })).status).toBe(200);
    expect(state.db.rows("alert_rules")).toHaveLength(0); expect(live()).toHaveLength(0);
  });
  it("20 at most, also when the database is the one that says so; bad input is refused in plain words", async () => {
    for (let i = 0; i < 19; i++) addRule();
    state.db.hooks.alert_rules = () => ({ code: "P0001", message: "alert_rules_limit" });
    expect((await call(rulePost, "POST", NO_LEADS)).status).toBe(409);
    delete state.db.hooks.alert_rules; addRule();
    expect((await call(rulePost, "POST", NO_LEADS)).status).toBe(409);
    const bad = await call(rulePost, "POST", { ...NO_LEADS, period: "today" });
    expect(bad.status).toBe(400); expect((await bad.json()).error).toMatch(/Today is not over yet/);
    expect((await call(rulePost, "POST", { ...NO_LEADS, tenant_id: TB })).status).toBe(400);
  });
});

describe("checks", () => {
  it("one read per date range serves the snapshot and every rule", async () => {
    addRule(); addRule({ ...EMPTY_RULE }); addRule({ metric: "spend", direction: "above", value: 100, unit: "number", min_spend: null, period: "today", scope: "account" });
    state.db.tables.clients = state.db.rows("clients").filter((c: any) => c.id === CA);
    const r = await runChecks(state.db, NOW);
    expect(r).toMatchObject({ clients: 1, checked: 1, errors: 0 });
    expect(hub.callTool.mock.calls.map((c: any) => [c[0], c[1], c[2].date_from, c[2].date_to])).toEqual(expect.arrayContaining([[TA, "meta_ads_insights", "2026-12-17", "2026-12-23"], [TA, "meta_ads_insights", "2026-12-24", "2026-12-24"]]));
    expect(hub.callTool).toHaveBeenCalledTimes(2);
    expect(snap()).toMatchObject({ tenant_id: TA, spend: 12000, results: 30, cost: 400, cost_limit: 400, state: "on_target", problem: null, open_alerts: 3, checked_at: NOW.toISOString() });
  });
  it("at most once an hour by the clock, the ones waiting longest first", async () => {
    await runChecks(state.db, NOW);
    const n = hub.callTool.mock.calls.length;
    expect(await runChecks(state.db, later(30))).toMatchObject({ checked: 0, recent: 2 });
    expect(hub.callTool).toHaveBeenCalledTimes(n);
    snap(CB).attempted_at = later(-300).toISOString();
    hub.callTool.mockClear();
    await runChecks(state.db, later(60));
    expect(hub.callTool.mock.calls.map((c: any) => c[0])).toEqual([TB, TA]);
  });
  it("one broken client keeps its last good numbers and alerts, says why in plain words, and does not stop the others", async () => {
    addRule(); await runChecks(state.db, NOW);
    hub.callTool.mockImplementation(async (t: string) => { if (t === TA) throw new HubError(200, "Meta API error 400: secret detail"); return { currency: "INR", rows: [ad("x", 100, 1)] }; });
    expect(await runChecks(state.db, later(61))).toMatchObject({ checked: 1, unreadable: 1, errors: 0 });
    expect(snap()).toMatchObject({ spend: 12000, state: "on_target", problem: "read_failed", checked_at: NOW.toISOString(), open_alerts: 1 });
    expect(live()).toHaveLength(1); expect(JSON.stringify(state.db.tables)).not.toContain("secret detail");
    hub.callTool.mockRejectedValue(new HubError(200, "Meta API error 400: Error validating access token: Session has expired"));
    await runChecks(state.db, later(122)); expect(snap().problem).toBe("reconnect");
    hub.callTool.mockResolvedValue({ currency: "INR", rows: [] });
    await runChecks(state.db, later(183)); expect(snap()).toMatchObject({ problem: null, state: "no_spend" }); expect(live()).toHaveLength(0);
  });
  it("when only yesterday cannot be read, the rules that need it wait and the rest works", async () => {
    addRule(); addRule({ period: "yesterday", scope: "account", min_spend: null });
    await runChecks(state.db, NOW); expect(live()).toHaveLength(1);                    // the account as a whole has leads
    hub.callTool.mockImplementation(async (_t: string, _n: string, a: any) => (a.date_from === a.date_to ? { currency: "INR", rows: [ad("empty", 500, 0)] } : { currency: "INR", rows: [ad("empty", 3000, 0)] }));
    await runChecks(state.db, later(61)); expect(live()).toHaveLength(2);
    hub.callTool.mockImplementation(async (_t: string, _n: string, a: any) => { if (a.date_from === a.date_to) throw new Error("x"); return { currency: "INR", rows: [ad("good", 3000, 9)] }; });
    await runChecks(state.db, later(122));
    expect(live().map((a: any) => a.ad_id)).toEqual([""]);
  });
  it("one alert per rule, ad and day: closes by itself, opens again, and is replaced the next day", async () => {
    addRule(); await runChecks(state.db, NOW);
    await runChecks(state.db, later(61)); expect(state.db.rows("alerts")).toHaveLength(1);
    hub.callTool.mockResolvedValue({ currency: "INR", rows: [ad("empty", 3000, 5)] });
    await runChecks(state.db, later(122)); expect(state.db.rows("alerts")[0]).toMatchObject({ status: "closed", closed_by: "condition" }); expect(snap().open_alerts).toBe(0);
    hub.callTool.mockResolvedValue({ currency: "INR", rows: [ad("empty", 3000, 0)] });
    await runChecks(state.db, later(183)); expect(state.db.rows("alerts")).toHaveLength(1); expect(live()).toHaveLength(1);
    await runChecks(state.db, later(24 * 60));
    expect(state.db.rows("alerts").map((a: any) => [a.day, a.status, a.closed_by])).toEqual([["2026-12-24", "closed", "newer"], ["2026-12-25", "open", null]]);
  });
  it("closing by hand holds for the day, marking as seen clears the count", async () => {
    addRule(); await runChecks(state.db, NOW);
    const id = live()[0].id;
    state.user = UB_OWNER; expect((await call(alertPut, "PUT", { status: "closed" }, CB, { alertId: id })).status).toBe(409); state.user = UA_OWNER;
    expect(live()).toHaveLength(1);
    expect((await call(seenPost, "POST", {})).status).toBe(200); expect(snap().open_alerts).toBe(0);
    expect((await call(alertPut, "PUT", { status: "closed" }, CA, { alertId: id })).status).toBe(200);
    await runChecks(state.db, later(61)); expect(live()).toHaveLength(0);
    await runChecks(state.db, later(24 * 60)); expect(live()).toHaveLength(1);
  });
  it("stops starting clients when time is up", async () => {
    let t = 0;
    expect(await runChecks(state.db, NOW, () => (t += 26_000))).toMatchObject({ checked: 0, not_reached: 2 });
    expect(hub.callTool).not.toHaveBeenCalled();
  });
  it("without an account or a target it says so, and target rules wait", async () => {
    addRule(); state.db.tables.client_accounts = [];
    await runChecks(state.db, NOW); expect(snap().state).toBe("not_connected"); expect(live()).toHaveLength(0); expect(hub.callTool).not.toHaveBeenCalled();
    state.db.rows("client_accounts").push({ client_id: CA, platform: "meta", external_id: "act_111" }); state.db.tables.targets = [];
    await runChecks(state.db, later(61)); expect(snap().state).toBe("no_target"); expect(live()).toHaveLength(0);
  });
  it("the scheduled route needs its secret, notes the run, and is quiet before the migration", async () => {
    expect((await cron("wrong")).status).toBe(401); expect((await cronGet()).status).toBe(405);
    expect(await (await cron()).json()).toMatchObject({ set_up: true, checked: 2 });
    expect(state.db.rows("cron_heartbeats")).toEqual([expect.objectContaining({ name: "checks" })]);
    missing(TABLES); expect(await (await cron()).json()).toMatchObject({ set_up: false, checked: 0 });
    delete process.env.CRON_SECRET; expect((await cron()).status).toBe(404);
  });
});

describe("check now", () => {
  it("works without a schedule, once in 5 minutes per client, and passes on a plain reason", async () => {
    delete process.env.CRON_SECRET; addRule();
    expect(await (await call(checkPost, "POST")).json()).toEqual({ ok: true, new_alerts: 1, proposals: 0 });
    expect((await call(checkPost, "POST")).status).toBe(429);
    vi.setSystemTime(later(5)); hub.callTool.mockRejectedValue(new Error("secret"));
    const r = await call(checkPost, "POST");
    expect(r.status).toBe(502); expect((await r.json()).error).toBe("Could not read the ad account.");
  });
  it("says which database update is missing", async () => {
    missing(TABLES);
    for (const [fn, m, b] of [[checkPost, "POST", {}], [rulePost, "POST", NO_LEADS], [rulePut, "PUT", NO_LEADS]] as [any, string, unknown][]) {
      const r = await call(fn, m, b, CA, { ruleId: CA });
      expect(r.status).toBe(503); expect((await r.json()).error).toContain("020_overview_alerts.sql");
    }
    expect(await (await call(alertsGet)).json()).toMatchObject({ set_up: false, alerts: [] });
    expect(await (await setGet(req("/x"))).json()).toMatchObject({ set_up: false });
  });
});

describe("suggest pausing", () => {
  it("only sends a proposal to Approvals, once, and never runs anything", async () => {
    addRule({ suggest_pause: true });
    const r = await runChecks(state.db, NOW);
    expect(r.proposals).toBe(1);
    expect(state.db.rows("decisions")).toEqual([expect.objectContaining({ tenant_id: TA, client_id: CA, kind: "pause", ad_id: "empty", status: "pending", created_by: null })]);
    expect(state.db.rows("decisions")[0].payload_hash).toMatch(/^[0-9a-f]{64}$/);
    expect(live()[0]).toMatchObject({ proposal: "sent" });
    expect(hub.callTool.mock.calls.every((c: any) => c[1] === "meta_ads_insights")).toBe(true);
    expect(state.db.rows("action_log")).toHaveLength(0);
    await runChecks(state.db, later(61)); expect(state.db.rows("decisions")).toHaveLength(1);
  });
  it("respects the app's own verdict, its cooldown and a recent rejection", async () => {
    addRule({ suggest_pause: true, min_spend: 1 });
    hub.callTool.mockResolvedValue({ currency: "INR", rows: [ad("young", 450, 0), ad("empty", 3000, 0), ad("no", 3000, 0), ad("good", 9000, 30)] });
    state.db.rows("action_log").push({ client_id: CA, ad_id: "empty", action: "resume", status: "ok", created_at: later(-60).toISOString() });
    state.db.rows("decisions").push({ id: "x", client_id: CA, ad_id: "no", kind: "pause", status: "rejected", rejected_at: later(-600).toISOString(), created_at: later(-700).toISOString() });
    expect((await runChecks(state.db, NOW)).proposals).toBe(0);
    expect(state.db.rows("decisions")).toHaveLength(1);
    const note = Object.fromEntries(live().map((a: any) => [a.ad_id, a.proposal_note]));
    expect(note.empty).toMatch(/resumed in the last 7 days/); expect(note.no).toMatch(/rejected in the last 7 days/); expect(note.young).toMatch(/^Pausing was not suggested/);
  });
  it("a rule that only tells makes no proposal", async () => {
    addRule(); await runChecks(state.db, NOW); expect(state.db.rows("decisions")).toHaveLength(0);
  });
});

describe("delivery", () => {
  const settings = (o: object = {}) => state.db.rows("alert_settings").push({ tenant_id: TA, language: "english", quiet_from: 21, quiet_to: 8, telegram_on: true, telegram_chat: "-100123", webhook_on: false, ...o });
  const hook = () => state.db.rows("report_webhooks").push({ tenant_id: TA, url: "https://hooks.example.com/in", enabled: true, secret_version: 1 });
  const messages = () => telegram.mock.calls.filter((c) => c[0] === "sendMessage").map((c) => c[1]);

  it("many alerts become one plain Telegram message, sent once", async () => {
    settings(); addRule(); process.env.APP_URL = "https://app.example.com";
    hub.callTool.mockResolvedValue({ currency: "INR", rows: [ad("a", 3000, 0, { name: "Reel <b>x</b> https://evil.example" }), ad("b", 2000, 0), ad("good", 9000, 30)] });
    expect(await runChecks(state.db, NOW)).toMatchObject({ sent: 1, send_failed: 0 });
    expect(messages()).toHaveLength(1);
    expect(messages()[0]).toMatchObject({ chat_id: "-100123", link_preview_options: { is_disabled: true } });
    expect(messages()[0]).not.toHaveProperty("parse_mode");
    expect(messages()[0].text).toBe("Ads alert: 2 things to look at\n\nClient A\n- Reel <b>x</b> evil example: ₹3,000 spent in the last 7 days and no leads.\n- Ad b: ₹2,000 spent in the last 7 days and no leads.\n\nhttps://app.example.com/clients");
    await runChecks(state.db, later(61)); expect(messages()).toHaveLength(1);
  });
  it("holds during quiet hours, leaves out what has ended, then sends one message", async () => {
    settings(); addRule();
    const night = new Date("2026-12-24T17:00:00Z");          // 22:30 in India
    hub.callTool.mockResolvedValue({ currency: "INR", rows: [ad("a", 3000, 0), ad("b", 2000, 0), ad("good", 9000, 30)] });
    expect((await runChecks(state.db, night)).sent).toBe(0); expect(messages()).toHaveLength(0); expect(state.db.rows("alert_deliveries")).toHaveLength(0);
    hub.callTool.mockResolvedValue({ currency: "INR", rows: [ad("a", 3000, 0), ad("b", 2000, 9), ad("good", 9000, 30)] });
    expect((await runChecks(state.db, new Date("2026-12-25T02:40:00Z"))).sent).toBe(1);
    expect(messages()).toHaveLength(1); expect(messages()[0].text).toMatch(/1 thing to look at/); expect(messages()[0].text).not.toContain("Ad b");
  });
  it("tries at most 3 times, not at night, and not at all when the bot is blocked", async () => {
    settings(); addRule(); telegram.mockReturnValue({ status: 500, body: { ok: false } });
    expect((await runChecks(state.db, NOW)).send_failed).toBe(1);
    expect(await deliverForTenant(state.db, TA, new Date("2026-12-24T16:00:00Z"))).toEqual({ sent: 0, failed: 0 });
    for (let i = 1; i < 6; i++) await deliverForTenant(state.db, TA, later(30 * i));
    expect(messages()).toHaveLength(3); expect(state.db.rows("alert_deliveries")[0]).toMatchObject({ status: "failed", attempts: 3 });
    telegram.mockReset().mockReturnValue({ status: 403, body: { ok: false } }); state.db.tables.alert_deliveries = []; state.db.tables.alerts = []; snap().attempted_at = later(-999).toISOString();
    await runChecks(state.db, NOW); await deliverForTenant(state.db, TA, later(30)); expect(messages()).toHaveLength(1);
  });
  it("two runs at the same moment send it once", async () => {
    settings(); addRule(); delete process.env.TELEGRAM_BOT_TOKEN; await runChecks(state.db, NOW); process.env.TELEGRAM_BOT_TOKEN = TOKEN;
    const r = await Promise.all([deliverForTenant(state.db, TA, NOW), deliverForTenant(state.db, TA, NOW)]);
    expect(r[0].sent + r[1].sent).toBe(1); expect(messages()).toHaveLength(1);
  });
  it("the agency's own webhook gets one signed message per client", async () => {
    settings({ telegram_on: false, telegram_chat: null, webhook_on: true }); hook(); addRule();
    await runChecks(state.db, NOW);
    expect(net.post).toHaveBeenCalledTimes(1);
    const [url, body, headers] = net.post.mock.calls[0];
    expect(url).toBe("https://hooks.example.com/in");
    expect(JSON.parse(body)).toEqual({ event: "alert", delivery_id: headers["x-report-delivery"], client_id: CA, day: "2026-12-24", language: "english", text: expect.stringContaining("Ad empty") });
    expect(headers["x-report-signature"]).toBe("sha256=" + createHmac("sha256", webhookSecret(TA, 1)!).update(`${headers["x-report-timestamp"]}.${body}`).digest("hex"));
    expect(telegram).not.toHaveBeenCalled();
  });
  it("an agency's alerts never reach another agency, and nothing goes out when no channel is on", async () => {
    settings({ tenant_id: TB }); addRule();
    await runChecks(state.db, NOW);
    expect(live()).toHaveLength(1); expect(messages()).toHaveLength(0); expect(net.post).not.toHaveBeenCalled(); expect(state.db.rows("alert_deliveries")).toHaveLength(0);
  });
  it("the demo client has numbers and alerts without the data service, and sends nothing", async () => {
    settings(); Object.assign(state.db.rows("clients").find((c: any) => c.id === CA), { is_demo: true, created_at: NOW.toISOString() }); state.db.tables.client_accounts = [];
    state.db.tables.clients = state.db.rows("clients").filter((c: any) => c.id === CA);
    const first = (await loadOverview(state.db, TA, NOW)).rows[0];
    expect(first).toMatchObject({ demo: true, noun: "lead" }); expect(first.spend).toBeGreaterThan(0); expect(first.state).not.toBe("not_checked");
    addRule(); expect((await (await call(checkPost, "POST")).json()).new_alerts).toBeGreaterThan(0);
    await runChecks(state.db, later(61));
    expect(hub.callTool).not.toHaveBeenCalled(); expect(messages()).toHaveLength(0);
  });
});

describe("telegram link", () => {
  const start = async () => { telegram.mockImplementation((m) => ({ status: 200, body: { ok: true, result: m === "getMe" ? { username: "ads_bot" } : m === "getUpdates" ? [] : {} } })); const r = await tgPost(req("/x", { method: "POST", body: {} })); return { status: r.status, ...(await r.json()) }; };
  const inbox = (updates: object[]) => telegram.mockImplementation((m, b) => ({ status: 200, body: { ok: true, result: m === "getUpdates" ? (b.offset ? [] : updates) : {} } }));
  const msg = (update_id: number, text: string, id: number) => ({ update_id, message: { text, chat: { id, first_name: "Asha" }, from: { id, first_name: "Asha", username: "asha_phone" } } });
  const finish = () => tgPut(req("/x", { method: "PUT", body: {} }));

  it("stores only the chat id, works once, and never shows the chat to the browser", async () => {
    const { code, bot, status } = await start();
    expect(status).toBe(201); expect(bot).toBe("ads_bot");
    expect(JSON.stringify(state.db.rows("alert_settings"))).not.toContain(code);
    inbox([]); expect((await finish()).status).toBe(404);
    inbox([msg(7, "hello", 5), msg(8, `/start ${code}`, 555001)]);
    expect((await finish()).status).toBe(200);
    expect(state.db.rows("alert_settings")[0]).toMatchObject({ telegram_chat: "555001", telegram_on: true, link_code_hash: null });
    expect(JSON.stringify(state.db.tables)).not.toMatch(/Asha|asha_phone/);
    expect(telegram).toHaveBeenCalledWith("getUpdates", expect.objectContaining({ offset: 9 }));
    const s = await (await setGet(req("/x"))).json();
    expect(s.telegram).toMatchObject({ available: true, linked: true, on: true }); expect(JSON.stringify(s)).not.toContain("555001");
    inbox([msg(9, `/start ${code}`, 666)]); await finish();
    expect(state.db.rows("alert_settings")[0].telegram_chat).toBe("555001");
  });
  it("one agency's look also links the other agency's code to the right agency", async () => {
    const a = await start(); state.user = UB_OWNER; const b = await start();
    inbox([msg(1, `/start ${b.code}`, 222), msg(2, `/start ${a.code}`, 111)]);
    state.user = UA_OWNER; expect((await finish()).status).toBe(200);
    inbox([]); state.user = UB_OWNER; expect((await finish()).status).toBe(200);
    const chat = (t: string) => state.db.rows("alert_settings").find((s: any) => s.tenant_id === t).telegram_chat;
    expect([chat(TA), chat(TB)]).toEqual(["111", "222"]);
  });
  it("an old code does not link, a failing database loses no message, and Telegram's errors stay plain", async () => {
    const { code } = await start();
    vi.setSystemTime(later(16)); inbox([msg(1, code, 5)]); expect((await finish()).status).toBe(404);
    telegram.mockReturnValue({ status: 409, body: { ok: false, description: `bot${TOKEN}` } });
    const r = await finish(); expect(r.status).toBe(409); expect(await r.text()).not.toContain(TOKEN);
    vi.stubGlobal("fetch", vi.fn(async (u: string) => { throw new Error(u); }));
    const f = await finish(); expect(f.status).toBe(502); expect(await f.text()).not.toContain(TOKEN);
  });
  it("is off without the platform's token, and can be disconnected", async () => {
    state.db.rows("alert_settings").push({ tenant_id: TA, telegram_chat: "5", telegram_on: true, language: "english" });
    expect((await tgDelete(req("/x", { method: "DELETE", body: {} }))).status).toBe(200);
    expect(state.db.rows("alert_settings")[0]).toMatchObject({ telegram_chat: null, telegram_on: false });
    expect((await setPut(req("/x", { method: "PUT", body: { telegram_on: true } }))).status).toBe(409);
    delete process.env.TELEGRAM_BOT_TOKEN;
    expect((await tgPost(req("/x", { method: "POST", body: {} }))).status).toBe(409);
  });
});

describe("where alerts go", () => {
  const put = (body: object) => setPut(req("/x", { method: "PUT", body }));
  it("saves hours and language, refuses nonsense and an unready webhook", async () => {
    expect((await put({ quiet_from: 22, language: "english" })).status).toBe(200);
    expect(state.db.rows("alert_settings")[0]).toMatchObject({ tenant_id: TA, quiet_from: 22, language: "english" });
    for (const b of [{}, { quiet_from: 24 }, { quiet_to: 1.5 }, { telegram_chat: "1" }, { language: "french" }]) expect((await put(b)).status).toBe(400);
    expect((await put({ webhook_on: true })).status).toBe(409);
    state.db.rows("report_webhooks").push({ tenant_id: TA, url: "https://h.example.com", enabled: true, secret_version: 1 });
    expect((await put({ webhook_on: true })).status).toBe(200);
  });
});

describe("the clients page", () => {
  it("reads only the stored numbers of its own agency, most urgent first", async () => {
    state.db.tables.clients = state.db.tables.clients.filter((c: any) => c.tenant_id === TB);
    const add = (id: string, o: object) => {
      state.db.rows("clients").push({ id, tenant_id: TA, name: id, currency: id === "usd" ? "USD" : "INR", timezone: "Asia/Kolkata", business_type: "lead_gen" });
      if (o) state.db.rows("client_snapshots").push({ client_id: id, tenant_id: TA, currency: id === "usd" ? "USD" : "INR", result_label: "lead", spend: 1000, results: 5, cost: 200, cost_limit: 400, state: "on_target", problem: null, open_alerts: 0, checked_at: NOW.toISOString(), ...o });
    };
    add("fine", {}); add("over", { cost: 900, state: "over_target" }); add("usd", { cost: 100, cost_limit: 10, state: "over_target" }); add("wasted", { spend: 2000, results: 0, cost: null, state: "no_results" });
    add("alerted", { open_alerts: 2 }); add("broken", { problem: "read_failed" }); add("new", { checked_at: null, state: null, spend: null });
    const { rows, setUp } = await loadOverview(state.db, TA, NOW);
    expect(setUp).toBe(true);
    expect(rows.map((r) => r.id)).toEqual(["usd", "wasted", "over", "broken", "alerted", "new", "fine"]);
    expect(rows.find((r) => r.id === "new")!.state).toBe("not_checked");
    expect(urgency({ ...rows[0], demo: true })).toBeLessThan(0);
    expect(hub.callTool).not.toHaveBeenCalled();
  });
  it("still lists the clients before the migration", async () => {
    missing(TABLES);
    expect(await loadOverview(state.db, TA, NOW)).toMatchObject({ setUp: false, rows: [{ id: CA, state: "not_checked", open_alerts: 0 }] });
  });
});
