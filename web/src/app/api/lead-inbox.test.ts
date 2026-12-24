import { createHmac, randomBytes } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CA, CB, TA, TB, UA_MEMBER, UA_OWNER, params, req, seedDb } from "@/test/harness";
import type { FakeDb } from "@/test/fakeDb";
import { deriveSecret, signPayload } from "@/lib/revenue/webhook";

const state = vi.hoisted(() => ({ db: null as any, user: null as string | null, missing: new Set<string>(), purged: 0, failErase: false }));
const from = vi.hoisted(() => (t: string) => {
  if (!state.missing.has(t)) return state.db.from(t);
  // Like the real database API: a change that asks for no rows back gets an empty error, without a code.
  let write = false;
  const q: any = new Proxy({}, { get: (_x, k) => (k === "then" ? (ok: any) => Promise.resolve({ data: null, error: write ? {} : { code: "PGRST205", message: "no table" } }).then(ok)
    : () => { if (k === "update" || k === "delete") write = true; if (k === "select") write = false; return q; }) });
  return q;
});
/** What the database functions of migrations 013, 014 and 021 do. The SQL itself was tried on a real Postgres. */
const rpc = vi.hoisted(() => async (name: string, a: any) => {
  const db = state.db;
  if (state.missing.has("inbox_leads") && /inbox/.test(name)) return { data: null, error: { code: "PGRST202", message: "no function" } };
  if (name === "erase_conversion_event") {
    if (state.failErase) return { data: null, error: { message: "db down 9800000001" } };
    const rows = db.rows("conversion_events");
    const keep = rows.filter((r: any) => !(r.client_id === a.p_client && r.event_name === a.p_event_name && r.dedup_key === a.p_dedup_key));
    db.tables.conversion_events = keep;
    return { data: rows.length - keep.length, error: null };
  }
  if (name === "purge_inbox_leads") { state.purged++; return { data: 0, error: null }; }
  if (name === "inbox_lead_counts") {
    const n: Record<string, number> = {};
    for (const r of db.rows("inbox_leads")) if (r.client_id === a.p_client && !r.deleted_at) n[r.status] = (n[r.status] ?? 0) + 1;
    return { data: Object.entries(n).map(([status, c]) => ({ status, n: c })), error: null };
  }
  if (name === "delete_inbox_leads") {
    const hit = db.rows("inbox_leads").filter((r: any) => r.client_id === a.p_client && !r.deleted_at && (!a.p_lead || r.id === a.p_lead));
    for (const r of hit) Object.assign(r, { contact_enc: null, note_enc: null, phone_hash: null, deleted_at: "x" });
    return { data: hit.length, error: null };
  }
  return { data: null, error: null };
});
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ ...state.db.session(state.user), from }) }));
vi.mock("@/lib/supabase/service", () => ({ createServiceClient: () => ({ from, rpc }) }));
const hub = vi.hoisted(() => ({ callTool: vi.fn() }));
vi.mock("@/lib/hub", () => {
  class HubError extends Error { status: number; constructor(status: number, m: string) { super(m); this.status = status; } }
  return { HubError, callTool: hub.callTool };
});

import { HubError } from "@/lib/hub";
import { DELETE as deleteAll, GET as inbox } from "./clients/[clientId]/inbox/route";
import { DELETE as deleteOne, PATCH } from "./clients/[clientId]/inbox/[leadId]/route";
import { POST as syncRoute } from "./clients/[clientId]/inbox/sync/route";
import { DELETE as stopForm, GET as formsGet, PUT as formsPut } from "./clients/[clientId]/inbox/forms/route";
import { PUT as settingsPut } from "./clients/[clientId]/inbox/settings/route";
import { GET as exportGet } from "./clients/[clientId]/inbox/export/route";
import { GET as cronGet, POST as cron } from "./cron/leads/route";
import { GET as hookGet, POST as hook } from "./webhooks/meta-leads/route";
import { POST as entylo } from "./webhooks/entylo/route";
import { runLeads } from "@/lib/leadbox/sync";
import { loadQualityEvents } from "@/lib/quality/data";
import { computeQuality } from "@/lib/quality/quality";

