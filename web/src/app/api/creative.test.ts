import { describe, it, expect, vi, beforeEach } from "vitest";
import { seedDb, req, params, UA_OWNER, UA_MEMBER, UB_OWNER, CA, CB, TA } from "@/test/harness";
import type { FakeDb } from "@/test/fakeDb";

const state = vi.hoisted(() => ({ db: null as any, user: null as string | null }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => state.db.session(state.user) }));
vi.mock("@/lib/supabase/service", () => ({ createServiceClient: () => ({ from: (t: string) => state.db.from(t) }) }));
const ai = vi.hoisted(() => ({ provider: null as any }));
vi.mock("@/lib/ai", () => ({ getProvider: () => ai.provider }));
const usage = vi.hoisted(() => ({ cap: vi.fn(), record: vi.fn() }));
vi.mock("@/lib/usage", () => ({ assertWithinCap: usage.cap, recordUsage: usage.record }));
const act = vi.hoisted(() => ({ load: vi.fn() }));
vi.mock("@/lib/actions/data", async (orig) => ({ ...(await orig<typeof import("@/lib/actions/data")>()), loadActionsData: act.load }));

import { GET as listGet, POST as createPost } from "./clients/[clientId]/creative/route";
import { GET as histGet, PATCH as patch } from "./clients/[clientId]/creative/[assetId]/route";
import { GET as fatigueGet } from "./clients/[clientId]/creative/fatigue/route";
import { POST as genPost } from "./clients/[clientId]/creative/generate/route";

const A1 = "a5a50000-0000-4000-8000-000000000001";
let db: FakeDb;
let n = 0;
const seedAsset = (o: Record<string, unknown> = {}) => {
  const row = { id: A1, tenant_id: TA, client_id: CA, root_id: A1, parent_id: null, version: 1, kind: "headline", content: "Free roof check this week", angle: null, status: "draft", ad_id: null, policy_flags: [], created_by: UA_OWNER, created_at: "2026-12-01T00:00:00Z", updated_at: "2026-12-01T00:00:00Z", ...o };
  db.rows("creative_assets").push(row);
  return row;
};
const list = (cid = CA) => listGet(req(`/api/clients/${cid}/creative`), params({ clientId: cid }));
const create = (body: unknown, cid = CA) => createPost(req(`/api/clients/${cid}/creative`, { method: "POST", body }), params({ clientId: cid }));
const hist = (id = A1, cid = CA) => histGet(req(`/api/clients/${cid}/creative/${id}`), params({ clientId: cid, assetId: id }));
const edit = (body: unknown, id = A1, cid = CA) => patch(req(`/api/clients/${cid}/creative/${id}`, { method: "PATCH", body }), params({ clientId: cid, assetId: id }));
const gen = (body: unknown, cid = CA) => genPost(req(`/api/clients/${cid}/creative/generate`, { method: "POST", body }), params({ clientId: cid }));
const fatigue = (cid = CA) => fatigueGet(req(`/api/clients/${cid}/creative/fatigue`), params({ clientId: cid }));

beforeEach(() => {
  db = seedDb(); state.db = db; state.user = UA_OWNER;
  usage.cap.mockReset().mockResolvedValue(undefined); usage.record.mockReset().mockResolvedValue(undefined);
  act.load.mockReset();
  ai.provider = null;
  delete process.env.AI_MODEL_CLAUDE; delete process.env.ANTHROPIC_API_KEY;
  n++;
});

