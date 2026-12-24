import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CA, CB, TA, TB, UA_MEMBER, UA_OWNER, UB_OWNER, params, req, seedDb } from "@/test/harness";

const state = vi.hoisted(() => ({ db: null as any, user: null as string | null }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => state.db.session(state.user) }));
vi.mock("@/lib/supabase/service", () => ({ createServiceClient: () => state.db }));
const hub = vi.hoisted(() => ({ callTool: vi.fn() }));
vi.mock("@/lib/hub", async (orig) => ({ ...(await orig<object>()), callTool: hub.callTool }));

import { HubError } from "@/lib/hub";
import { GET as statusGet } from "./clients/[clientId]/google/route";
import { DELETE as disconnect, POST as connect } from "./clients/[clientId]/google/connect/route";
import { DELETE as unlink, GET as listGet, POST as link } from "./clients/[clientId]/google/accounts/route";
import { GET as resultsGet } from "./clients/[clientId]/google/results/route";
import { GET as callback } from "./google/callback/route";
import { GET as accountsGet } from "./clients/[clientId]/accounts/route";
import { GET as performance } from "./clients/[clientId]/performance/route";
import { GET as reportGet } from "./clients/[clientId]/report/route";
import { POST as sharePost } from "./clients/[clientId]/reports/links/route";
import { launch } from "@/lib/launch/launch";
import { createAudience } from "@/lib/launch/audiences";
import { listForms, search } from "@/lib/launch/lookup";
import { countDistinctAccounts } from "@/lib/plans/usage";
import { buildChecklist } from "@/lib/profile/checklist";
import { openLink } from "@/lib/reports/links";

const G = "1112223334", G2 = "5556667778", HOME = "http://localhost:3000", DEMO = "de000000-0000-4000-8000-000000000001";
const Q = "?from=2026-12-01&to=2026-12-07";
const call = (fn: any, id = CA, method = "GET", body?: unknown, query = "") => fn(req(`/api/clients/${id}/google${query}`, { method, body }), params({ clientId: id }));
const tools = () => hub.callTool.mock.calls.map((c) => c[1]);
const camp = (spend: number, conversions: number, o = {}) => ({ id: "9", name: "Search one", status: "ENABLED", type: "SEARCH", spend, impressions: 1000, clicks: 50, conversions, conversion_value: 0, ...o });
const term = (name: string, spend: number, conversions = 0, o = {}) => ({ name, spend, conversions, clicks: 9, campaigns: ["Search one"], excluded: false, ...o });
const FOUND = { accounts: [
  { customer_id: G, name: "Clinic", currency: "INR", test: false, login_customer_id: "9998887776" }, { customer_id: G2, name: "US shop", currency: "USD", test: false, login_customer_id: null },
  { customer_id: "bad", name: "x" },
], unreadable: 0, truncated: false };
let answers: Record<string, any>;
const connected = (tenant = TA) => state.db.rows("google_connections").push({ tenant_id: tenant, refresh_enc: "ENCRYPTED-BLOB", connected_at: "2026-12-20T00:00:00Z" });
const linked = (client = CA, id = G) => state.db.rows("client_accounts").push({ client_id: client, platform: "google", external_id: id, account_name: "Clinic", account_currency: "INR" });
const missing = (code: string, hit: (t: string) => boolean) => {
  const real = state.db.from.bind(state.db);
  state.db.from = (t: string) => {
    if (!hit(t)) return real(t);
    const q: any = new Proxy({}, { get: (_x, k) => (k === "then" ? (res: any) => Promise.resolve({ data: null, error: { message: "nope", code } }).then(res) : () => q) });
    return q;
  };
};