const MANAGER = "aaaaaaaa-0000-4000-8000-000000000003", ANALYST = "aaaaaaaa-0000-4000-8000-000000000004";
const META = "1234567890123456", FORM = "80001", PAGE = "70001";
const HOUR = 3_600_000, ago = (h: number) => new Date(Date.now() - h * HOUR).toISOString();
const hubLead = (id = META, o: Record<string, unknown> = {}) => ({
  id, created_time: ago(2).replace("Z", "+0000"), ad_id: "120003", ad_name: "Offer banner", adset_id: "120002", campaign_id: "120001",
  answers: [{ name: "full_name", values: ["Asha Rao"] }, { name: "phone_number", values: ["98000 00001"] }, { name: "email", values: ["asha@example.com"] }], ticks: [], ...o,
});
const EPOCH = new Date(0).toISOString();
let db: FakeDb;
let logs: string;
const svc = () => ({ from, rpc }) as any;
const call = (fn: any, path = "", init: { method?: string; body?: unknown } = {}, id = CA, leadId?: string) =>
  fn(req(`/api/clients/${id}/inbox${path}`, init), params(leadId ? { clientId: id, leadId } : { clientId: id }));
const follow = (o: Record<string, unknown> = {}) => db.rows("lead_inbox_forms").push({
  id: crypto.randomUUID(), tenant_id: TA, client_id: CA, external_id: "act_111", page_id: PAGE, page_name: "Clinic", form_id: FORM, form_name: "Implant form", following: true,
  synced_to: null, cycle_since: null, cycle_started: null, next_cursor: null, due_at: EPOCH, locked_until: EPOCH, last_error: null, ...o });
const form = () => db.rows("lead_inbox_forms")[0];
const leads = () => db.rows("inbox_leads");
const events = (name?: string) => db.rows("conversion_events").filter((e) => !name || e.event_name === name);
const sync = async (body: unknown = { start: true }) => call(syncRoute, "/sync", { method: "POST", body });
const mark = async (body: unknown, id = leads()[0].id) => call(PATCH, `/${id}`, { method: "PATCH", body }, CA, id);
const saved = async (ids = [META]) => { follow(); hub.callTool.mockResolvedValue({ leads: ids.map((i) => hubLead(i)), next: null }); expect((await sync()).status).toBe(200); };

beforeEach(() => {
  db = seedDb(); state.db = db; state.user = UA_OWNER; state.missing.clear(); state.purged = 0; state.failErase = false;
  db.rows("memberships").push({ user_id: MANAGER, tenant_id: TA, role: "manager" }, { user_id: ANALYST, tenant_id: TA, role: "analyst" });
  const unique = (row: any, rows: any[]) => rows.some((r) => r.client_id === row.client_id && r.event_name === row.event_name && r.dedup_key === row.dedup_key) ? { message: "duplicate key", code: "23505" } : null;
  db.hooks.conversion_events = unique; db.hooks.meta_feedback_queue = unique;
  Object.assign(process.env, { LEADS_ENC_KEY: randomBytes(32).toString("base64"), CRON_SECRET: "cron-secret-123", META_APP_SECRET: "app-secret-0123456789", META_WEBHOOK_VERIFY_TOKEN: "verify-word-0123456789", ENTYLO_WEBHOOK_MASTER_KEY: "entylo-master-key-0123456789" });
  hub.callTool.mockReset().mockResolvedValue({ leads: [], next: null });
  logs = "";
  vi.spyOn(console, "error").mockImplementation((...a) => { logs += a.join(" "); });
});
afterEach(() => { vi.restoreAllMocks(); for (const k of ["LEADS_ENC_KEY", "CRON_SECRET", "META_APP_SECRET", "META_WEBHOOK_VERIFY_TOKEN", "ENTYLO_WEBHOOK_MASTER_KEY"]) delete process.env[k]; });