describe("library", () => {
  it("401 signed out, 404 other agency; members can read, latest version only", async () => {
    state.user = null;
    expect((await list()).status).toBe(401);
    state.user = UB_OWNER;
    expect((await list()).status).toBe(404);
    seedAsset();
    seedAsset({ id: "a5a50000-0000-4000-8000-000000000002", root_id: A1, parent_id: A1, version: 2, content: "Free roof check", created_at: "2026-12-02T00:00:00Z" });
    state.user = UA_MEMBER;
    const body = await (await list()).json();
    expect(body.assets).toHaveLength(1);
    expect(body.assets[0].version).toBe(2);
    expect(body.policy_note).toMatch(/not an approval from Meta/);
  });
  it("creates a draft with policy notes; length limits and bad types are 400", async () => {
    const r = await create({ kind: "headline", content: "  Guaranteed results in 7 days  " });
    expect(r.status).toBe(201);
    const { asset } = await r.json();
    expect(asset).toMatchObject({ status: "draft", version: 1, content: "Guaranteed results in 7 days", tenant_id: TA, client_id: CA });
    expect(asset.root_id).toBe(asset.id);
    expect(asset.policy_flags.length).toBeGreaterThan(0);
    expect((await create({ kind: "headline", content: "x".repeat(81) })).status).toBe(400);
    expect((await create({ kind: "banner", content: "hello there" })).status).toBe(400);
    expect((await create({ kind: "headline", content: "   " })).status).toBe(400);
  });
  it("members cannot create; other agency 404; cross-origin blocked", async () => {
    state.user = UA_MEMBER;
    expect((await create({ kind: "cta", content: "Call now" })).status).toBe(403);
    state.user = UA_OWNER;
    expect((await create({ kind: "cta", content: "Call now" }, CB)).status).toBe(404);
    const r = createPost(new Request("http://localhost/api/x", { method: "POST", headers: { origin: "https://evil.example", "content-type": "application/json" }, body: "{}" }), params({ clientId: CA }));
    expect((await r).status).toBe(403);
    expect(db.rows("creative_assets")).toHaveLength(0);
  });
});

describe("edit, status and history", () => {
  it("an edit adds version 2 as a draft and keeps version 1 untouched", async () => {
    seedAsset({ status: "approved" });
    const r = await edit({ content: "Free roof check, no obligation" });
    expect(r.status).toBe(201);
    const v2 = (await r.json()).asset;
    expect(v2).toMatchObject({ version: 2, status: "draft", root_id: A1, parent_id: A1 });
    expect(db.rows("creative_assets").find((x: any) => x.id === A1)?.status).toBe("approved");
    const h = await (await hist(v2.id)).json();
    expect(h.versions.map((v: any) => v.version)).toEqual([2, 1]);
  });
  it("editing an old version, or the same text, is 409", async () => {
    seedAsset();
    seedAsset({ id: "a5a50000-0000-4000-8000-000000000002", root_id: A1, parent_id: A1, version: 2 });
    expect((await edit({ content: "Something new here" })).status).toBe(409);
    expect((await edit({ content: "Free roof check this week" }, "a5a50000-0000-4000-8000-000000000002")).status).toBe(409);
  });
  it("creative editors edit drafts only; analysts cannot edit", async () => {
    db.rows("tenant_members").push({ user_id: UA_MEMBER, tenant_id: TA, role: "creative_editor" });
    state.user = UA_MEMBER;
    seedAsset({ status: "approved" });
    expect((await edit({ content: "A changed approved text" })).status).toBe(403);
  });
  it("approve: owner can; text needing review requires acknowledge_review", async () => {
    seedAsset();
    expect((await edit({ status: "approved" })).status).toBe(200);
    expect(db.rows("creative_assets")[0].status).toBe("approved");
    db.rows("creative_assets").length = 0;
    seedAsset({ content: "Lose 10 kg in a month, before and after photos" });
    const r = await edit({ status: "approved" });
    expect(r.status).toBe(409);
    expect(db.rows("creative_assets")[0].status).toBe("draft");
    expect((await edit({ status: "approved", acknowledge_review: true })).status).toBe(200);
  });
  it("members cannot change status; only the newest version can; bad transitions 409", async () => {
    seedAsset();
    state.user = UA_MEMBER;
    expect((await edit({ status: "approved" })).status).toBe(403);
    state.user = UA_OWNER;
    seedAsset({ id: "a5a50000-0000-4000-8000-000000000002", root_id: A1, parent_id: A1, version: 2 });
    expect((await edit({ status: "approved" })).status).toBe(409);
    expect((await edit({ status: "draft" }, "a5a50000-0000-4000-8000-000000000002")).status).toBe(409);
    expect((await edit({ status: "bogus" }, "a5a50000-0000-4000-8000-000000000002")).status).toBe(400);
  });
  it("body must hold text or status, not both or neither", async () => {
    seedAsset();
    expect((await edit({})).status).toBe(400);
    expect((await edit({ content: "New words here", status: "approved" })).status).toBe(400);
  });
  it("other agency and bad ids are 404", async () => {
    seedAsset();
    state.user = UB_OWNER;
    expect((await hist()).status).toBe(404);
    expect((await edit({ status: "approved" })).status).toBe(404);
    state.user = UA_OWNER;
    expect((await hist("nope")).status).toBe(404);
    expect((await hist("a5a50000-0000-4000-8000-0000000000ff")).status).toBe(404);
  });
});

