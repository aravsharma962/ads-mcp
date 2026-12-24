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
const net = vi.hoisted(() => ({ post: vi.fn(), image: vi.fn() }));
vi.mock("@/lib/safe-fetch/safe-post", async (orig) => ({ ...(await orig<object>()), safePostJson: net.post }));
vi.mock("@/lib/safe-fetch/safe-fetch", async (orig) => ({ ...(await orig<object>()), safeFetchImage: net.image }));

import { DELETE as linkDelete } from "./clients/[clientId]/reports/links/[linkId]/route";
import { GET as linksGet, POST as linksPost } from "./clients/[clientId]/reports/links/route";
import { GET as dailyGet, POST as dailyPost, PUT as dailyPut } from "./clients/[clientId]/reports/daily/route";
import { GET as brandGet, PUT as brandPut } from "./branding/route";
import { GET as hookGet, PUT as hookPut } from "./branding/webhook/route";
import { GET as cronGet, POST as cronPost } from "./cron/daily-summary/route";
import { GET as reportGet } from "./clients/[clientId]/report/route";
import { openLink } from "@/lib/reports/links";
import { deliver, webhookSecret } from "@/lib/reports/webhook";
import { runDaily, yesterdayIn } from "@/lib/reports/daily";

const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]), Buffer.from("IHDR"), Buffer.alloc(20)]);
const NOW = new Date("2026-12-24T03:10:00Z");
const row = (id: string, spend: number, leads: number) => ({
  id, ad_id: id, name: `Ad ${id}`, campaign_id: "c1", adset_id: "s1", spend, impressions: 40000, link_clicks: 600, purchases: 0, purchase_value: 0, leads, frequency: 1.8, reach: 22000,
});
const call = (fn: any, method = "GET", body?: unknown, id = CA) => fn(req(`/api/clients/${id}/x`, { method, body }), params({ clientId: id }));
const missing = (tables: string[]) => {
  const real = state.db.from.bind(state.db);
  state.db.from = (t: string) => {
    if (!tables.includes(t)) return real(t);
    const q: any = new Proxy({}, { get: (_x, k) => (k === "then" ? (res: any) => Promise.resolve({ data: null, error: { message: "nope", code: "PGRST205" } }).then(res) : () => q) });
    return q;
  };
};
const cron = (secret = "s3cret-s3cret") => cronPost(new Request("http://localhost/api/cron/daily-summary", { method: "POST", headers: { "x-cron-secret": secret } }));

beforeEach(() => {
  state.db = seedDb(); state.user = UA_OWNER;
  Object.assign(state.db.rows("clients").find((c: any) => c.id === CA), { business_type: "lead_gen" });
  state.db.rows("targets").push({ client_id: CA, metric: "cpl", min_value: null, max_value: 400 });
  state.db.hooks.daily_summaries = (r: any, rows: any[]) => (rows.some((x) => x.client_id === r.client_id && x.day === r.day) ? { code: "23505", message: "duplicate key" } : null);
  state.db.hooks.report_webhooks = (r: any, rows: any[]) => (rows.some((x) => x.tenant_id === r.tenant_id) ? { code: "23505", message: "duplicate key" } : null);
  hub.callTool.mockReset().mockResolvedValue({ currency: "INR", rows: [row("empty", 3000, 0), row("good", 9000, 30)] });
  net.post.mockReset().mockResolvedValue(200); net.image.mockReset().mockResolvedValue(PNG);
  process.env.CRON_SECRET = "s3cret-s3cret"; process.env.REPORT_WEBHOOK_MASTER_KEY = "k".repeat(20);
});
afterEach(() => { delete process.env.CRON_SECRET; delete process.env.REPORT_WEBHOOK_MASTER_KEY; });

