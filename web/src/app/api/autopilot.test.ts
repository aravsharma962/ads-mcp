import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { seedDb, req, TA, TB, CA, CB } from "@/test/harness";
import type { FakeDb } from "@/test/fakeDb";
import type { AdAction } from "@/lib/actions/types";

const state = vi.hoisted(() => ({ db: null as any, actions: {} as Record<string, any[]>, boom: new Set<string>() }));
vi.mock("@/lib/supabase/service", () => ({ createServiceClient: () => state.db }));
const hub = vi.hoisted(() => ({ callTool: vi.fn() }));
vi.mock("@/lib/hub", () => {
  class HubError extends Error {
    status: number;
    constructor(status: number, m: string) { super(m); this.status = status; }
  }
  return { HubError, callTool: hub.callTool };
});
vi.mock("@/lib/actions/data", async (orig) => {
  const real = await orig<typeof import("@/lib/actions/data")>();
  return {
    ...real,
    loadActionsData: async (a: any, client: { id: string }) => {
      if (state.boom.has(client.id)) throw new Error("secret-internal TOKEN123 detail");
      return { actions: state.actions[client.id] ?? [] };
    },
  };
});

import { POST, GET } from "./cron/autopilot/route";
import { runAutopilot, loadSettings, saveSettings, loadRuns } from "@/lib/autopilot/autopilot";

const stats = (spend: number) => ({ spend, impressions: 9000, link_clicks: 90, results: 0, frequency: 4, ctr: 0.4, cost_per_result: null });
const ad = (id: string, o: Partial<AdAction> = {}): AdAction => ({
  ad_id: id, name: `Ad ${id}`, thumbnail_url: null, campaign_id: "c1", adset_id: "s1", verdict: "pause", confidence: "high",
  reasons: ["No results after spending 900."], signals: { frequency: true, ctr_drop: false, cost_rise: false },
  recent: stats(900), previous: stats(500), suggestion: "Pause it.", ...o,
});
const setting = (client_id: string, tenant_id: string, mode: string, o: Record<string, unknown> = {}) =>
  state.db.rows("autopilot_settings").push({ client_id, tenant_id, mode, max_pauses_per_run: 3, max_pauses_per_day: 5, ...o });
const runs = () => state.db.rows("autopilot_runs");
const tools = () => hub.callTool.mock.calls.map((c) => c[1]);

let db: FakeDb;
beforeEach(() => {
  db = seedDb();
  state.db = db;
  db.hooks.action_log = (row) => { row.created_at ??= new Date().toISOString(); return null; };   // DB default now()
  state.actions = {};
  state.boom = new Set();
  process.env.AUTOPILOT_ENABLED = "1";
  process.env.META_WRITES_ENABLED = "1";
  hub.callTool.mockReset().mockResolvedValue({ before: { status: "ACTIVE" }, after: { status: "PAUSED" } });
});
afterEach(() => {
  for (const k of ["AUTOPILOT_ENABLED", "META_WRITES_ENABLED", "CRON_SECRET"]) delete process.env[k];
});