describe("who may do what", () => {
  const some = crypto.randomUUID();
  const all: [string, any, string, any, string][] = [
    ["sync", syncRoute, "/sync", { method: "POST", body: {} }, "contacts"], ["mark", PATCH, `/${some}`, { method: "PATCH", body: { status: "won" } }, "contacts"],
    ["delete one", deleteOne, `/${some}`, { method: "DELETE" }, "owner"], ["delete all", deleteAll, "", { method: "DELETE", body: { delete_all: true } }, "owner"],
    ["pages", formsGet, "/forms?account=act_111", {}, "owner"], ["follow", formsPut, "/forms", { method: "PUT", body: { account: "act_111", page_id: PAGE, form_ids: [] } }, "owner"],
    ["stop", stopForm, "/forms", { method: "DELETE", body: { id: some } }, "owner"], ["settings", settingsPut, "/settings", { method: "PUT", body: { keep_days: 90, share_with_meta: false } }, "owner"],
    ["export", exportGet, "/export", {}, "owner"],
  ];
  it.each(all)("%s", async (_n, fn, path, init, need) => {
    state.user = null;
    expect((await call(fn, path, init, CA, some)).status).toBe(401);
    for (const [user, ok] of [[UA_MEMBER, false], [ANALYST, false], [MANAGER, need === "contacts"], [UA_OWNER, true]] as const) {
      state.user = user;
      expect((await call(fn, path, init, CA, some)).status === 403, user).toBe(!ok);
      expect((await call(fn, path, init, CB, some)).status).toBe(404);
    }
    if (init.method) {
      const r = new Request("http://localhost/x", { method: init.method, headers: { origin: "https://evil.example" }, body: init.body && JSON.stringify(init.body) });
      expect((await fn(r, params({ clientId: CA, leadId: some }))).status).toBe(403);
    }
  });

  it("names, numbers and notes reach owner and manager only", async () => {
    await saved();
    await mark({ note: "Call after 6" });
    for (const user of [UA_OWNER, MANAGER]) {
      state.user = user;
      const r = await call(inbox);
      expect(r.headers.get("cache-control")).toContain("no-store");
      expect((await r.json()).rows[0]).toMatchObject({ form: "Implant form", ad: "Offer banner", note: "Call after 6", contact: { name: "Asha Rao", dial: "919800000001", email: "asha@example.com" } });
    }
    for (const user of [UA_MEMBER, ANALYST]) {
      state.user = user;
      const text = await (await call(inbox)).text();
      expect(JSON.parse(text)).toMatchObject({ can_edit: false, counts: { new: 1 }, rows: [{ hidden: true, contact: null, note: null, has_note: true }] });
      expect(text).not.toMatch(/Asha|98000|example\.com|after 6|v1\.|[0-9a-f]{64}/);
    }
  });

  it("a lead of another client cannot be changed or deleted", async () => {
    await saved();
    leads().push({ ...leads()[0], id: some, client_id: CB, tenant_id: TB });
    expect((await mark({ status: "won" }, some)).status).toBe(404);
    expect((await call(deleteOne, `/${some}`, { method: "DELETE" }, CA, some)).status).toBe(404);
    expect(leads()[1].status).toBe("new");
    expect((await (await call(inbox)).json()).rows).toHaveLength(1);
  });
});

describe("before it is set up", () => {
  it("says so without a table or key and never calls the hub", async () => {
    state.missing.add("lead_inbox_settings").add("lead_inbox_forms").add("inbox_leads");
    expect((await (await call(inbox)).json()).state).toBe("no_table");
    expect((await sync()).status).toBe(503);
    expect((await runLeads(svc())).set_up).toBe(false);
    state.missing.clear();
    process.env.LEADS_ENC_KEY = "nope";
    expect((await (await call(inbox)).json()).state).toBe("bad_key");
    delete process.env.LEADS_ENC_KEY;
    follow();
    expect((await (await call(inbox)).json()).state).toBe("no_key");
    expect((await sync()).status).toBe(409);
    const run = await runLeads(svc());
    expect(run).toMatchObject({ key: false, added: 0 });
    expect(state.purged).toBeGreaterThan(0);            // old leads go even when the rest is off
    expect(hub.callTool).not.toHaveBeenCalled();
  });
});