beforeEach(() => {
  state.db = seedDb(); state.user = UA_OWNER;
  Object.assign(state.db.rows("clients").find((c: any) => c.id === CA), { business_type: "lead_gen" });
  state.db.rows("targets").push({ client_id: CA, metric: "cpl", min_value: null, max_value: 400 });
  state.db.rows("clients").push({ id: DEMO, tenant_id: TA, name: "Demo", currency: "INR", timezone: "Asia/Kolkata", roas_source: "meta", business_type: "lead_gen", is_demo: true });
  answers = {
    google_status: { configured: true }, google_auth_url: (a: any) => ({ url: `https://accounts.google.com/o/oauth2/v2/auth?state=${a.state}` }), google_connect: { ok: true },
    google_disconnect: { ok: true, revoked: true }, google_list_accounts: FOUND,
    google_ads_insights: (a: any) => ({ currency: "INR", truncated: false, rows: a.level === "campaign" ? [camp(6000, 10), camp(3000, 0, { id: "8", name: "Search two" })] : [term("free implants", 900), term("implant cost", 5000, 9), term("cheap", 400), term("jobs", 800, 0, { excluded: true })] }),
    meta_ads_insights: { currency: "INR", rows: [{ id: "c1", campaign_id: "c1", name: "Meta one", spend: 12000, impressions: 1000, link_clicks: 10, leads: 40 }] },
  };
  hub.callTool.mockReset().mockImplementation(async (_t: string, tool: string, args: any) => {
    const v = answers[tool];
    if (v === undefined) throw new Error(`unexpected tool ${tool}`);
    if (v instanceof Error) throw v;
    return typeof v === "function" ? v(args) : v;
  });
  process.env.HUB_SERVICE_SECRET = "s".repeat(32); process.env.APP_URL = HOME;
});
afterEach(() => { delete process.env.HUB_SERVICE_SECRET; delete process.env.APP_URL; vi.useRealTimers(); });

const press = (id = CA, origin = HOME) => connect(new Request(`${origin}/api/clients/${id}/google/connect`, { method: "POST", headers: { origin, "content-type": "application/json" }, body: "{}" }), params({ clientId: id }));
/** Presses Connect and gives back what Google and the browser would hold. */
async function start() {
  const r = await press();
  const state = new URL((await r.json()).url).searchParams.get("state")!;
  return { state, cookie: r.headers.get("set-cookie")!.split(";")[0] };
}
const comeBack = (i: { state?: string; cookie?: string; code?: string; error?: string }) => {
  const q = new URLSearchParams();
  for (const k of ["state", "code", "error"] as const) if (i[k]) q.set(k, i[k]!);
  return callback(new Request(`${HOME}/api/google/callback?${q}`, { headers: i.cookie ? { cookie: `other=1; ${i.cookie}` } : {} }));
};

describe("every route: sign-in, tenant, role, origin", () => {
  const routes: [string, any, string, unknown, string][] = [
    ["status", statusGet, "GET", undefined, ""], ["results", resultsGet, "GET", undefined, Q], ["list", listGet, "GET", undefined, ""],
    ["connect", connect, "POST", {}, ""], ["disconnect", disconnect, "DELETE", undefined, ""], ["link", link, "POST", { customer_id: G }, ""], ["unlink", unlink, "DELETE", undefined, `?customer_id=${G}`],
  ];
  it.each(routes)("%s", async (name, fn, method, body, query) => {
    connected(); linked();
    state.user = null; expect((await call(fn, CA, method, body, query)).status).toBe(401);
    state.user = UB_OWNER; expect((await call(fn, CA, method, body, query)).status).toBe(404);
    state.user = UA_MEMBER; expect((await call(fn, CA, method, body, query)).status).toBe(["status", "results"].includes(name) ? 200 : 403);
    if (method !== "GET") {
      state.user = UA_OWNER;
      const r = await fn(new Request(`http://localhost/x${query}`, { method, headers: { origin: "https://evil.example" } }), params({ clientId: CA }));
      expect(r.status).toBe(403);
    }
    expect(tools().filter((t) => !["google_ads_insights", "meta_ads_insights"].includes(t))).toEqual([]);
    expect(state.db.rows("client_accounts").filter((a: any) => a.platform === "google")).toHaveLength(1);
  });
});