describe("every route: sign-in, tenant, role, origin", () => {
  const link = (fn: any) => (r: Request, c: any) => fn(r, { params: c.params.then((p: any) => ({ ...p, linkId: CA })) });
  const clientRoutes: [string, any, string, unknown][] = [
    ["links GET", linksGet, "GET", undefined], ["links POST", linksPost, "POST", { days: 7 }], ["link DELETE", link(linkDelete), "DELETE", undefined],
    ["daily PUT", dailyPut, "PUT", { daily_enabled: true, language: "english" }], ["daily POST", dailyPost, "POST", {}],
  ];
  it.each(clientRoutes)("%s", async (_n, fn, method, body) => {
    state.user = null; expect((await call(fn, method, body)).status).toBe(401);
    state.user = UB_OWNER; expect((await call(fn, method, body)).status).toBe(404);
    state.user = UA_MEMBER; expect((await call(fn, method, body)).status).toBe(403);
    if (method !== "GET") {
      state.user = UA_OWNER;
      const r = new Request("http://localhost/x", { method, headers: { origin: "https://evil.example" }, body: body === undefined ? undefined : JSON.stringify(body) });
      expect((await fn(r, params({ clientId: CA }))).status).toBe(403);
    }
    expect(hub.callTool).not.toHaveBeenCalled();
    expect(state.db.rows("report_links")).toHaveLength(0);
  });
  it.each([["branding GET", brandGet, "GET"], ["branding PUT", brandPut, "PUT"], ["webhook GET", hookGet, "GET"], ["webhook PUT", hookPut, "PUT"]] as [string, any, string][])("%s", async (_n, fn, method) => {
    state.user = null; expect((await fn(req("/x", { method, body: method === "PUT" ? {} : undefined }))).status).toBe(401);
    state.user = UA_MEMBER; expect((await fn(req("/x", { method, body: method === "PUT" ? {} : undefined }))).status).toBe(403);
    if (method === "PUT") { state.user = UA_OWNER; expect((await fn(new Request("http://localhost/x", { method, body: "{}" }))).status).toBe(403); }
  });
  it("a manager may run daily summaries but not share, brand or see the webhook", async () => {
    state.db.rows("memberships").find((m: any) => m.user_id === UA_MEMBER).role = "manager"; state.user = UA_MEMBER;
    expect((await call(dailyPut, "PUT", { daily_enabled: true, language: "english" })).status).toBe(200);
    expect((await call(linksPost, "POST", { days: 7 })).status).toBe(403);
    expect((await brandGet()).status).toBe(403);
    expect((await hookGet()).status).toBe(403);
  });
});

describe("share links", () => {
  it("freezes server-side numbers and the owner's words; the page data has no internals", async () => {
    const res = await call(linksPost, "POST", { days: 30, next_steps: ["Two new videos"] });
    expect(res.status).toBe(201);
    const { path } = await res.json();
    hub.callTool.mockResolvedValue({ currency: "INR", rows: [] });              // live numbers change
    const r = await openLink(state.db, path.slice(3));
    expect(r).toMatchObject({ client_name: "Client A", spend: { now: 12000 }, results: { now: 30 }, headline: "Target met: ₹400 per lead against ₹400.", next_steps: ["Two new videos"] });
    expect(JSON.stringify(r)).not.toMatch(/act_|Pause|verdict|reasons|c1|s1/);
    const list = await (await call(linksGet)).json();
    expect(list.links).toHaveLength(1);
    expect(JSON.stringify(list)).not.toMatch(/token|snapshot|hash/);
    expect((await linkDelete(req("/x", { method: "DELETE" }), params({ clientId: CA, linkId: list.links[0].id }))).status).toBe(200);
    expect(await openLink(state.db, path.slice(3))).toBeNull();
  });
  it("cannot stop another agency's link", async () => {
    await call(linksPost, "POST", { days: 7 });
    const id = state.db.rows("report_links")[0].id;
    state.user = UB_OWNER;
    expect((await linkDelete(req("/x", { method: "DELETE" }), params({ clientId: CB, linkId: id }))).status).toBe(404);
    expect(state.db.rows("report_links")[0].revoked_at).toBeNull();
  });
  it.each([{ days: 8 }, { days: "7" }, {}, { days: 7, snapshot: {} }, { days: 7, next_steps: ["x".repeat(301)] }, { days: 7, next_steps: Array(11).fill("x") }])("400 for %j", async (b) => {
    expect((await call(linksPost, "POST", b)).status).toBe(400);
  });
  it("nothing is saved when Meta data fails, no account is connected, or the migration is missing", async () => {
    hub.callTool.mockRejectedValue(new Error("secret detail"));
    const r = await call(linksPost, "POST", { days: 7 });
    expect(r.status).toBe(502); expect(await r.text()).not.toContain("secret");
    state.db.tables.client_accounts = [];
    expect((await call(linksPost, "POST", { days: 7 })).status).toBe(409);
    expect(state.db.rows("report_links")).toHaveLength(0);
    missing(["report_links"]);
    const m = await call(linksGet);
    expect(m.status).toBe(503); expect((await m.json()).error).toContain("015_reports.sql");
  });
});