describe("reading leads", () => {
  it("stores no plain personal data anywhere, and says nothing about people in logs", async () => {
    await saved();
    hub.callTool.mockRejectedValue(new Error("Asha 9800000001"));
    await sync();
    const all = JSON.stringify(db.tables) + logs;
    expect(all).not.toMatch(/Asha|98000 ?00001|asha@/);
    expect(leads()[0]).toMatchObject({ client_id: CA, tenant_id: TA, status: "new", contact_enc: expect.stringMatching(/^v1\./), phone_hash: expect.stringMatching(/^[0-9a-f]{64}$/) });
  });

  it("goes page by page, remembers its place, and overlaps the next time without doubles", async () => {
    follow();
    hub.callTool.mockResolvedValueOnce({ leads: [hubLead()], next: "CUR" }).mockRejectedValueOnce(new HubError(200, "busy: later"));
    expect(await (await sync()).json()).toEqual({ added: 1, more: false });
    expect(form()).toMatchObject({ next_cursor: "CUR", last_error: "busy", synced_to: null, locked_until: EPOCH });
    const since = hub.callTool.mock.calls[0][2].since;
    expect(Date.now() / 1000 - since).toBeCloseTo(90 * 86400, -2);
    hub.callTool.mockResolvedValueOnce({ leads: [hubLead(), hubLead("1234567890123457")], next: null });
    expect(await (await sync()).json()).toEqual({ added: 1, more: false });
    expect(hub.callTool.mock.calls[2][2]).toMatchObject({ after: "CUR", since, external_id: "act_111", page_id: PAGE, form_id: FORM });
    expect(form()).toMatchObject({ next_cursor: null, last_error: null });
    hub.callTool.mockResolvedValueOnce({ leads: [hubLead()], next: null });
    await sync();
    expect(Date.now() / 1000 - hub.callTool.mock.calls[3][2].since).toBeGreaterThan(6 * 3600 - 5);
    expect(leads()).toHaveLength(2);
    expect(events("lead")).toHaveLength(2);
  });

  it("starts again when Meta no longer knows the saved place", async () => {
    follow({ next_cursor: "OLD", cycle_since: ago(24), cycle_started: ago(1) });
    hub.callTool.mockRejectedValue(new HubError(200, "notfound: gone"));
    await sync();
    expect(form()).toMatchObject({ next_cursor: null, last_error: "not_found" });
  });

  it("a deleted lead does not come back, and one older than the keep time is not stored", async () => {
    await saved();
    expect((await call(deleteOne, "/x", { method: "DELETE" }, CA, leads()[0].id)).status).toBe(200);
    db.rows("lead_inbox_settings").push({ client_id: CA, tenant_id: TA, keep_days: 30, share_with_meta: false });
    hub.callTool.mockResolvedValue({ leads: [hubLead(), hubLead("1234567890123458", { created_time: ago(24 * 31) })], next: null });
    expect((await (await sync()).json()).added).toBe(0);
    expect((await (await call(inbox)).json()).rows).toEqual([]);
  });

  it("skips a locked form, an account no longer connected, and a demo client", async () => {
    follow({ locked_until: new Date(Date.now() + 60_000).toISOString() });
    await sync();
    form().locked_until = EPOCH; form().external_id = "act_999777";
    await sync();
    expect(form().last_error).toBe("no_account");
    db.rows("clients")[0].is_demo = true; form().external_id = "act_111"; form().due_at = EPOCH;
    await runLeads(svc());
    expect(hub.callTool).not.toHaveBeenCalled();
    expect((await (await call(inbox)).json())).toMatchObject({ demo: true, counts: { won: 2 } });
    expect(await (await mark({ status: "won" }, "demo-lead-1")).json()).toMatchObject({ demo: true });
    expect((await call(formsGet, "/forms?account=act_111")).status).toBe(409);
  });

  it("marks people with the same number", async () => {
    await saved([META, "1234567890123457"]);
    expect((await (await call(inbox)).json()).rows.map((r: any) => r.same_number)).toEqual([1, 1]);
  });
});

