import { createHash } from "node:crypto";
import { z } from "zod";

/**
 * Typed decision object (PRD s.9) and its pure validator (PRD s.11).
 * Not wired to any route yet: this module only validates and hashes.
 * Money values (current_value / proposed_value) are budget amounts in minor currency units.
 */
export const DECISION_ACTIONS = ["SCALE", "HOLD", "REDUCE", "PAUSE", "TEST", "INSUFFICIENT_DATA"] as const;
export type DecisionAction = (typeof DECISION_ACTIONS)[number];

const isoTime = z.string().refine((s) => !Number.isNaN(Date.parse(s)), "must be an ISO-8601 timestamp");
const level = z.enum(["low", "medium", "high"]);

export const DecisionSchema = z.strictObject({
  decision_id: z.string().min(1),
  tenant_id: z.string().min(1),
  account_id: z.string().min(1),
  entity_id: z.string().min(1),
  action: z.enum(DECISION_ACTIONS),
  current_value: z.number().finite().nullable().optional(),
  proposed_value: z.number().finite().nullable().optional(),
  currency: z.string().min(3).max(3),
  metrics_window: z.strictObject({ start: isoTime, end: isoTime }),
  data_timestamp: isoTime,
  evidence_ids: z.array(z.string().min(1)),
  rationale_summary: z.string().min(1).max(2000),
  confidence: level,
  assumptions: z.array(z.string()),
  risk: level,
  expected_impact_range: z.strictObject({ low: z.number().finite(), high: z.number().finite() }),
  expiry: isoTime,
  approval_required: z.boolean(),
  idempotency_key: z.string().min(1),
  policy_version: z.string().min(1),
});

export type Decision = z.infer<typeof DecisionSchema>;

export type ValidationContext = {
  now: Date;
  tenantId: string;
  accountIds: string[];
  /** Daily budget cap in minor units. Undefined fails closed for budget actions. */
  maxDailyBudgetMinor: number | undefined;
  maxStalenessMs: number;
  seenIdempotencyKeys: Set<string>;
  /** When provided, entity_id must be in this set. */
  knownEntityIds?: Set<string>;
};

export type ValidationResult = { ok: true; decision: Decision } | { ok: false; errors: string[] };

const FUTURE_SKEW_MS = 5 * 60 * 1000;
const BUDGET_ACTIONS: DecisionAction[] = ["SCALE", "REDUCE"];

export function validateDecision(input: unknown, ctx: ValidationContext): ValidationResult {
  const parsed = DecisionSchema.safeParse(input);
  if (!parsed.success) {
    return {
      ok: false,
      errors: parsed.error.issues.map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`),
    };
  }
  const d = parsed.data;
  const errors: string[] = [];
  const now = ctx.now.getTime();

  if (d.tenant_id !== ctx.tenantId) errors.push("tenant_id does not match the authenticated tenant");
  if (!ctx.accountIds.includes(d.account_id)) errors.push("account_id is not an account of this tenant");
  if (ctx.knownEntityIds && !ctx.knownEntityIds.has(d.entity_id)) errors.push("entity_id is unknown");

  const dataAt = Date.parse(d.data_timestamp);
  if (now - dataAt > ctx.maxStalenessMs) errors.push("metrics are stale");
  if (dataAt - now > FUTURE_SKEW_MS) errors.push("data_timestamp is in the future");
  if (Date.parse(d.expiry) <= now) errors.push("decision has expired");

  if (ctx.seenIdempotencyKeys.has(d.idempotency_key)) errors.push("duplicate idempotency_key");

  if (BUDGET_ACTIONS.includes(d.action)) {
    const cur = d.current_value;
    const prop = d.proposed_value;
    if (typeof cur !== "number" || typeof prop !== "number") {
      errors.push(`${d.action} requires numeric current_value and proposed_value`);
    } else {
      if (cur < 0 || prop <= 0) errors.push("budget values must be positive");
      if (d.action === "SCALE" && prop <= cur) errors.push("SCALE must increase the value");
      if (d.action === "REDUCE" && prop >= cur) errors.push("REDUCE must decrease the value");
      if (ctx.maxDailyBudgetMinor === undefined || !Number.isFinite(ctx.maxDailyBudgetMinor)) {
        errors.push("daily budget cap is not configured (failing closed)");
      } else if (prop > ctx.maxDailyBudgetMinor) {
        errors.push("proposed value exceeds the daily budget cap");
      }
    }
  }

  return errors.length ? { ok: false, errors } : { ok: true, decision: d };
}

function canonical(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(canonical);
  if (v && typeof v === "object") {
    const o = v as Record<string, unknown>;
    return Object.fromEntries(
      Object.keys(o)
        .sort()
        .filter((k) => o[k] !== undefined)
        .map((k) => [k, canonical(o[k])]),
    );
  }
  return v;
}

/** Stable SHA-256 (hex) over canonical sorted JSON, for binding an approval to an exact payload. */
export function payloadHash(decision: Decision): string {
  return createHash("sha256").update(JSON.stringify(canonical(decision))).digest("hex");
}
