import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { seedDb, req, params, UA_OWNER, UA_MEMBER, UB_OWNER, CA, CB, TA, TB } from "@/test/harness";
import type { FakeDb } from "@/test/fakeDb";

const state = vi.hoisted(() => ({ db: null as any, user: null as string | null, missing: false }));
const chain = (r: unknown): any => new Proxy({}, { get: (_t, k) => (k === "then" ? (f: any) => Promise.resolve(r).then(f) : () => chain(r)) });
const from = (t: string) => (state.missing && t === "competitor_ads" ? chain({ data: null, error: { message: "no", code: "PGRST205" } }) : state.db.from(t));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ ...state.db.session(state.user), from }) }));
vi.mock("@/lib/supabase/service", () => ({ createServiceClient: () => ({ from }) }));
const ai = vi.hoisted(() => ({ complete: vi.fn() }));
vi.mock("@/lib/ai", () => ({ getProvider: () => ({ name: "fake", complete: ai.complete }) }));
const usage = vi.hoisted(() => ({ cap: vi.fn(), record: vi.fn() }));
vi.mock("@/lib/usage", () => ({ assertWithinCap: usage.cap, recordUsage: usage.record }));

import { GET, POST } from "./clients/[clientId]/competitors/[competitorId]/ads/route";
import { POST as ideasPost } from "./clients/[clientId]/competitors/[competitorId]/ads/ideas/route";

const COMP = "c0c00000-0000-4000-8000-000000000001", COMP_B = "c0c00000-0000-4000-8000-000000000002";
const PASTE = "Library ID: 1234567\nStarted running on 5 Oct 2026\nRival\nSponsored\nBoards that glow all night long\nLibrary ID: 7654321\nRival\nSponsored\nFree design visit this week";
let db: FakeDb;
let clock = Date.parse("2026-12-12T10:00:00.000Z");
const at = (id = COMP, c = CA) => params({ clientId: c, competitorId: id });
const paste = (body: unknown = { text: PASTE }, id = COMP, c = CA) => POST(req("/x", { method: "POST", body }), at(id, c));
const list = (id = COMP, c = CA) => GET(req("/x"), at(id, c));
const ideas = (id = COMP, c = CA) => ideasPost(req("/x", { method: "POST" }), at(id, c));

beforeEach(() => {
  db = seedDb(); Object.assign(state, { db, user: UA_OWNER, missing: false });
  db.rows("competitors").push({ id: COMP, tenant_id: TA, client_id: CA, name: "Rival", deleted_at: null }, { id: COMP_B, tenant_id: TB, client_id: CB, name: "B", deleted_at: null });
  for (const f of [ai.complete, usage.cap, usage.record]) f.mockReset();
  vi.stubEnv("AI_MODEL_CLAUDE", "m"); vi.stubEnv("ANTHROPIC_API_KEY", "k"); vi.stubEnv("AI_PROVIDER", "");
  vi.useFakeTimers({ toFake: ["Date"] }); clock += 600_000; vi.setSystemTime(clock);
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); });

describe("pasted ads", () => {
  it("saves each ad once, longest running first", async () => {
    expect(await (await paste()).json()).toEqual({ added: 2, already_saved: 0, left_out: 0 });
    expect(await (await paste()).json()).toEqual({ added: 0, already_saved: 2, left_out: 0 });
    state.user = UA_MEMBER;
    const b = await (await list()).json();
    expect(b.ads.map((a: any) => [a.library_id, a.started_on])).toEqual([["1234567", "2026-10-05"], ["7654321", null]]);
    expect(b.ads[0]).not.toHaveProperty("tenant_id");
  });
  it("two people pasting at once is not an error", async () => {
    db.hooks.competitor_ads = () => ({ message: "dup", code: "23505" });
    expect(await (await paste()).json()).toMatchObject({ added: 0, already_saved: 2 });
  });
  it("roles, other agency, bad text", async () => {
    expect((await paste({ text: "short" })).status).toBe(400);
    expect((await paste({ text: "Just some words that are not from there" })).status).toBe(422);
    expect((await paste(undefined, COMP_B)).status).toBe(404);
    expect((await list(COMP_B)).status).toBe(404);
    state.user = UB_OWNER;
    expect((await paste()).status).toBe(404);
    expect((await list(COMP, CB)).status).toBe(404);
    state.user = UA_MEMBER;
    expect((await paste()).status).toBe(403);
    expect(db.rows("competitor_ads")).toHaveLength(0);
  });
  it("before the migration: empty list, clear message", async () => {
    state.missing = true;
    expect(await (await list()).json()).toMatchObject({ set_up: false, ads: [] });
    expect((await paste()).status).toBe(409);
    expect((await ideas()).status).toBe(409);
  });
});

describe("ideas", () => {
  const answer = (o: unknown) => ai.complete.mockResolvedValue({ text: JSON.stringify(o), toolCalls: [], tokensIn: 3, tokensOut: 4 });
  it("keeps cited ideas as an observation next to the landing page ones", async () => {
    await paste();
    answer({ hypotheses: [{ text: "Showing the board lit may speak to evening shops.", fact_ids: ["ad_1"] }], tests: [{ text: "Try a day against night picture of our board.", fact_ids: ["ad_1"] }, { text: "An idea with no source at all here.", fact_ids: ["ad_9"] }] });
    const r = await ideas();
    expect(r.status).toBe(201);
    const { observation: o } = await r.json();
    expect(o.recommended_tests).toHaveLength(1);
    expect(o).toMatchObject({ source: "ad_manual", ai_status: "ok" });
    expect(o.facts[0].value).toBe("Boards that glow all night long");
    expect(usage.record).toHaveBeenCalledWith(expect.objectContaining({ tenantId: TA, tokensIn: 3 }), expect.anything());
  });
  it("needs ads, AI, room in the limit and the right role", async () => {
    expect((await ideas()).status).toBe(409);
    await paste();
    answer("nope");
    expect((await ideas()).status).toBe(502);
    usage.cap.mockRejectedValue(new Error("cap")); expect((await ideas()).status).toBe(429);
    vi.stubEnv("ANTHROPIC_API_KEY", ""); expect((await ideas()).status).toBe(409);
    state.user = UA_MEMBER; expect((await ideas()).status).toBe(403);
    state.user = UB_OWNER; expect((await ideas()).status).toBe(404);
    expect(db.rows("competitor_observations")).toHaveLength(0);
  });
});