describe("statuses become results", () => {
  const settle = () => events().filter((e) => e.event_name !== "lead").map((e) => e.event_name).sort();
  it("adds, corrects and takes back, once per stage", async () => {
    await saved();
    expect(await (await mark({ status: "interested" })).json()).toEqual({ status: "interested", sale_amount: null, counted: "yes", told_meta: false });
    expect(settle()).toEqual(["qualified"]);
    expect(events("qualified")[0]).toMatchObject({ source: "inbox", meta_lead_id: META, ad_id: "120003", campaign_id: "120001" });
    await mark({ status: "visit_booked" });
    await mark({ status: "won", amount: 45000 });
    expect(settle()).toEqual(["appointment", "qualified", "sale"]);
    await mark({ amount: 50000 });
    expect(events("sale")).toHaveLength(1);
    expect(events("sale")[0]).toMatchObject({ revenue: 50000, currency: "INR" });
    const { events: ev } = await loadQualityEvents(svc(), CA, { gte: ago(100), lte: ago(-1) });
    expect(computeQuality({ ads: [{ ad_id: "120003", name: "x", spend: 1000 }], events: ev, marks: [], limit: null }).rows[0]).toMatchObject({ leads: 1, qualified: 1, sales: 1 });
    await mark({ status: "not_useful" });
    expect(settle()).toEqual([]);
    expect(leads()[0]).toMatchObject({ sale_amount: null, outcome_pending: false });
  });

  it("keeps the status and lets the job finish when the result could not be written", async () => {
    await saved(); await mark({ status: "interested" });
    state.failErase = true;
    expect(await (await mark({ status: "new" })).json()).toMatchObject({ status: "new", counted: "later" });
    expect(leads()[0].outcome_pending).toBe(true);
    state.failErase = false;
    expect(await runLeads(svc())).toMatchObject({ results_fixed: 1 });
    expect(settle()).toEqual([]);
    expect(logs).not.toMatch(/98000/);
  });

  const queue = () => db.rows("meta_feedback_queue");
  const sharing = () => {
    db.rows("meta_feedback_settings").push({ client_id: CA, tenant_id: TA, enabled: true, dataset_id: "55555", external_id: "act_111" });
    db.rows("lead_inbox_settings").push({ client_id: CA, tenant_id: TA, keep_days: 180, share_with_meta: true });
  };
  it("queues for Meta only with the owner's word, never twice, and says when an undo came too late", async () => {
    await saved();
    db.rows("meta_feedback_settings").push({ client_id: CA, tenant_id: TA, enabled: true, dataset_id: "55555", external_id: "act_111" });
    await mark({ status: "interested" });
    expect(queue()).toEqual([]);
    await mark({ status: "new" });
    db.rows("lead_inbox_settings").push({ client_id: CA, tenant_id: TA, keep_days: 180, share_with_meta: true });
    await mark({ status: "interested" });
    expect(queue()).toMatchObject([{ event_name: "qualified", status: "waiting" }]);
    expect(await (await mark({ status: "new" })).json()).toMatchObject({ told_meta: false });
    expect(queue()).toEqual([]);
    await mark({ status: "interested" });
    queue()[0].status = "sent";
    expect(await (await mark({ status: "called" })).json()).toMatchObject({ told_meta: true });
    await mark({ status: "interested" });
    expect(queue()).toHaveLength(1);
    expect(settle()).toEqual(["qualified"]);
  });

  const fromEntylo = (o: Record<string, unknown> = {}) => {
    const raw = JSON.stringify({ dedup_key: "e1", lead_ref: "L1", ad_id: "120003", event_name: "qualified", event_time: ago(1), consent: true, meta_lead_id: META, ...o });
    const ts = String(Math.floor(Date.now() / 1000));
    if (db.rows("revenue_settings").length === 0) db.rows("revenue_settings").push({ client_id: CA, tenant_id: TA, enabled: true, secret_version: 1 });
    return entylo(new Request("http://localhost/api/webhooks/entylo", { method: "POST", body: raw, headers: { "x-entylo-client": CA, "x-entylo-timestamp": ts, "x-entylo-signature": signPayload(deriveSecret(process.env.ENTYLO_WEBHOOK_MASTER_KEY!, CA, 1), ts, raw) } }));
  };
  it("counts a person once when ENTYLO reports the same lead, before or after", async () => {
    await saved(); sharing();
    await mark({ status: "interested" });
    queue()[0].status = "sent";
    expect((await fromEntylo()).status).toBe(201);
    expect(events("qualified")).toMatchObject([{ source: "entylo" }]);
    expect(queue().map((q) => [q.dedup_key === "e1", q.status, q.reason ?? null])).toContainEqual([true, "skipped", "already_sent"]);
    await mark({ status: "won", amount: 100 });
    expect(settle()).toEqual(["qualified", "sale"]);
    expect(events("sale")[0].lead_ref).toBe("L1");
    const { events: ev } = await loadQualityEvents(svc(), CA, { gte: ago(100), lte: ago(-1) });
    expect(computeQuality({ ads: [{ ad_id: "120003", name: "x", spend: 1000 }], events: ev, marks: [], limit: null }).rows[0]).toMatchObject({ leads: 1, qualified: 1, sales: 1 });
  });
  it("still accepts a withdrawn consent from ENTYLO before migration 021 has been run", async () => {
    state.missing.add("lead_inbox_settings").add("lead_inbox_forms").add("inbox_leads");
    expect((await fromEntylo({ consent: false })).status).toBe(202);
  });
  it("tells Meta nothing more once ENTYLO says consent was withdrawn", async () => {
    await saved(); sharing();
    expect((await fromEntylo({ consent: false })).status).toBe(202);
    db.tables.conversion_events = [];
    await mark({ status: "interested" });
    expect(queue().filter((q) => q.status === "waiting")).toEqual([]);
  });
  it("does not add marks when ENTYLO reports without Meta's lead id", async () => {
    await saved();
    db.rows("conversion_events").push({ id: "z", client_id: CA, source: "entylo", dedup_key: "k", event_name: "qualified", event_time: ago(1), lead_ref: "L9", meta_lead_id: null });
    expect(await (await mark({ status: "interested" })).json()).toMatchObject({ counted: "no" });
    expect(events("qualified")).toHaveLength(1);
    expect((await (await call(inbox)).json()).results).toBe("entylo_no_id");
  });
  it("refuses bad input", async () => {
    await saved();
    for (const b of [{}, { status: "x" }, { amount: -1 }, { note: "x".repeat(501) }, { status: "won", phone: "1" }]) expect((await mark(b)).status).toBe(400);
  });
});