describe("report page data", () => {
  it("still works before the migration, and carries branding after it", async () => {
    state.db.rows("report_branding").push({ tenant_id: TA, display_name: "Bright Ads", accent: "#ffff00" }, { tenant_id: TB, display_name: "Rival" });
    expect((await (await call(reportGet)).json()).branding).toMatchObject({ name: "Bright Ads", accent: "#0b5475" });
    missing(["report_branding"]);
    const r = await call(reportGet);
    expect(r.status).toBe(200); expect((await r.json()).branding).toBeNull();
  });
});

describe("branding", () => {
  const put = (o: object = {}) => brandPut(req("/api/branding", { method: "PUT", body: { display_name: "Bright Ads", contact_line: "", accent: "#A3301D", logo: { kind: "keep" }, ...o } }));
  it("saves an upload, keeps it on the next save, and removes it", async () => {
    const r = await put({ logo: { kind: "upload", data: PNG.toString("base64") } });
    expect(r.status).toBe(200); expect((await r.json()).logo).toMatch(/^data:image\/png;base64,/);
    const b = await (await put({ display_name: "New name" })).json();
    expect(b).toMatchObject({ display_name: "New name", accent: "#a3301d" }); expect(b.logo).not.toBeNull();
    expect((await (await put({ logo: { kind: "remove" } })).json()).logo).toBeNull();
    expect(state.db.rows("report_branding").every((x: any) => x.tenant_id === TA)).toBe(true);
  });
  it("copies a logo from https only, and checks the bytes it got", async () => {
    expect((await put({ logo: { kind: "url", url: "https://cdn.example.com/l.png" } })).status).toBe(200);
    expect(state.db.rows("report_branding")[0].logo_base64).toBe(PNG.toString("base64"));
    net.image.mockClear();
    expect((await put({ logo: { kind: "url", url: "http://cdn.example.com/l.png" } })).status).toBe(400);
    expect(net.image).not.toHaveBeenCalled();
    net.image.mockResolvedValue(Buffer.from("<svg onload=alert(1)>              </svg>"));
    expect((await put({ logo: { kind: "url", url: "https://cdn.example.com/l.png" } })).status).toBe(400);
  });
  it("refuses bad input and says when the migration is missing", async () => {
    expect((await put({ accent: "red" })).status).toBe(400);
    expect((await put({ display_name: "x".repeat(81) })).status).toBe(400);
    expect((await put({ tenant_id: TB })).status).toBe(400);
    expect((await put({ logo: { kind: "upload", data: Buffer.from("<svg></svg>              ").toString("base64") } })).status).toBe(400);
    expect((await put({ logo: { kind: "upload", data: "A".repeat(320 * 1024) } })).status).toBe(413);
    missing(["report_branding"]);
    expect(await (await brandGet()).json()).toMatchObject({ set_up: false });
    expect((await put()).status).toBe(503);
  });
});

describe("webhook settings", () => {
  const put = (body: object) => hookPut(req("/x", { method: "PUT", body }));
  it("is off without the platform key", async () => {
    delete process.env.REPORT_WEBHOOK_MASTER_KEY;
    expect(await (await hookGet()).json()).toMatchObject({ configured: false, enabled: false, secret: null });
    expect((await put({ url: "https://hooks.example.com/a", enabled: true })).status).toBe(409);
  });
  it("saves, turns on, rotates; secrets differ per agency and are not stored", async () => {
    expect((await put({ enabled: true })).status).toBe(400);
    const a = await (await put({ url: "https://hooks.example.com/a", enabled: true })).json();
    expect(a).toMatchObject({ enabled: true, secret_version: 1 }); expect(a.secret).toMatch(/^[0-9a-f]{64}$/);
    const b = await (await put({ rotate: true })).json();
    expect(b).toMatchObject({ enabled: true, url: "https://hooks.example.com/a", secret_version: 2 }); expect(b.secret).not.toBe(a.secret);
    expect(webhookSecret(TB, 1)).not.toBe(webhookSecret(TA, 1));
    expect(JSON.stringify(state.db.rows("report_webhooks"))).not.toContain(b.secret);
  });
  it.each(["http://hooks.example.com/", "https://localhost/", "https://169.254.169.254/", "https://hooks.example.com:8443/", "nope"])("refuses %s", async (url) => {
    expect((await put({ url, enabled: true })).status).toBe(400);
    expect(state.db.rows("report_webhooks")).toHaveLength(0);
  });
});

