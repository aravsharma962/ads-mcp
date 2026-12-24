import { readdirSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FakeDb } from "@/test/fakeDb";

const hub = vi.hoisted(() => ({ listTools: vi.fn(), callTool: vi.fn() }));
vi.mock("@/lib/hub", () => ({ HubError: class extends Error {}, ...hub }));

import { MIGRATION_PROBES, collectHealth } from "./checks";
import { recordCronRun } from "./heartbeat";

const NOW = new Date("2026-12-24T09:00:00Z");
const KEYS = ["HUB_URL", "HUB_SERVICE_SECRET", "META_WRITES_ENABLED", "AUTOPILOT_ENABLED", "AI_PROVIDER", "ANTHROPIC_API_KEY", "AI_MODEL_CLAUDE", "OPENAI_API_KEY", "AI_MODEL_OPENAI"];
let saved: Record<string, string | undefined>;
let db: FakeDb;
const run = async () => {
  const groups = await collectHealth(db as any, "t1", NOW);
  return { groups, by: Object.fromEntries(groups.flatMap((g) => g.items).map((i) => [i.id, i])) };
};
/** Tables in `missing` answer as Postgres does when the migration was not run. */
const without = (missing: string[], code = "42P01") => {
  const real = db.from.bind(db);
  (db as any).from = (t: string) => (missing.includes(t)
    ? new Proxy({}, { get: (_x, k) => (k === "then" ? (r: any) => Promise.resolve({ data: null, error: { code, message: "secret detail" } }).then(r) : () => (db as any).from(t)) })
    : real(t));
};
beforeEach(() => {
  saved = Object.fromEntries(KEYS.map((k) => [k, process.env[k]]));
  for (const k of KEYS) delete process.env[k];
  db = new FakeDb();
  hub.listTools.mockReset().mockResolvedValue([{ name: "platform_status" }]);
  hub.callTool.mockReset().mockResolvedValue({ writes_enabled: false, builder_configured: true, builder_reachable: true, budget_cap_set: true });
});
afterEach(() => { for (const k of KEYS) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; } });

describe("setup check", () => {
  it("nothing configured: says no or off, each with one thing to do, and does not call the hub", async () => {
    const { by, groups } = await run();
    expect(by.hub.state).toBe("no");
    expect(by.builder.state).toBe("unknown");
    expect([by.web_writes.state, by.autopilot.state, by.ai.state, by.cron.state]).toEqual(["off", "off", "no", "no"]);
    for (const i of groups.flatMap((g) => g.items)) expect(!!i.next, i.id).toBe(i.state !== "yes");
    expect(hub.listTools).not.toHaveBeenCalled();
  });
  it("everything configured: all yes, and no value is ever shown", async () => {
    Object.assign(process.env, { HUB_URL: "https://hub.secret.example", HUB_SERVICE_SECRET: "SECRETVALUE", META_WRITES_ENABLED: "1", AUTOPILOT_ENABLED: "1", ANTHROPIC_API_KEY: "sk-ant-SECRETVALUE", AI_MODEL_CLAUDE: "model-x" });
    hub.callTool.mockResolvedValue({ writes_enabled: true, builder_configured: true, builder_reachable: true, budget_cap_set: true });
    await recordCronRun(db as any, "autopilot", new Date(NOW.getTime() - 3 * 3_600_000));
    await recordCronRun(db as any, "checks", new Date(NOW.getTime() - 3_600_000));
    const { groups } = await run();
    expect(groups.flatMap((g) => g.items).filter((i) => i.state !== "yes")).toEqual([]);
    expect(JSON.stringify(groups)).not.toMatch(/SECRETVALUE|secret\.example|model-x/);
  });
  it("names the missing migration, and tells a missing table from a database that does not answer", async () => {
    without(["experiments"]);
    let { by } = await run();
    expect(by["012_growth_experiments.sql"]).toMatchObject({ state: "no", next: expect.stringContaining("012_growth_experiments.sql") });
    expect(by["011_competitors_creative.sql"].state).toBe("yes");
    without(["decisions"], "57014");
    ({ by } = await run());
    expect(by["008_decisions.sql"].state).toBe("unknown");
    expect(JSON.stringify(by)).not.toContain("secret detail");
  });
  it("a hub that fails, or is old, is said plainly", async () => {
    Object.assign(process.env, { HUB_URL: "https://h.example", HUB_SERVICE_SECRET: "x" });
    hub.listTools.mockRejectedValueOnce(new Error("secret detail"));
    let { by, groups } = await run();
    expect(by.hub.state).toBe("no");
    expect(JSON.stringify(groups)).not.toContain("secret detail");
    hub.listTools.mockResolvedValueOnce([{ name: "meta_set_status" }]);
    ({ by, groups } = await run());
    expect(by.hub.state).toBe("yes");
    expect(by.builder.next).toMatch(/older version/);
    hub.callTool.mockResolvedValueOnce({ writes_enabled: false, builder_configured: false, builder_reachable: false, budget_cap_set: false });
    ({ by } = await run());
    expect(by.builder).toMatchObject({ state: "no", next: expect.stringContaining("BYADS_URL") });
    expect(by.hub_writes.state).toBe("off");
  });
  it("a schedule that stopped is a no with its age; one row per job; a failed heartbeat never throws", async () => {
    await recordCronRun(db as any, "autopilot", new Date(NOW.getTime() - 9 * 86_400_000));
    await recordCronRun(db as any, "autopilot", new Date(NOW.getTime() - 3 * 86_400_000));
    expect(db.rows("cron_heartbeats")).toHaveLength(1);
    expect((await run()).by.cron).toMatchObject({ state: "no", next: expect.stringContaining("3 days ago") });
    without(["cron_heartbeats"]);
    await expect(recordCronRun(db as any, "autopilot")).resolves.toBeUndefined();
    expect((await run()).by.cron.state).toBe("unknown");
  });
  it("every migration from 008 on has a probe (add a line to MIGRATION_PROBES for a new one)", () => {
    const files = readdirSync(path.resolve(import.meta.dirname, "../../../../supabase/migrations")).filter((f) => /^\d{3}_.*\.sql$/.test(f) && f >= "008");
    expect(MIGRATION_PROBES.map((p) => p.file).sort()).toEqual(files.sort());
  });
});