describe("connecting", () => {
  it("sends the owner to Google with a signed state and PKCE, and keeps the secret in an HttpOnly cookie", async () => {
    const r = await press();
    expect(r.status).toBe(200);
    const cookie = r.headers.get("set-cookie")!;
    expect(cookie).toMatch(/HttpOnly/); expect(cookie).toMatch(/SameSite=Lax/); expect(cookie).toMatch(/Path=\/api\/google/); expect(cookie).toMatch(/Max-Age=600/);
    const args = hub.callTool.mock.calls[0][2];
    expect(args.redirect_uri).toBe(`${HOME}/api/google/callback`);
    expect(args.code_challenge).toMatch(/^[\w-]{43}$/);
    expect(JSON.stringify(args)).not.toContain(cookie.split(";")[0].split(".")[1]);          // the PKCE secret stays in the browser
    const row = state.db.rows("google_oauth_states")[0];
    expect(row).toMatchObject({ tenant_id: TA, client_id: CA, user_id: UA_OWNER });
    expect(JSON.stringify(row)).not.toContain(args.state);                                   // only its hash is stored
  });
  it("uses a Secure cookie on https, refuses a different home address, a missing APP_URL and an odd answer", async () => {
    process.env.APP_URL = "https://app.example/";
    expect((await press(CA, "https://app.example")).headers.get("set-cookie")).toMatch(/; Secure/);
    const other = await press(CA, "https://preview.example");
    expect(other.status).toBe(409); expect((await other.json()).error).toContain("https://app.example");
    process.env.APP_URL = "http://app.example"; expect((await press(CA, "http://app.example")).status).toBe(409);
    delete process.env.APP_URL; expect((await press()).status).toBe(409);
    process.env.APP_URL = HOME; answers.google_auth_url = { url: "https://evil.example/" };
    expect((await press()).status).toBe(502);
  });
  it("finishes once: the code goes to the hub with the PKCE secret, and the same address does not work again", async () => {
    const s = await start();
    const r = await comeBack({ ...s, code: "CODE-1" });
    expect(r.status).toBe(303); expect(r.headers.get("location")).toBe(`/clients/${CA}/accounts?google=connected`);
    expect(r.headers.get("set-cookie")).toMatch(/Max-Age=0/); expect(r.headers.get("referrer-policy")).toBe("no-referrer");
    expect(hub.callTool).toHaveBeenLastCalledWith(TA, "google_connect", { code: "CODE-1", code_verifier: s.cookie.split(".")[1], redirect_uri: `${HOME}/api/google/callback` });
    expect((await comeBack({ ...s, code: "CODE-1" })).status).toBe(400);
    expect(tools().filter((t) => t === "google_connect")).toHaveLength(1);
  });
  it("refuses another person, another agency, another browser, a changed or an old state", async () => {
    const s = await start(), t = await start();
    state.user = UA_MEMBER; expect((await comeBack({ ...s, code: "C" })).status).toBe(400);
    state.user = UB_OWNER; expect((await comeBack({ ...s, code: "C" })).status).toBe(400);
    state.user = null; expect((await comeBack({ ...s, code: "C" })).headers.get("location")).toBe("/login");
    state.user = UA_OWNER;
    expect((await comeBack({ state: s.state, code: "C" })).status).toBe(400);
    expect((await comeBack({ state: s.state, cookie: t.cookie, code: "C" })).status).toBe(400);
    expect((await comeBack({ state: s.state + "x", cookie: s.cookie, code: "C" })).status).toBe(400);
    expect((await comeBack({ code: "C", cookie: s.cookie })).status).toBe(400);
    vi.useFakeTimers({ now: Date.now() + 11 * 60_000, toFake: ["Date"] });
    expect((await comeBack({ ...s, code: "C" })).status).toBe(400);
    expect(tools()).not.toContain("google_connect");
  });
  it("an owner who lost the role in between is refused", async () => {
    const s = await start();
    state.db.rows("memberships").find((m: any) => m.user_id === UA_OWNER).role = "member";
    expect((await comeBack({ ...s, code: "C" })).headers.get("location")).toMatch(/google=not_owner$/);
    expect(tools()).not.toContain("google_connect");
  });
  it("puts only fixed words in the address when it fails", async () => {
    expect((await comeBack({ ...(await start()), error: "access_denied" })).headers.get("location")).toMatch(/google=cancelled$/);
    expect((await comeBack({ ...(await start()), error: "<script>" })).headers.get("location")).toMatch(/google=failed$/);
    answers.google_connect = new HubError(200, "Google Ads permission was not given. Start again and leave the box ticked.");
    expect((await comeBack({ ...(await start()), code: "C" })).headers.get("location")).toMatch(/google=no_permission$/);
    answers.google_connect = new Error("SECRET detail");
    expect((await comeBack({ ...(await start()), code: "C" })).headers.get("location")).toMatch(/google=failed$/);
  });
  it("disconnecting removes every Google link of this agency, and nobody else's or Meta's", async () => {
    connected(); linked(); linked(CB, G2);
    expect(await (await call(disconnect, CA, "DELETE")).json()).toEqual({ ok: true, ended_at_google: true });
    expect(state.db.rows("client_accounts").map((a: any) => a.external_id).sort()).toEqual([G2, "act_111", "act_999777"]);
  });
});

