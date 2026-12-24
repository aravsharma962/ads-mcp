import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { seedDb, req, params, UA_OWNER, UA_MEMBER, UB_OWNER, CA, TA, TB } from "@/test/harness";
import type { FakeDb } from "@/test/fakeDb";

const state = vi.hoisted(() => ({ db: null as any, user: null as string | null }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => state.db.session(state.user) }));
const hub = vi.hoisted(() => ({ callTool: vi.fn() }));
vi.mock("@/lib/hub", () => ({ HubError: class extends Error {}, callTool: hub.callTool }));

import { POST } from "./clients/[clientId]/launch/route";
import { GET as SEARCH } from "./clients/[clientId]/launch/search/route";
import { GET as FORMS, POST as NEW_FORM } from "./clients/[clientId]/launch/forms/route";
import { POST as AUDIENCE } from "./clients/[clientId]/audiences/route";

let db: FakeDb;
const PAGE = "1000000000001";
const launch = (body: unknown, id = CA) => POST(req(`/api/clients/${id}/launch`, { method: "POST", body }), params({ clientId: id }));
const find = (q: Record<string, string>) => SEARCH(req(`/x?${new URLSearchParams({ account: "act_111", ...q })}`), params({ clientId: CA }));
const forms = (q: Record<string, string> = {}) => FORMS(req(`/x?${new URLSearchParams({ account: "act_111", page_id: PAGE, ...q })}`), params({ clientId: CA }));
const newForm = (body: unknown) => NEW_FORM(req("/x", { method: "POST", body }), params({ clientId: CA }));
const sent = (n = 0) => hub.callTool.mock.calls[n][2];
const listText = (rows: unknown[]) => ({ ok: true, data: `Found ${rows.length}:\n\n• x\n${JSON.stringify(rows, null, 2)}` });

const CAMPAIGN = { step: "campaign", account: "act_111", name: "Smile", daily_budget: 1000, objective: "OUTCOME_LEADS" };
const ADSET = { step: "adset", account: "act_111", campaign_id: "120200000001", name: "City", objective: "OUTCOME_LEADS", countries: ["IN"], age_min: 25, age_max: 50, gender: "all" };
const AD = { step: "ad", account: "act_111", ad_set_id: "120200000002", name: "Ad", page_id: PAGE, image_url: "https://cdn.example.com/a.jpg", message: "Book a visit", headline: "Dental care" };
const FORM = { account: "act_111", page_id: PAGE, name: "Visit", privacy_url: "https://example.com/privacy", website_url: "https://example.com", thank_you: "We will call you.", fields: ["FULL_NAME", "PHONE"], custom_questions: ["Which branch suits you?"], higher_intent: true };
const GGN = { type: "city", key: "1024", name: "Gurugram", country_code: "IN" };

beforeEach(() => {
  db = seedDb(); state.db = db; state.user = UA_OWNER;
  process.env.META_WRITES_ENABLED = "1";
  hub.callTool.mockReset().mockResolvedValue({ ok: true, data: "Ad set created successfully!\nID: 120200000001\nName: x" });
});
afterEach(() => { delete process.env.META_WRITES_ENABLED; });

