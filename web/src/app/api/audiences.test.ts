import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { seedDb, req, params, UA_OWNER, UA_MEMBER, UB_OWNER, CA } from "@/test/harness";
import type { FakeDb } from "@/test/fakeDb";

const state = vi.hoisted(() => ({ db: null as any, user: null as string | null }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => state.db.session(state.user) }));
const hub = vi.hoisted(() => ({ callTool: vi.fn() }));
vi.mock("@/lib/hub", () => {
  class HubError extends Error {
    status: number;
    constructor(status: number, m: string) { super(m); this.status = status; }
  }
  return { HubError, callTool: hub.callTool };
});

import { POST } from "./clients/[clientId]/audiences/route";
import { audienceId, pixelRule } from "@/lib/launch/audiences";

let db: FakeDb;
const post = (body: unknown, id = CA) => POST(req(`/api/clients/${id}/audiences`, { method: "POST", body }), params({ clientId: id }));
const PIXEL = { kind: "pixel", account: "act_111", name: "Purchasers 30d", pixel_id: "1234567890", event: "Purchase", retention_days: 30 };
const LOOK = { kind: "lookalike", account: "act_111", name: "LAL 1% IN", source_audience_id: "6000000001", country: "in", ratio_percent: 1 };

beforeEach(() => {
  db = seedDb();
  state.db = db;
  state.user = UA_OWNER;
  process.env.META_WRITES_ENABLED = "1";
  hub.callTool.mockReset().mockResolvedValue({ ok: true, data: { id: "6000000009" } });
});
afterEach(() => { delete process.env.META_WRITES_ENABLED; });

describe("POST audiences", () => {
  it("creates a pixel audience with the exact rule and no subtype", async () => {
    const r = await post(PIXEL);
    expect(r.status).toBe(201);
    expect(await r.json()).toEqual({ ok: true, id: "6000000009", kind: "pixel" });
    const [, tool, args] = hub.callTool.mock.calls[0];
    expect(tool).toBe("meta_build");
    expect(args.external_id).toBe("act_111");
    expect(args.tool).toBe("ads_create_custom_audience");
    expect(args.arguments.subtype).toBeUndefined();
    expect(args.arguments).toMatchObject({ name: "Purchasers 30d", prefill: true });
    expect(JSON.parse(args.arguments.rule)).toEqual({
      inclusions: { operator: "or", rules: [{
        event_sources: [{ id: "1234567890", type: "pixel" }],
        retention_seconds: 30 * 86400,
        filter: { operator: "and", filters: [{ field: "event", operator: "=", value: "Purchase" }] },
      }] },
    });
  });

  it("retention_seconds is days * 86400 for any allowed number of days", async () => {
    for (const days of [1, 7, 180]) {
      expect(JSON.parse(pixelRule("12345", "Lead", days)).inclusions.rules[0].retention_seconds).toBe(days * 86400);
    }
  });

  it("creates a lookalike with ratio as a fraction and an upper-case country", async () => {
    const r = await post({ ...LOOK, ratio_percent: 5 });
    expect(r.status).toBe(201);
    const a = hub.callTool.mock.calls[0][2];
    expect(a.tool).toBe("ads_create_lookalike_audience");
    expect(a.arguments).toEqual({ name: "LAL 1% IN", origin_audience_id: "6000000001", country: "IN", ratio: 0.05 });
  });

  it("members 403, signed out 401, other agency 404, foreign ad account 404; hub untouched", async () => {
    state.user = UA_MEMBER;
    expect((await post(PIXEL)).status).toBe(403);
    state.user = null;
    expect((await post(PIXEL)).status).toBe(401);
    state.user = UB_OWNER;
    expect((await post(PIXEL)).status).toBe(404);
    state.user = UA_OWNER;
    expect((await post({ ...PIXEL, account: "act_999777" })).status).toBe(404);
    expect(hub.callTool).not.toHaveBeenCalled();
  });

  it("writes off means 409 and no hub call", async () => {
    delete process.env.META_WRITES_ENABLED;
    expect((await post(PIXEL)).status).toBe(409);
    expect(hub.callTool).not.toHaveBeenCalled();
  });

  it("bad input is 400 before the hub", async () => {
    for (const bad of [
      { ...PIXEL, pixel_id: "abc" }, { ...PIXEL, event: "Refund" }, { ...PIXEL, retention_days: 0 }, { ...PIXEL, retention_days: 181 },
      { ...PIXEL, retention_days: 1.5 }, { ...PIXEL, name: " " }, { ...PIXEL, account: "nope" },
      { ...LOOK, ratio_percent: 0 }, { ...LOOK, ratio_percent: 11 }, { ...LOOK, country: "India" }, { ...LOOK, source_audience_id: "x1" },
      { kind: "customer_list", account: "act_111" }, {},
    ]) {
      expect((await post(bad)).status, JSON.stringify(bad)).toBe(400);
    }
    expect(hub.callTool).not.toHaveBeenCalled();
  });

  it("maps hub errors to plain messages without internals", async () => {
    hub.callTool.mockRejectedValueOnce(new Error("Builder is unreachable. It may be waking up; try again in a minute."));
    expect((await post(PIXEL)).status).toBe(503);
    hub.callTool.mockRejectedValueOnce(new Error("Changes in Meta are not enabled on this platform."));
    expect((await post(PIXEL)).status).toBe(409);
    hub.callTool.mockRejectedValueOnce(new Error("MCP error -32600 secret-internal-detail EAAabcdefghijklmnop"));
    const r = await post(LOOK);
    expect(r.status).toBe(502);
    const text = JSON.stringify(await r.json());
    expect(text).not.toContain("secret-internal-detail");
    expect(text).not.toContain("EAA");
  });

  it("no id back means 'check Ads Manager', not success", async () => {
    hub.callTool.mockResolvedValueOnce({ ok: true, data: { other: 1 } });
    const r = await post(PIXEL);
    expect(r.status).toBe(502);
    expect((await r.json()).error).toMatch(/Ads Manager/);
  });
});

describe("audienceId", () => {
  it("reads common shapes", () => {
    expect(audienceId({ id: "6000000009" })).toBe("6000000009");
    expect(audienceId('{"id":"6000000009"}')).toBe("6000000009");
    expect(audienceId({ result: { id: 6000000009 } })).toBe("6000000009");
    expect(audienceId({ id: "x" })).toBeNull();
    expect(audienceId(null)).toBeNull();
  });
});