describe("status and accounts", () => {
  it("never shows the stored token", async () => {
    connected(); linked();
    const r = await (await call(statusGet)).json();
    expect(r).toMatchObject({ set_up: true, connected: true, configured: true, can_manage: true, accounts: [{ customer_id: G, name: "Clinic", currency: "INR" }] });
    expect(JSON.stringify(r)).not.toContain("ENCRYPTED");
    expect(tools()).toEqual([]);
  });
  it("says when the platform has no Google keys", async () => {
    answers.google_status = { configured: false };
    expect(await (await call(statusGet)).json()).toMatchObject({ connected: false, configured: false });
    connected(TB); expect(await (await call(statusGet)).json()).toMatchObject({ connected: false });     // another agency's connection
  });
  it("marks linked accounts and accounts in another currency", async () => {
    connected(); linked();
    expect(await (await call(listGet)).json()).toEqual({ incomplete: false, accounts: [
      { customer_id: G, name: "Clinic", currency: "INR", test: false, linked: true, currency_ok: true }, { customer_id: G2, name: "US shop", currency: "USD", test: false, linked: false, currency_ok: false }] });
  });
  it("links only an account the login can open, in the client's currency, with the server's own details", async () => {
    connected();
    expect((await call(link, CA, "POST", { customer_id: "0001112223" })).status).toBe(404);
    expect((await call(link, CA, "POST", { customer_id: G2 })).status).toBe(400);
    for (const bad of ["act_111", "123", "1112223334567", 5]) expect((await call(link, CA, "POST", { customer_id: bad })).status).toBe(400);
    expect((await call(link, CA, "POST", { customer_id: G, name: "mine" })).status).toBe(400);
    expect((await call(link, CA, "POST", { customer_id: "111-222-3334" })).status).toBe(201);
    expect(state.db.rows("client_accounts").at(-1)).toEqual({ client_id: CA, platform: "google", external_id: G, login_customer_id: "9998887776", account_name: "Clinic", account_currency: "INR" });
    expect((await call(link, CA, "POST", { customer_id: G })).status).toBe(409);
  });
  it("unlinks only its own Google account", async () => {
    linked(); linked(CB, G2);
    expect((await call(unlink, CA, "DELETE", undefined, `?customer_id=${G2}`)).status).toBe(404);
    expect((await call(unlink, CA, "DELETE", undefined, "?customer_id=act_111")).status).toBe(404);
    expect((await call(unlink, CA, "DELETE", undefined, `?customer_id=${G}`)).status).toBe(200);
    expect(state.db.rows("client_accounts").map((a: any) => a.external_id)).toEqual(["act_111", "act_999777", G2]);
  });
  it("passes on the hub's plain sentence, never another error's text", async () => {
    connected();
    answers.google_list_accounts = new HubError(200, "Connect again.");
    const r = await call(listGet); expect(r.status).toBe(409); expect((await r.json()).error).toBe("Connect again.");
    answers.google_list_accounts = new HubError(500, "stack trace");
    const s = await call(listGet); expect(s.status).toBe(502); expect((await s.json()).error).not.toContain("stack");
  });
});