describe("forms and settings", () => {
  const answer = () => hub.callTool.mockImplementation(async (_t: string, tool: string) => (tool === "meta_lead_pages" ? { pages: [{ id: PAGE, name: "Clinic" }] } : { forms: [{ id: FORM, name: "Implant form", status: "ACTIVE", leads: 3 }] }));
  it("follows only forms Meta lists, and keeps the place when followed again", async () => {
    answer();
    const put = (form_ids: string[], account = "act_111") => call(formsPut, "/forms", { method: "PUT", body: { account, page_id: PAGE, form_ids } });
    expect((await put(["99999"])).status).toBe(400);
    expect((await put([FORM], "act_999777")).status).toBe(404);
    expect((await put([FORM])).status).toBe(200);
    expect(form()).toMatchObject({ client_id: CA, tenant_id: TA, form_name: "Implant form", page_name: "Clinic", following: true });
    form().synced_to = "2026-12-20T00:00:00.000Z";
    await put([]);
    expect(form().following).toBe(false);
    await put([FORM]);
    expect(form()).toMatchObject({ following: true, synced_to: "2026-12-20T00:00:00.000Z" });
    expect(db.rows("lead_inbox_forms")).toHaveLength(1);
  });
  it("shows the hub's plain sentence, but never an unknown error", async () => {
    hub.callTool.mockRejectedValue(new HubError(200, "permission: The access token needs more."));
    expect((await (await call(formsGet, "/forms?account=act_111")).json()).error).toBe("The access token needs more.");
    hub.callTool.mockRejectedValue(new HubError(500, "secret 10.0.0.1"));
    expect((await (await call(formsGet, "/forms?account=act_111")).json()).error).not.toContain("10.0.0.1");
    hub.callTool.mockRejectedValue(new HubError(200, "Reading leads is not enabled on this platform."));
    expect((await (await call(formsGet, "/forms?account=act_111")).json()).error).toContain("ENABLE_LEAD_SYNC");
  });
  it("needs the owner's word before sharing, and a sensible keep time", async () => {
    const put = (body: unknown) => call(settingsPut, "/settings", { method: "PUT", body });
    for (const b of [{ keep_days: 29, share_with_meta: false }, { keep_days: 366, share_with_meta: false }, { keep_days: 90, share_with_meta: true }]) expect((await put(b)).status).toBe(400);
    expect((await put({ keep_days: 90, share_with_meta: true, people_agreed: true })).status).toBe(200);
    expect(db.rows("lead_inbox_settings")[0]).toMatchObject({ client_id: CA, tenant_id: TA, keep_days: 90, confirmed_by: UA_OWNER });
  });
  it("downloads a safe file", async () => {
    follow();
    hub.callTool.mockResolvedValue({ leads: [hubLead(META, { answers: [{ name: "full_name", values: ["=1+1"] }] })], next: null });
    await sync();
    const r = await call(exportGet, "/export");
    expect(r.headers.get("content-disposition")).toContain("attachment");
    expect(await r.text()).toContain(`"'=1+1"`);
  });
});

