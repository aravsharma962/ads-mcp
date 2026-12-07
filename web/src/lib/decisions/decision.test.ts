import { describe, it, expect } from "vitest";
import { validateDecision, payloadHash, type ValidationContext } from "./decision";

const NOW = new Date("2026-12-07T12:00:00Z");

const base = () => ({
  decision_id: "d1",
  tenant_id: "t1",
  account_id: "act_1",
  entity_id: "ad_1",
  action: "SCALE",
  current_value: 100000,
  proposed_value: 115000,
  currency: "INR",
  metrics_window: { start: "2026-12-01T00:00:00Z", end: "2026-12-07T00:00:00Z" },
  data_timestamp: "2026-12-07T11:30:00Z",
  evidence_ids: ["ev1"],
  rationale_summary: "CPL stable below target for 7 days",
  confidence: "high",
  assumptions: ["attribution window 7d"],
  risk: "low",
  expected_impact_range: { low: 5, high: 12 },
  expiry: "2026-12-08T12:00:00Z",
  approval_required: true,
  idempotency_key: "k1",
  policy_version: "p1",
});

const ctx = (over: Partial<ValidationContext> = {}): ValidationContext => ({
  now: NOW,
  tenantId: "t1",
  accountIds: ["act_1"],
  maxDailyBudgetMinor: 200000,
  maxStalenessMs: 3 * 3600 * 1000,
  seenIdempotencyKeys: new Set(),
  ...over,
});

const errs = (input: unknown, c = ctx()) => {
  const r = validateDecision(input, c);
  return r.ok ? [] : r.errors;
};

describe("validateDecision", () => {
  it("accepts a valid SCALE decision", () => {
    const r = validateDecision(base(), ctx());
    expect(r.ok).toBe(true);
  });
  it("rejects non-objects and malformed shapes", () => {
    expect(errs(null).length).toBeGreaterThan(0);
    expect(errs("x").length).toBeGreaterThan(0);
    expect(errs({}).length).toBeGreaterThan(0);
    expect(errs({ ...base(), extra: 1 }).length).toBeGreaterThan(0);
  });
  it("rejects unknown action", () => {
    expect(errs({ ...base(), action: "DELETE_EVERYTHING" }).join()).toMatch(/action/);
  });
  it("rejects wrong tenant and foreign account", () => {
    expect(errs({ ...base(), tenant_id: "t2" }).join()).toMatch(/tenant/);
    expect(errs({ ...base(), account_id: "act_9" }).join()).toMatch(/account/);
  });
  it("rejects stale data and future-dated data", () => {
    expect(errs({ ...base(), data_timestamp: "2026-12-07T05:00:00Z" }).join()).toMatch(/stale/);
    expect(errs({ ...base(), data_timestamp: "2026-12-07T13:00:00Z" }).join()).toMatch(/future/);
  });
  it("rejects expired decision", () => {
    expect(errs({ ...base(), expiry: "2026-12-07T11:59:59Z" }).join()).toMatch(/expired/);
    expect(errs({ ...base(), expiry: "2026-12-07T12:00:00Z" }).join()).toMatch(/expired/);
  });
  it("rejects over-cap budget and fails closed when cap is undefined", () => {
    expect(errs({ ...base(), proposed_value: 250000 }).join()).toMatch(/cap/);
    expect(errs(base(), ctx({ maxDailyBudgetMinor: undefined })).join()).toMatch(/failing closed/);
    expect(errs(base(), ctx({ maxDailyBudgetMinor: NaN })).join()).toMatch(/failing closed/);
  });
  it("accepts exactly the cap", () => {
    expect(errs({ ...base(), proposed_value: 200000 })).toEqual([]);
  });
  it("rejects missing or duplicate idempotency key", () => {
    const { idempotency_key, ...rest } = base();
    void idempotency_key;
    expect(errs(rest).join()).toMatch(/idempotency_key/);
    expect(errs({ ...base(), idempotency_key: "" }).join()).toMatch(/idempotency_key/);
    expect(errs(base(), ctx({ seenIdempotencyKeys: new Set(["k1"]) })).join()).toMatch(/duplicate/);
  });
  it("rejects unknown entity only when a set is provided", () => {
    expect(errs(base())).toEqual([]);
    expect(errs(base(), ctx({ knownEntityIds: new Set(["ad_2"]) })).join()).toMatch(/entity/);
    expect(errs(base(), ctx({ knownEntityIds: new Set(["ad_1"]) }))).toEqual([]);
  });
  it("SCALE and REDUCE need numeric values with the right direction", () => {
    expect(errs({ ...base(), proposed_value: null }).join()).toMatch(/numeric/);
    expect(errs({ ...base(), action: "REDUCE", current_value: undefined }).join()).toMatch(/numeric/);
    expect(errs({ ...base(), proposed_value: 90000 }).join()).toMatch(/increase/);
    expect(errs({ ...base(), action: "REDUCE", proposed_value: 120000 }).join()).toMatch(/decrease/);
    expect(errs({ ...base(), action: "REDUCE", proposed_value: 80000 })).toEqual([]);
  });
  it("non-budget actions need no values and ignore the cap", () => {
    const d = { ...base(), action: "PAUSE", current_value: null, proposed_value: null };
    expect(errs(d, ctx({ maxDailyBudgetMinor: undefined }))).toEqual([]);
    expect(errs({ ...d, action: "INSUFFICIENT_DATA" })).toEqual([]);
  });
  it("collects several errors at once", () => {
    expect(errs({ ...base(), tenant_id: "t2", expiry: "2020-01-01T00:00:00Z" }).length).toBeGreaterThanOrEqual(2);
  });
});

describe("payloadHash", () => {
  const dec = () => {
    const r = validateDecision(base(), ctx());
    if (!r.ok) throw new Error("fixture invalid");
    return r.decision;
  };
  it("is a stable sha-256 hex and independent of key order", () => {
    const a = dec();
    const reordered = JSON.parse(JSON.stringify(Object.fromEntries(Object.entries(a).reverse())));
    expect(payloadHash(a)).toMatch(/^[0-9a-f]{64}$/);
    expect(payloadHash(reordered)).toBe(payloadHash(a));
  });
  it("changes when any approved value changes", () => {
    const a = dec();
    expect(payloadHash({ ...a, proposed_value: 116000 })).not.toBe(payloadHash(a));
    expect(payloadHash({ ...a, evidence_ids: ["ev1", "ev2"] })).not.toBe(payloadHash(a));
  });
});