describe("results", () => {
  const get = async (id = CA, q = Q) => call(resultsGet, id, "GET", undefined, q);
  it("compares with the client's target and keeps Meta beside, not added", async () => {
    linked();
    const { results: r } = await (await get()).json();
    expect(r).toMatchObject({ limit: 400, result_label: "lead", google: { spend: 9000, results: 10, cost: 900 }, meta: { spend: 12000, results: 40, cost: 300 }, meta_failed: false });
    expect(r.campaigns.map((c: any) => [c.name, c.cost])).toEqual([["Search one", 600], ["Search two", null]]);
    // Over one target and no result; exactly one target ("cheap") and already blocked ("jobs") are left out.
    expect(r.wasted).toEqual([{ term: "free implants", spend: 900, clicks: 9, campaigns: ["Search one"] }]);
    expect(hub.callTool.mock.calls.filter((c) => c[1] === "google_ads_insights").map((c) => c[2])).toEqual([
      { customer_id: G, date_from: "2026-12-01", date_to: "2026-12-07", level: "campaign" }, { customer_id: G, date_from: "2026-12-01", date_to: "2026-12-07", level: "search_term" }]);
  });
  it("is empty without a Google account, and calls nobody", async () => {
    expect(await (await get()).json()).toEqual({ results: null }); expect(hub.callTool).not.toHaveBeenCalled();
    expect((await get(CA, "?from=2026-12-07&to=2026-12-01")).status).toBe(400);
  });
  it("still shows Google when Meta fails, but nothing when one Google account fails", async () => {
    linked(); answers.meta_ads_insights = new HubError(502, "x");
    expect((await (await get()).json()).results).toMatchObject({ meta: null, meta_failed: true, google: { spend: 9000 } });
    linked(CA, G2);
    const ok = answers.google_ads_insights;
    answers.google_ads_insights = (a: any) => { if (a.customer_id === G2) throw new HubError(200, "Connect again."); return ok(a); };
    const r = await get(); expect(r.status).toBe(409); expect(await r.json()).toEqual({ error: "Connect again." });
    answers.google_ads_insights = (a: any) => ({ ...ok(a), currency: a.customer_id === G2 ? "USD" : "INR" });
    expect((await (await get()).json()).error).toMatch(/does not use INR/);
  });
  it("without a target it does not call any search wasted", async () => {
    linked(); state.db.tables.targets = [];
    expect((await (await get()).json()).results).toMatchObject({ limit: null, wasted: null });
  });
});

describe("before update 022 has been run", () => {
  it("says so instead of failing, and existing pages work", async () => {
    missing("PGRST205", (t) => t.startsWith("google_"));
    expect(await (await call(statusGet)).json()).toMatchObject({ set_up: false, connected: false });
    const r = await press(); expect(r.status).toBe(503); expect((await r.json()).error).toMatch(/022_google_ads\.sql/);
    expect(await (await call(resultsGet, CA, "GET", undefined, Q)).json()).toEqual({ results: null });
    expect((await reportGet(req("/x"), params({ clientId: CA }))).status).toBe(200);
  });
});

describe("report", () => {
  const report = async (id = CA) => (await reportGet(req("/x"), params({ clientId: id }))).json();
  it("carries Google beside Meta, and a shared link keeps it unless it is switched off", async () => {
    expect((await report()).google).toBeUndefined();
    linked();
    const r = await report();
    expect(r.google).toEqual({ spend: 9000, results: 10, cost: 900 }); expect(r.recent.spend).toBe(12000);
    const share = async (body: object) => openLink(state.db, (await (await sharePost(req("/x", { method: "POST", body: { days: 7, ...body } }), params({ clientId: CA }))).json()).path.slice(3));
    expect((await share({}))?.google).toEqual({ spend: 9000, conversions: 10, cost: 900 });
    const off = await share({ include_google: false });
    expect(off).not.toBeNull(); expect(off?.google).toBeUndefined();
  });
  it("is still there when Google fails, and says so", async () => {
    linked(); answers.google_ads_insights = new HubError(200, "x");
    expect(await report()).toMatchObject({ google_failed: true, recent: { spend: 12000 } });
  });
});