describe("daily summaries", () => {
  const on = (o: object = {}) => state.db.rows("report_settings").push({ client_id: CA, tenant_id: TA, daily_enabled: true, language: "english", ...o });
  const hookOn = () => state.db.rows("report_webhooks").push({ tenant_id: TA, url: "https://hooks.example.com/a", enabled: true, secret_version: 1 });
  const rows = () => state.db.rows("daily_summaries");

  it("yesterday follows the client's time zone", () => {
    expect(yesterdayIn("Asia/Kolkata", new Date("2026-12-23T19:00:00Z"))).toBe("2026-12-23");      // already the 24th in India
    expect(yesterdayIn("UTC", new Date("2026-12-23T19:00:00Z"))).toBe("2026-12-22");
    expect(yesterdayIn("America/Los_Angeles", NOW)).toBe("2026-12-22");
  });
  it("cron is protected like autopilot", async () => {
    on();
    expect((await cron("wrong")).status).toBe(401);
    delete process.env.CRON_SECRET;
    expect((await cron()).status).toBe(404);
    expect((await cronGet()).status).toBe(405);
    expect(rows()).toHaveLength(0);
  });
  it("writes one row per client per day, only for clients that switched it on, reading only that day", async () => {
    on(); on({ client_id: CB, tenant_id: TB, daily_enabled: false });
    expect(await runDaily(state.db, NOW)).toMatchObject({ clients: 1, created: 1, errors: 0 });
    expect(hub.callTool.mock.calls.some((c) => c[2].date_from === "2026-12-23" && c[2].date_to === "2026-12-23")).toBe(true);
    for (const c of hub.callTool.mock.calls) { expect(c[0]).toBe(TA); expect(c[1]).toMatch(/insights|performance/); }
    expect(rows()).toHaveLength(1);
    expect(rows()[0]).toMatchObject({ tenant_id: TA, client_id: CA, day: "2026-12-23", webhook_status: "off" });
    expect(rows()[0].body).toContain("Spend: ₹12,000\nLeads: 30\nCost per lead: ₹400 (within the target of ₹400)");
    expect(rows()[0].body).toMatch(/needs? a decision: .*Ad empty/);
    expect(await runDaily(state.db, NOW)).toMatchObject({ created: 0, existing: 1 });
    expect(rows()).toHaveLength(1);
    expect(net.post).not.toHaveBeenCalled();
  });
  it("two runs at once still leave one row", async () => {
    on();
    const [a, b] = await Promise.all([runDaily(state.db, NOW), runDaily(state.db, NOW)]);
    expect(a.created + b.created).toBe(1); expect(a.errors + b.errors).toBe(0); expect(rows()).toHaveLength(1);
  });
  it("a settings row that names another agency's client does nothing", async () => {
    on({ tenant_id: TB });
    expect(await runDaily(state.db, NOW)).toMatchObject({ clients: 0, created: 0 });
    expect(hub.callTool).not.toHaveBeenCalled();
  });
  it("one failing client does not stop the others, and is tried again next time", async () => {
    on(); on({ client_id: CB, tenant_id: TB });
    const good = hub.callTool.getMockImplementation()!;
    hub.callTool.mockImplementation(async (t: string) => { if (t === TA) throw new Error("boom"); return { currency: "INR", rows: [] }; });
    expect(await runDaily(state.db, NOW)).toMatchObject({ created: 1, errors: 1 });
    expect(rows().map((r: any) => r.client_id)).toEqual([CB]);
    hub.callTool.mockImplementation(good as any);
    expect(await runDaily(state.db, NOW)).toMatchObject({ created: 1, existing: 1 });
  });
  it("stops starting clients when time is up, and copes with a missing migration", async () => {
    on();
    let t = 0;
    expect(await runDaily(state.db, NOW, () => (t += 31_000))).toMatchObject({ not_reached: 1, clients: 0 });
    missing(["report_settings"]);
    expect(await runDaily(state.db, NOW)).toMatchObject({ set_up: false });
    expect(await (await call(dailyGet)).json()).toMatchObject({ set_up: false, summaries: [] });
  });
  it("sends a signed message once", async () => {
    on(); hookOn();
    expect(await runDaily(state.db, NOW)).toMatchObject({ sent: 1 });
    const [url, body, h] = net.post.mock.calls[0];
    expect(url).toBe("https://hooks.example.com/a");
    expect(h["x-report-signature"]).toBe("sha256=" + createHmac("sha256", webhookSecret(TA, 1)!).update(`${h["x-report-timestamp"]}.${body}`).digest("hex"));
    expect(JSON.parse(body)).toEqual({ event: "daily_summary", delivery_id: rows()[0].id, client_id: CA, day: "2026-12-23", language: "english", text: rows()[0].body });
    await runDaily(state.db, NOW);
    expect(net.post).toHaveBeenCalledTimes(1);
    expect(rows()[0].webhook_status).toBe("sent");
  });
  it("tries a failed message three times at most, and never sends without the key or for a demo client", async () => {
    on(); hookOn(); net.post.mockResolvedValue(500);
    for (let i = 0; i < 5; i++) await runDaily(state.db, NOW);
    expect(net.post).toHaveBeenCalledTimes(3);
    expect(rows()[0]).toMatchObject({ webhook_status: "failed", webhook_attempts: 3 });
    Object.assign(rows()[0], { webhook_status: "pending", webhook_attempts: 0 });
    state.db.rows("clients").find((c: any) => c.id === CA).is_demo = true;
    await runDaily(state.db, NOW);
    state.db.rows("clients").find((c: any) => c.id === CA).is_demo = false;
    delete process.env.REPORT_WEBHOOK_MASTER_KEY;
    await runDaily(state.db, NOW);
    expect(net.post).toHaveBeenCalledTimes(3);
  });
  it("claims a message before sending: two at once send one, and only a stuck one is taken over", async () => {
    hookOn();
    const r: any = { id: "d1", tenant_id: TA, client_id: CA, day: "2026-12-23", language: "english", body: "x", webhook_status: "pending", webhook_attempts: 0, webhook_at: null };
    rows().push(r);
    const copy = { ...r };
    const out = await Promise.all([deliver(state.db, { ...copy }, NOW), deliver(state.db, { ...copy }, NOW)]);
    expect(out.sort()).toEqual(["sent", "skipped"]);
    const sending = { ...copy, webhook_status: "sending", webhook_attempts: 1 };
    expect(await deliver(state.db, { ...sending, webhook_at: NOW.toISOString() }, NOW)).toBe("skipped");
    Object.assign(rows()[0], sending, { webhook_at: "2026-12-24T02:00:00.000Z" });
    expect(await deliver(state.db, { ...rows()[0] }, NOW)).toBe("sent");
  });
  it("writing by hand uses the saved language, makes one row and sends nothing", async () => {
    hookOn();
    expect((await call(dailyPut, "PUT", { daily_enabled: false, language: "hinglish" })).status).toBe(200);
    expect((await call(dailyPut, "PUT", { daily_enabled: false, language: "french" })).status).toBe(400);
    expect((await call(dailyPost, "POST")).status).toBe(201);
    expect((await call(dailyPost, "POST")).status).toBe(200);
    expect(net.post).not.toHaveBeenCalled();
    state.user = UA_MEMBER;
    const b = await (await call(dailyGet)).json();
    expect(b).toMatchObject({ can_edit: false, set_up: true }); expect(b.summaries).toHaveLength(1); expect(b.summaries[0].body).toContain("Kharcha");
    state.user = UB_OWNER;
    expect((await call(dailyGet)).status).toBe(404);
  });
});