describe("destinations", () => {
  it.each([["form", "ON_AD", "LEAD_GENERATION"], ["whatsapp", "WHATSAPP", "CONVERSATIONS"]])("%s: no pixel, the Page is the promoted object, cost goal kept, all paused", async (destination, type, goal) => {
    expect((await launch({ ...CAMPAIGN, destination, cost_goal: 400 })).status).toBe(201);
    expect(sent(0).arguments).toMatchObject({ objective: "OUTCOME_LEADS", bid_strategy: "COST_CAP", status: "PAUSED" });
    expect((await launch({ ...ADSET, destination, page_id: PAGE, cost_goal: 400 })).status).toBe(201);
    expect(sent(1).arguments).toMatchObject({ status: "PAUSED", destination_type: type, optimization_goal: goal, promoted_object: { page_id: PAGE }, bid_amount: 40000, billing_event: "IMPRESSIONS" });
    expect(JSON.stringify(hub.callTool.mock.calls)).not.toMatch(/ACTIVE|pixel/);
  });
  it("creatives use the builder's own destination and never a link", async () => {
    await launch({ ...AD, destination: "form", lead_form_id: "998877665544", call_to_action_type: "SIGN_UP" });
    expect(sent(0).arguments).toEqual({ name: "Ad", page_id: PAGE, image_url: AD.image_url, message: AD.message, headline: AD.headline, destination: { type: "lead_form", lead_form_id: "998877665544" }, call_to_action_type: "SIGN_UP" });
    expect(sent(1).arguments.status).toBe("PAUSED");
    hub.callTool.mockClear();
    await launch({ ...AD, destination: "whatsapp" });
    expect(sent(0).arguments).toMatchObject({ destination: { type: "whatsapp" }, call_to_action_type: "WHATSAPP_MESSAGE" });
    expect(sent(0).arguments.link_url).toBeUndefined();
  });
  it("wrong combinations are 400 and never reach the hub", async () => {
    for (const bad of [
      CAMPAIGN, { ...CAMPAIGN, destination: "form", objective: "OUTCOME_TRAFFIC" }, { ...CAMPAIGN, destination: "whatsapp", objective: "OUTCOME_SALES", pixel_id: "1234567" }, { ...CAMPAIGN, destination: "sms" },
      { ...ADSET, destination: "form" }, { ...ADSET, destination: "whatsapp", page_id: "abc" },
      { ...AD, destination: "form", call_to_action_type: "SIGN_UP" }, { ...AD, destination: "form", lead_form_id: "998877665544", call_to_action_type: "SHOP_NOW" },
      { ...AD, destination: "whatsapp", link_url: "https://example.com" }, { ...AD, destination: "whatsapp", call_to_action_type: "SHOP_NOW" }, { ...AD, call_to_action_type: "SIGN_UP" },
      { ...AD, link_url: "https://example.com", call_to_action_type: "SIGN_UP", lead_form_id: "998877665544" },
    ]) expect((await launch(bad)).status, JSON.stringify(bad)).toBe(400);
    expect(hub.callTool).not.toHaveBeenCalled();
  });
  it("no answer from the builder never claims that nothing was created", async () => {
    for (const m of ["The data service is unavailable. Try again later.", "Builder error (HTTP 502).", "Builder is unreachable. It may be waking up; try again in a minute."]) {
      hub.callTool.mockRejectedValueOnce(new Error(m));
      const r = await launch({ ...CAMPAIGN, destination: "form" });
      expect(r.status).toBe(503);
      expect((await r.json()).error).toMatch(/may or may not have been created/);
    }
  });
});

describe("places", () => {
  it("cities with a radius and interests reach Meta", async () => {
    const r = await launch({ ...ADSET, objective: "OUTCOME_TRAFFIC", countries: [], places: [{ ...GGN, radius_km: 25 }], interests: [{ id: "6003", name: "Dentistry" }] });
    expect(r.status).toBe(201);
    expect(sent().arguments.targeting).toMatchObject({ geo_locations: { cities: [{ key: "1024", radius: 25, distance_unit: "kilometer" }] }, flexible_spec: [{ interests: [{ id: "6003", name: "Dentistry" }] }], targeting_automation: { advantage_audience: 0 } });
  });
  it("bad radius and overlaps are 400 with a plain reason", async () => {
    const t = { ...ADSET, objective: "OUTCOME_TRAFFIC" };
    expect((await (await launch({ ...t, countries: [], places: [{ ...GGN, radius_km: 10 }] })).json()).error).toMatch(/17 to 80 km/);
    expect((await (await launch({ ...t, places: [GGN] })).json()).error).toMatch(/already covered/);
    expect(hub.callTool).not.toHaveBeenCalled();
  });
});