describe("runAutopilot", () => {
  it("kill switch off: nothing is read, written or sent to the hub", async () => {
    delete process.env.AUTOPILOT_ENABLED;
    setting(CA, TA, "live");
    state.actions[CA] = [ad("a1")];
    expect(await runAutopilot(db as any)).toEqual({ enabled: false, clients: 0, paused: 0, would_pause: 0, errors: 0 });
    expect(hub.callTool).not.toHaveBeenCalled();
    expect(runs()).toHaveLength(0);
    process.env.AUTOPILOT_ENABLED = "true";           // only the exact value "1" counts
    expect((await runAutopilot(db as any)).enabled).toBe(false);
  });

  it("live mode leaves cost-target pauses to a person; dry run lists them", async () => {
    setting(CA, TA, "live");
    state.actions[CA] = [ad("a1", { basis: "target" })];
    expect(await runAutopilot(db as any)).toMatchObject({ clients: 1, paused: 0 });
    expect(hub.callTool).not.toHaveBeenCalled();
    db.rows("autopilot_settings")[0].mode = "dry_run";
    expect(await runAutopilot(db as any)).toMatchObject({ would_pause: 1, paused: 0 });
    expect(hub.callTool).not.toHaveBeenCalled();
  });

  it("dry_run logs would_pause and never touches Meta", async () => {
    setting(CA, TA, "dry_run");
    state.actions[CA] = [ad("a1"), ad("a2", { recent: stats(300) })];
    const s = await runAutopilot(db as any);
    expect(s).toMatchObject({ enabled: true, clients: 1, paused: 0, would_pause: 2, errors: 0 });
    expect(hub.callTool).not.toHaveBeenCalled();
    expect(runs().map((r: any) => [r.ad_id, r.decision, r.mode])).toEqual([["a1", "would_pause", "dry_run"], ["a2", "would_pause", "dry_run"]]);
    expect(runs()[0].detail).toContain("No results");
    expect(db.rows("action_log")).toHaveLength(0);
  });

  it("live pauses only high-confidence pause verdicts with spend, biggest spend first, and nothing else", async () => {
    setting(CA, TA, "live", { max_pauses_per_run: 5, max_pauses_per_day: 10 });
    state.actions[CA] = [
      ad("small", { recent: stats(100) }), ad("big", { recent: stats(2000) }),
      ad("lowconf", { confidence: "low" }), ad("medconf", { confidence: "medium" }),
      ad("scale", { verdict: "scale" }), ad("watch", { verdict: "keep_watch" }), ad("early", { verdict: "too_early" }),
      ad("refresh", { verdict: "refresh_creative" }), ad("nospend", { recent: stats(0) }),
    ];
    const s = await runAutopilot(db as any);
    expect(s).toMatchObject({ paused: 2, errors: 0, clients: 1 });
    const sent = hub.callTool.mock.calls.map((c) => c[2]);
    expect(sent.map((x) => x.object_id)).toEqual(["big", "small"]);
    expect(sent.every((x) => x.status === "PAUSED" && x.level === "ad")).toBe(true);
    expect(tools().every((t) => t === "meta_set_status")).toBe(true);
    expect(tools()).not.toContain("meta_raise_budget");
    expect(runs().every((r: any) => r.decision === "paused")).toBe(true);
    const log = db.rows("action_log");
    expect(log).toHaveLength(2);
    expect(log.every((r: any) => r.action === "pause" && r.status === "ok" && r.user_id === null)).toBe(true);
  });

  it("respects the per-run limit", async () => {
    setting(CA, TA, "live", { max_pauses_per_run: 2, max_pauses_per_day: 10 });
    state.actions[CA] = [ad("a1"), ad("a2"), ad("a3"), ad("a4")].map((a, i) => ({ ...a, recent: stats(1000 - i) }));
    const s = await runAutopilot(db as any);
    expect(s.paused).toBe(2);
    expect(hub.callTool).toHaveBeenCalledTimes(2);
  });

  it("respects the per-day limit across runs and logs one cap_reached row", async () => {
    setting(CA, TA, "live", { max_pauses_per_run: 3, max_pauses_per_day: 4 });
    state.actions[CA] = ["a1", "a2", "a3", "a4", "a5", "a6"].map((id, i) => ad(id, { recent: stats(1000 - i) }));
    expect((await runAutopilot(db as any)).paused).toBe(3);
    expect((await runAutopilot(db as any)).paused).toBe(1);          // 4 per day in total
    const third = await runAutopilot(db as any);
    expect(third.paused).toBe(0);
    await runAutopilot(db as any);
    expect(hub.callTool).toHaveBeenCalledTimes(4);
    expect(runs().filter((r: any) => r.decision === "cap_reached")).toHaveLength(1);
    expect(runs().find((r: any) => r.decision === "cap_reached").ad_id).toBe("n/a");
  });

  it("ads already paused or resumed in the last week are left alone, silently, and do not use up the limit", async () => {
    setting(CA, TA, "live", { max_pauses_per_run: 1, max_pauses_per_day: 10 });
    state.actions[CA] = [ad("a1", { recent: stats(900) }), ad("a2", { recent: stats(800) }), ad("a3", { recent: stats(700) })];
    await runAutopilot(db as any);                                    // pauses a1
    db.rows("action_log").push({ id: "r", client_id: CA, ad_id: "a2", action: "resume", status: "ok", created_at: new Date().toISOString() });   // a person resumed a2
    hub.callTool.mockClear();
    const s = await runAutopilot(db as any);                          // a1 and a2 skipped silently, a3 paused
    expect(s.paused).toBe(1);
    expect(hub.callTool).toHaveBeenCalledTimes(1);
    expect(hub.callTool.mock.calls[0][2].object_id).toBe("a3");
    expect(runs().some((r: any) => r.decision === "skipped" || r.decision === "error")).toBe(false);
  });

  it("an old pause (over a week ago) does not block a new one", async () => {
    setting(CA, TA, "live");
    state.actions[CA] = [ad("a1")];
    db.rows("action_log").push({ id: "old", client_id: CA, ad_id: "a1", action: "resume", status: "ok", created_at: "2026-01-01T00:00:00.000Z" });
    expect((await runAutopilot(db as any)).paused).toBe(1);
  });

  it("mode 'off' and clients without settings are ignored", async () => {
    setting(CA, TA, "off");
    state.actions[CA] = [ad("a1")];
    state.actions[CB] = [ad("b1")];
    const s = await runAutopilot(db as any);
    expect(s).toMatchObject({ clients: 0, paused: 0, would_pause: 0 });
    expect(hub.callTool).not.toHaveBeenCalled();
    expect(runs()).toHaveLength(0);
  });

  it("one client failing does not stop the next, and the failure is logged without internals", async () => {
    setting(CA, TA, "live");
    setting(CB, TB, "live");
    state.boom.add(CA);
    state.actions[CB] = [ad("b1")];
    const s = await runAutopilot(db as any);
    expect(s).toMatchObject({ paused: 1, errors: 1, clients: 2 });
    const err = runs().find((r: any) => r.decision === "error");
    expect(err.client_id).toBe(CA);
    expect(err.ad_id).toBe("n/a");
    expect(JSON.stringify(runs())).not.toContain("TOKEN123");
    expect(JSON.stringify(runs())).not.toContain("secret-internal");
    expect(runs().some((r: any) => r.decision === "paused" && r.client_id === CB)).toBe(true);
  });

  it("writes switched off in the web app: logged as error, hub untouched", async () => {
    delete process.env.META_WRITES_ENABLED;
    setting(CA, TA, "live");
    state.actions[CA] = [ad("a1")];
    const s = await runAutopilot(db as any);
    expect(s.errors).toBe(1);
    expect(s.paused).toBe(0);
    expect(hub.callTool).not.toHaveBeenCalled();
    expect(runs()[0].decision).toBe("error");
  });

  it("a Meta failure is an error row, not a pause", async () => {
    setting(CA, TA, "live");
    state.actions[CA] = [ad("a1")];
    hub.callTool.mockRejectedValue(new Error("boom"));
    const s = await runAutopilot(db as any);
    expect(s).toMatchObject({ paused: 0, errors: 1 });
    expect(runs()[0].decision).toBe("error");
  });
});

