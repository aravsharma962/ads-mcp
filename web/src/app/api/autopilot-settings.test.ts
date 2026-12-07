import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { seedDb, req, params, UA_OWNER, UA_MEMBER, UB_OWNER, CA, CB } from "@/test/harness";
import type { FakeDb } from "@/test/fakeDb";

const state = vi.hoisted(() => ({ db: null as any, user: null as string | null }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => state.db.session(state.user) }));
vi.mock("@/lib/supabase/service", () => ({ createServiceClient: () => ({ svc: true }) }));
const ap = vi.hoisted(() => ({
  autopilotEnabled: vi.fn(), loadSettings: vi.fn(), loadRuns: vi.fn(), saveSettings: vi.fn(),
}));
vi.mock("@/lib/autopilot/autopilot", () => ap);

import { GET, PUT } from "./clients/[clientId]/autopilot/route";

let db: FakeDb;
const SETTINGS = { mode: "dry_run", max_pauses_per_run: 3, max_pauses_per_day: 5 };
const RUN = { id: "r1", created_at: "2026-12-07T06:00:00Z", mode: "dry_run", ad_id: "a1", ad_name: "Ad 1", decision: "would_pause", detail: "x" };
const get = (id = CA) => GET(req(`/api/clients/${id}/autopilot`), params({ clientId: id }));
const put = (body: unknown, id = CA) => PUT(req(`/api/clients/${id}/autopilot`, { method: "PUT", body }), params({ clientId: id }));
const BODY = { mode: "dry_run", max_pauses_per_run: 3, max_pauses_per_day: 5 };

beforeEach(() => {
  db = seedDb();
  state.db = db;
  state.user = UA_OWNER;
  process.env.META_WRITES_ENABLED = "1";
  ap.autopilotEnabled.mockReset().mockReturnValue(true);
  ap.loadSettings.mockReset().mockResolvedValue(SETTINGS);
  ap.loadRuns.mockReset().mockResolvedValue([RUN]);
  ap.saveSettings.mockReset().mockResolvedValue(undefined);
});
afterEach(() => { delete process.env.META_WRITES_ENABLED; });

describe("GET autopilot", () => {
  it("returns settings, runs and the two platform switches (members may read)", async () => {
    state.user = UA_MEMBER;
    const r = await get();
    expect(r.status).toBe(200);
    expect(await r.json()).toEqual({ settings: SETTINGS, runs: [RUN], platform_enabled: true, writes_enabled: true });
    expect(ap.loadRuns).toHaveBeenCalledWith(expect.anything(), CA, 30);
  });
  it("reports switches off", async () => {
    delete process.env.META_WRITES_ENABLED;
    ap.autopilotEnabled.mockReturnValue(false);
    const b = await (await get()).json();
    expect(b.platform_enabled).toBe(false);
    expect(b.writes_enabled).toBe(false);
  });
  it("404 for another agency's client, 401 signed out", async () => {
    expect((await get(CB)).status).toBe(404);
    state.user = null;
    expect((await get()).status).toBe(401);
    expect(ap.loadSettings).not.toHaveBeenCalled();
  });
});

describe("PUT autopilot", () => {
  it("owner saves dry run with the service client and gets the settings back", async () => {
    const r = await put(BODY);
    expect(r.status).toBe(200);
    expect(await r.json()).toEqual(BODY);
    expect(ap.saveSettings).toHaveBeenCalledWith({ svc: true }, expect.any(String), CA, BODY);
  });
  it("member 403, other agency 404, signed out 401; nothing saved", async () => {
    state.user = UA_MEMBER;
    expect((await put(BODY)).status).toBe(403);
    state.user = UB_OWNER;
    expect((await put(BODY)).status).toBe(404);
    state.user = null;
    expect((await put(BODY)).status).toBe(401);
    expect(ap.saveSettings).not.toHaveBeenCalled();
  });
  it("bad body is 400 with a message", async () => {
    for (const bad of [{}, { ...BODY, mode: "auto" }, { ...BODY, max_pauses_per_run: 0 }, { ...BODY, max_pauses_per_run: 11 },
      { ...BODY, max_pauses_per_day: 21 }, { ...BODY, max_pauses_per_run: 5, max_pauses_per_day: 2 }]) {
      const r = await put(bad);
      expect(r.status, JSON.stringify(bad)).toBe(400);
      expect(typeof (await r.json()).error).toBe("string");
    }
    expect(ap.saveSettings).not.toHaveBeenCalled();
  });
  it("live needs confirm_live", async () => {
    const r = await put({ ...BODY, mode: "live" });
    expect(r.status).toBe(400);
    expect((await r.json()).error).toMatch(/confirm/i);
    expect(ap.saveSettings).not.toHaveBeenCalled();
  });
  it("confirmed live is saved without confirm_live in the stored value", async () => {
    const r = await put({ ...BODY, mode: "live", confirm_live: true });
    expect(r.status).toBe(200);
    expect(ap.saveSettings.mock.calls[0][3]).toEqual({ ...BODY, mode: "live" });
  });
  it("live while Meta writes are off, or autopilot is off, is 409", async () => {
    delete process.env.META_WRITES_ENABLED;
    expect((await put({ ...BODY, mode: "live", confirm_live: true })).status).toBe(409);
    process.env.META_WRITES_ENABLED = "1";
    ap.autopilotEnabled.mockReturnValue(false);
    expect((await put({ ...BODY, mode: "live", confirm_live: true })).status).toBe(409);
    expect(ap.saveSettings).not.toHaveBeenCalled();
  });
  it("off and dry run are allowed even when switches are off", async () => {
    delete process.env.META_WRITES_ENABLED;
    ap.autopilotEnabled.mockReturnValue(false);
    expect((await put({ ...BODY, mode: "off" })).status).toBe(200);
    expect((await put(BODY)).status).toBe(200);
  });
});