describe("property ads", () => {
  const T = { ...ADSET, objective: "OUTCOME_TRAFFIC" };
  it("are refused where Meta needs the Housing category, at every step", async () => {
    db.rows("clients").find((c: any) => c.id === CA)!.name = "Scaler Realty";
    for (const body of [
      { ...CAMPAIGN, objective: "OUTCOME_TRAFFIC", countries: ["GB"] }, { ...T, countries: ["AE", "US"] }, { ...T, countries: [], places: [{ ...GGN, name: "Toronto", country_code: "CA" }] },
      { ...AD, link_url: "https://example.com", call_to_action_type: "LEARN_MORE", countries: ["DE"] },
    ]) {
      const r = await launch(body);
      expect(r.status).toBe(409);
      expect((await r.json()).error).toMatch(/Housing category/);
    }
    expect(hub.callTool).not.toHaveBeenCalled();
    expect((await launch({ ...T, countries: ["IN", "AE"] })).status).toBe(201);
  });
  it("the profile counts, only the client's own, and copy alone is enough", async () => {
    const row = { client_id: CA, version: 1, objective: "Sell 3 BHK homes", offers: [] };
    db.rows("business_profiles").push({ ...row, tenant_id: TB });
    expect((await launch({ ...T, countries: ["US"] })).status).toBe(201);
    db.rows("business_profiles").push({ ...row, tenant_id: TA });
    expect((await launch({ ...T, countries: ["US"] })).status).toBe(409);
    db.tables.business_profiles = [];
    const ad = { ...AD, message: "Luxury villas in Goa", link_url: "https://example.com", call_to_action_type: "LEARN_MORE" };
    expect((await launch({ ...ad, countries: ["GB"] })).status).toBe(409);
    expect((await launch(ad)).status).toBe(400);           // property, but the countries were not told
    expect((await launch({ ...ad, countries: ["IN"] })).status).toBe(201);
  });
  it("lookalikes too, other businesses not", async () => {
    const look = (country: string) => AUDIENCE(req("/x", { method: "POST", body: { kind: "lookalike", account: "act_111", name: "LAL", source_audience_id: "6000000001", country, ratio_percent: 1 } }), params({ clientId: CA }));
    hub.callTool.mockResolvedValue({ data: { id: "6000000009" } });
    expect((await look("US")).status).toBe(201);
    db.rows("clients").find((c: any) => c.id === CA)!.name = "Krishna Estates";
    expect((await look("US")).status).toBe(409);
    expect((await look("IN")).status).toBe(201);
  });
});

describe("GET launch/search", () => {
  it("works with writes off and returns only readable cities and states", async () => {
    delete process.env.META_WRITES_ENABLED;
    hub.callTool.mockResolvedValue(listText([
      { key: "1024", name: "Gurugram", type: "city", country_code: "IN", country_name: "India", region: "Haryana", region_id: 1728 },
      { key: "1728", name: "Haryana", type: "region", country_code: "IN" }, { key: "IN", name: "India", type: "country", country_code: "IN" }, { key: "x", name: "Bad", type: "city" }, null,
    ]));
    const r = await find({ kind: "place", q: "Guru\ngram" });
    expect(r.status).toBe(200);
    expect((await r.json()).items).toEqual([
      { type: "city", key: "1024", name: "Gurugram", country_code: "IN", region: "Haryana", region_id: "1728" }, { type: "region", key: "1728", name: "Haryana", country_code: "IN" },
    ]);
    expect(hub.callTool.mock.calls[0].slice(0, 2)).toEqual([TA, "meta_build"]);
    expect(sent()).toEqual({ external_id: "act_111", tool: "ads_search_geo_locations", arguments: { query: "Guru gram", location_types: ["city", "region"], limit: 15 } });
  });
  it("interests", async () => {
    hub.callTool.mockResolvedValue(listText([{ id: "6003", name: "Yoga", audience_size_upper_bound: 900 }, { id: "", name: "x" }]));
    expect((await (await find({ kind: "interest", q: "yoga" })).json()).items).toEqual([{ id: "6003", name: "Yoga", people: 900 }]);
  });
  it("roles, tenants, accounts and bad input stop before the hub", async () => {
    const q = { kind: "place", q: "Delhi" };
    state.user = UA_MEMBER; expect((await find(q)).status).toBe(403);
    state.user = null; expect((await find(q)).status).toBe(401);
    state.user = UB_OWNER; expect((await find(q)).status).toBe(404);
    state.user = UA_OWNER;
    expect((await find({ ...q, account: "act_999777" })).status).toBe(404);
    for (const bad of [{ kind: "place", q: "D" }, { kind: "zip", q: "Delhi" }, { kind: "place", q: "x".repeat(81) }]) expect((await find(bad)).status).toBe(400);
    expect(hub.callTool).not.toHaveBeenCalled();
  });
  it("plain messages on failure", async () => {
    hub.callTool.mockRejectedValueOnce(new Error("secret EAAabcdefghijkl"));
    const r = await find({ kind: "place", q: "Delhi" });
    expect(r.status).toBe(503);
    expect(JSON.stringify(await r.json())).not.toMatch(/secret|EAA/);
    hub.callTool.mockResolvedValueOnce({ data: "nonsense" });
    expect((await find({ kind: "place", q: "Delhi" })).status).toBe(502);
  });
});