describe("settings and runs helpers", () => {
  it("loadSettings returns defaults without a row, saveSettings upserts, loadRuns is newest first", async () => {
    expect(await loadSettings(db as any, CA)).toEqual({ mode: "off", max_pauses_per_run: 3, max_pauses_per_day: 5 });
    await saveSettings(db as any, TA, CA, { mode: "dry_run", max_pauses_per_run: 2, max_pauses_per_day: 4 });
    await saveSettings(db as any, TA, CA, { mode: "live", max_pauses_per_run: 1, max_pauses_per_day: 2 });
    expect(db.rows("autopilot_settings")).toHaveLength(1);
    expect(await loadSettings(db as any, CA)).toEqual({ mode: "live", max_pauses_per_run: 1, max_pauses_per_day: 2 });
    expect(await loadSettings(db as any, CB)).toMatchObject({ mode: "off" });
    db.rows("autopilot_runs").push(
      { id: "1", client_id: CA, created_at: "2026-12-01T00:00:00Z", decision: "paused" },
      { id: "2", client_id: CA, created_at: "2026-12-02T00:00:00Z", decision: "error" },
      { id: "3", client_id: CB, created_at: "2026-12-03T00:00:00Z", decision: "paused" },
    );
    expect((await loadRuns(db as any, CA)).map((r) => r.id)).toEqual(["2", "1"]);
    expect(await loadRuns(db as any, CA, 1)).toHaveLength(1);
  });
});

describe("cron route", () => {
  const post = (headers: Record<string, string> = {}) => POST(new Request("http://localhost/api/cron/autopilot", { method: "POST", headers }));

  it("404 when CRON_SECRET is not configured, nothing runs", async () => {
    setting(CA, TA, "live");
    state.actions[CA] = [ad("a1")];
    const r = await post({ "x-cron-secret": "anything" });
    expect(r.status).toBe(404);
    expect(hub.callTool).not.toHaveBeenCalled();
  });

  it("401 for a missing, wrong or different-length secret, with no detail", async () => {
    process.env.CRON_SECRET = "cron-secret-0123456789abcdef";
    setting(CA, TA, "live");
    state.actions[CA] = [ad("a1")];
    for (const h of [{}, { "x-cron-secret": "" }, { "x-cron-secret": "wrong" }, { "x-cron-secret": "cron-secret-0123456789abcdeX" }, { "x-cron-secret": "cron-secret-0123456789abcdef-extra" }] as Record<string, string>[]) {
      const r = await post(h);
      expect(r.status).toBe(401);
      expect(await r.json()).toEqual({ error: "Unauthorized." });
    }
    expect(hub.callTool).not.toHaveBeenCalled();
  });

  it("200 with the right secret returns the summary and never echoes the secret", async () => {
    process.env.CRON_SECRET = "cron-secret-0123456789abcdef";
    setting(CA, TA, "live");
    state.actions[CA] = [ad("a1")];
    const r = await post({ "x-cron-secret": "cron-secret-0123456789abcdef" });
    expect(r.status).toBe(200);
    const text = await r.text();
    expect(JSON.parse(text)).toEqual({ enabled: true, clients: 1, paused: 1, would_pause: 0, errors: 0 });
    expect(text).not.toContain("cron-secret");
    expect(hub.callTool).toHaveBeenCalledTimes(1);
  });

  it("with the kill switch off the route answers 200 but does nothing", async () => {
    process.env.CRON_SECRET = "cron-secret-0123456789abcdef";
    delete process.env.AUTOPILOT_ENABLED;
    setting(CA, TA, "live");
    state.actions[CA] = [ad("a1")];
    const r = await post({ "x-cron-secret": "cron-secret-0123456789abcdef" });
    expect(await r.json()).toMatchObject({ enabled: false, paused: 0 });
    expect(hub.callTool).not.toHaveBeenCalled();
  });

  it("GET is 405", async () => {
    expect((await GET()).status).toBe(405);
  });
});

void req;