describe("cron and Meta webhook", () => {
  it("cron needs its secret and notes that it ran", async () => {
    const run = (h: Record<string, string>) => cron(new Request("http://localhost/api/cron/leads", { method: "POST", headers: h }));
    expect((await run({})).status).toBe(401);
    follow(); hub.callTool.mockResolvedValue({ leads: [hubLead()], next: null });
    expect(await (await run({ "x-cron-secret": "cron-secret-123" })).json()).toMatchObject({ added: 1, forms: 1, errors: 0 });
    expect(db.rows("cron_heartbeats")[0].name).toBe("leads");
    delete process.env.CRON_SECRET;
    expect((await run({ "x-cron-secret": "cron-secret-123" })).status).toBe(404);
    expect((await cronGet()).status).toBe(405);
  });
  it("a signed notice only marks the followed form as due", async () => {
    const later = new Date(Date.now() + HOUR).toISOString();
    follow({ due_at: later }); follow({ due_at: later, form_id: "80002" });
    const raw = JSON.stringify({ object: "page", entry: [{ id: PAGE, changes: [{ field: "leadgen", value: { leadgen_id: META, form_id: FORM } }] }] });
    const post = (body: string, sig: string) => hook(new Request("http://localhost/api/webhooks/meta-leads", { method: "POST", body, headers: { "x-hub-signature-256": sig } }));
    const sign = (b: string) => "sha256=" + createHmac("sha256", process.env.META_APP_SECRET!).update(b).digest("hex");
    expect((await post(raw, "sha256=" + "0".repeat(64))).status).toBe(401);
    expect(form().due_at).toBe(later);
    const r = await post(raw, sign(raw));
    expect([r.status, await r.json()]).toEqual([200, { ok: true }]);
    expect(form().due_at < later).toBe(true);
    expect(db.rows("lead_inbox_forms")[1].due_at).toBe(later);
    expect(hub.callTool).not.toHaveBeenCalled();
    const big = "x".repeat(300_000);
    expect((await post(big, sign(big))).status).toBe(413);
    delete process.env.META_APP_SECRET;
    expect((await post(raw, "x")).status).toBe(404);
  });
  it("answers Meta's address check", async () => {
    const get = (t: string) => hookGet(new Request(`http://localhost/x?hub.mode=subscribe&hub.challenge=42&hub.verify_token=${t}`));
    expect(await (await get("verify-word-0123456789")).text()).toBe("42");
    expect((await get("wrong")).status).toBe(403);
    delete process.env.META_WEBHOOK_VERIFY_TOKEN;
    expect((await get("")).status).toBe(404);
  });
});