describe("demo client", () => {
  it("shows made-up numbers and never reaches the hub", async () => {
    vi.useFakeTimers({ now: new Date("2026-12-24T09:00:00Z"), toFake: ["Date"] });
    const r = (await (await call(resultsGet, DEMO, "GET", undefined, "?from=2026-12-17&to=2026-12-23")).json()).results;
    expect(r.demo).toBe(true); expect(r.campaigns).toHaveLength(3); expect(r.google.results).toBeGreaterThan(10); expect(r.meta.spend).toBeGreaterThan(0);
    expect((await (await call(statusGet, DEMO)).json())).toMatchObject({ connected: true, demo: true, can_manage: false });
    expect((await (await reportGet(req("/x"), params({ clientId: DEMO }))).json()).google.spend).toBe(r.google.spend);
    for (const [fn, method, body] of [[connect, "POST", {}], [disconnect, "DELETE"], [listGet, "GET"], [link, "POST", { customer_id: G }], [unlink, "DELETE"]] as const) expect((await call(fn, DEMO, method, body)).status).toBe(409);
    expect(hub.callTool).not.toHaveBeenCalled();
  });
});

describe("a Google account is never used for Meta", () => {
  beforeEach(() => { state.db.tables.client_accounts = []; linked(); process.env.META_WRITES_ENABLED = "1"; });
  afterEach(() => { delete process.env.META_WRITES_ENABLED; });
  it("lists, numbers, limits and the checklist see no Meta account", async () => {
    expect((await (await accountsGet(req("/x"), params({ clientId: CA }))).json()).accounts).toEqual([]);
    expect((await performance(req(`/x${Q}&level=ad`), params({ clientId: CA }))).status).toBe(200);
    expect(await countDistinctAccounts(state.db, TA)).toBe(0);
    expect((await buildChecklist(state.db, TA, CA)).items.find((i) => i.id === "ad_account")?.done).toBe(false);
    expect(hub.callTool).not.toHaveBeenCalled();
  });
  it("creating and looking up refuse it, whatever form its number has", async () => {
    const a = { ctx: { tenantId: TA }, db: state.db }, client = state.db.rows("clients")[0];
    for (const account of [G, `act_${G}`]) {
      const none = [
        await launch(a, client, { step: "campaign", account, name: "x", objective: "OUTCOME_LEADS" } as any),
        await createAudience(a, client, { kind: "pixel", account, name: "x", pixel_id: "12345", event: "Lead", retention_days: 30 } as any),
        await search(a, client, { kind: "place", account, q: "Delhi" }), await listForms(a, client, { account, page_id: "12345" } as any),
      ];
      expect(none.map((r) => (r as any).status)).toEqual([404, 404, 404, 404]);
    }
    expect(hub.callTool).not.toHaveBeenCalled();
  });
  it("every query on client_accounts names the platform", () => {
    // A row can be Meta or Google. Added a query? Say which one you mean with .eq("platform", "meta").
    const root = path.resolve(import.meta.dirname, "../..");
    const files = (readdirSync(root, { recursive: true }) as string[]).filter((f) => /\.tsx?$/.test(f) && !/\.test\.tsx?$/.test(f));
    const bad: string[] = [];
    let seen = 0;
    for (const f of files) {
      const parts = readFileSync(path.join(root, f), "utf8").split(/from\("client_accounts"\)/).slice(1);
      for (const p of parts) {
        seen++;
        const statement = p.split(";")[0].split(/\.from\(/)[0];
        if (!/\.eq\("platform", "(meta|google)"\)|platform: "(meta|google)"/.test(statement)) bad.push(f);
      }
    }
    expect(seen).toBeGreaterThan(12); expect(bad).toEqual([]);
  });
});