describe("launch/forms", () => {
  it("lists active forms without anything about people", async () => {
    hub.callTool.mockResolvedValue(listText([
      { id: "998877665544", name: "Visit", status: "ACTIVE", leads_count: 12, questions: [{ key: "phone", label: "Phone", type: "PHONE" }], field_data: "9876543210" }, { id: "998877665545", name: "Old", status: "ARCHIVED" },
    ]));
    const r = await forms();
    expect(await r.json()).toEqual({ forms: [{ id: "998877665544", name: "Visit", leads: 12, questions: ["Phone"] }] });
    expect(sent()).toMatchObject({ tool: "ads_get_lead_forms", arguments: { page_id: PAGE } });
    hub.callTool.mockResolvedValue({ data: "Found 0 lead form(s):\n\nNo lead forms found.\n--- open ---\n[]\n--- End ---" });
    expect(await (await forms()).json()).toEqual({ forms: [] });
  });
  it("makes a form with the builder's argument names", async () => {
    hub.callTool.mockResolvedValue({ data: "Lead form created successfully!\nID: 998877665544\nName: Visit\nQuestions: 3\nPage: 1000000000001" });
    const r = await newForm(FORM);
    expect(r.status).toBe(201);
    expect(await r.json()).toEqual({ id: "998877665544" });
    expect(sent()).toEqual({ external_id: "act_111", tool: "ads_create_lead_form", arguments: {
      page_id: PAGE, name: "Visit", questions: [{ type: "FULL_NAME" }, { type: "PHONE" }, { type: "CUSTOM", key: "question_1", label: "Which branch suits you?" }],
      privacy_policy_url: "https://example.com/privacy", is_optimized_for_quality: true,
      thank_you_page: { title: "Thank you", body: "We will call you.", button_type: "VIEW_WEBSITE", button_text: "Visit website", website_url: "https://example.com" },
    } });
  });
  it("refuses bad forms", async () => {
    for (const bad of [
      { privacy_url: "http://example.com" }, { privacy_url: "https://localhost/x" }, { fields: ["FULL_NAME"] }, { fields: ["PHONE", "PHONE"] }, { fields: ["PHONE", "DOB"] },
      { fields: ["FULL_NAME", "PHONE", "EMAIL", "CITY"], custom_questions: ["One more?", "And two?"] }, { custom_questions: ["Your Aadhaar number?"] }, { custom_questions: ["What is your PAN number"] },
      { custom_questions: ["Any medical conditions?"] }, { name: "" }, { thank_you: "" }, { page_id: "me" }, { gated_file_url: "https://x.in/a.pdf" },
    ]) expect((await newForm({ ...FORM, ...bad })).status, JSON.stringify(bad)).toBe(400);
    expect(hub.callTool).not.toHaveBeenCalled();
  });
  it("owner only, own tenant and account only, off without the switch, same origin", async () => {
    const run = async (n: number) => { expect((await newForm(FORM)).status).toBe(n); expect((await forms()).status).toBe(n); };
    state.user = UA_MEMBER; await run(403);
    state.user = null; await run(401);
    state.user = UB_OWNER; await run(404);
    state.user = UA_OWNER;
    expect((await newForm({ ...FORM, account: "act_999777" })).status).toBe(404);
    expect((await forms({ account: "act_999777" })).status).toBe(404);
    delete process.env.META_WRITES_ENABLED; await run(409);
    process.env.META_WRITES_ENABLED = "1";
    const evil = new Request("http://localhost/x", { method: "POST", headers: { origin: "https://evil.example" }, body: JSON.stringify(FORM) });
    expect((await NEW_FORM(evil, params({ clientId: CA }))).status).toBe(403);
    expect(hub.callTool).not.toHaveBeenCalled();
  });
  it("says what to fix in Meta, and warns before a second try", async () => {
    hub.callTool.mockRejectedValueOnce(new Error("Meta returned no Page access token for page 1: the person has to manage the Page"));
    expect((await (await newForm(FORM)).json()).error).toMatch(/must manage this Page/);
    hub.callTool.mockRejectedValueOnce(new Error("(#100) You must accept the Lead Generation Terms of Service EAAxyzxyzxyzxyz"));
    expect((await (await newForm(FORM)).json()).error).toBe("Accept Meta's Lead Ads terms for this Page in Meta first, then try again.");
    hub.callTool.mockResolvedValueOnce({ data: "ok?" });
    expect((await (await newForm(FORM)).json()).error).toMatch(/Load the list/);
  });
});