describe("fatigue", () => {
  it("returns read-only fatigue rows and the ad account flag", async () => {
    act.load.mockResolvedValue({ adAccount: true, rules: {}, actions: [{ ad_id: "1", name: "Ad 1", verdict: "pause", confidence: "high", reasons: [], signals: { frequency: true, ctr_drop: true, cost_rise: false }, recent: { spend: 100 } }] });
    const body = await (await fatigue()).json();
    expect(body.ad_account).toBe(true);
    expect(body.ads[0]).toMatchObject({ ad_id: "1", level: "fatigued" });
  });
  it("401, 404 and a plain 502 when the hub fails", async () => {
    state.user = null;
    expect((await fatigue()).status).toBe(401);
    state.user = UB_OWNER;
    expect((await fatigue()).status).toBe(404);
    state.user = UA_MEMBER;
    act.load.mockRejectedValue(new Error("secret internal detail"));
    const r = await fatigue();
    expect(r.status).toBe(502);
    expect(JSON.stringify(await r.json())).not.toMatch(/secret/);
  });
});

describe("generate", () => {
  const configure = (text: string) => {
    process.env.AI_MODEL_CLAUDE = "m"; process.env.ANTHROPIC_API_KEY = "k";
    ai.provider = { name: "fake", complete: vi.fn(async () => ({ text, toolCalls: [], tokensIn: 5, tokensOut: 6 })) };
  };
  const brief = { brief: "Roof repair in Pune, free inspection offer", kind: "headline", count: 2 };
  it("409 with a clear message when AI is not configured; nothing saved", async () => {
    const r = await gen(brief);
    expect(r.status).toBe(409);
    expect((await r.json()).error).toMatch(/AI is not set up/);
    expect(db.rows("creative_assets")).toHaveLength(0);
  });
  it("saves usable variants as drafts with flags and records usage", async () => {
    configure(JSON.stringify({ variants: [{ content: "Free roof inspection in Pune", angle: "offer" }, { content: "Guaranteed leak-free roof", angle: "promise" }, { content: "Free roof inspection in Pune" }] }));
    const r = await gen(brief);
    expect(r.status).toBe(201);
    const body = await r.json();
    expect(body.assets).toHaveLength(2);
    expect(body.assets.every((x: any) => x.status === "draft" && x.version === 1)).toBe(true);
    expect(body.assets[1].policy_flags.length).toBeGreaterThan(0);
    expect(body.dropped).toBe(1);
    expect(usage.record).toHaveBeenCalledWith(expect.objectContaining({ tenantId: TA, tokensIn: 5, tokensOut: 6 }), expect.anything());
  });
  it("502 when nothing usable comes back; 403 members; 400 bad input; 429 at monthly cap", async () => {
    configure("not json");
    expect((await gen(brief)).status).toBe(502);
    expect(db.rows("creative_assets")).toHaveLength(0);
    expect((await gen({ brief: "short", kind: "headline" })).status).toBe(400);
    state.user = UA_MEMBER;
    expect((await gen(brief)).status).toBe(403);
    state.user = UA_OWNER;
    usage.cap.mockRejectedValue(new Error("cap"));
    expect((await gen(brief)).status).toBe(429);
  });
  it("404 for another agency's client", async () => {
    configure("{}");
    expect((await gen(brief, CB)).status).toBe(404);
  });
});
