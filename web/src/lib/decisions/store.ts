import { createHash } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { ClientRow } from "@/lib/api";
import type { AdAction } from "@/lib/actions/types";
import { MAX_SCALE_PERCENT, REDUCE_PERCENT, applyAction } from "@/lib/actions/apply";
import { isNotMigrated } from "@/lib/demo/client";
import { isReduceCandidate } from "@/lib/recommendations/recommend";
import { createServiceClient } from "@/lib/supabase/service";
import {
  DECISION_TTL_MS, MAX_PROPOSAL_AGE_MS, POLICY_VERSION, needsMetaCheck,
  type DecisionRow, type DecisionStatus, type ProposalKind, type ProposalPayload,
} from "./types";

/**
 * Approvals store. Every function returns { ok:true, ... } or { ok:false, status, error } (status is an HTTP status for the routes).
 * All writes use the service role passed in by the route after its own owner check; every query filters by client_id.
 */
export type Fail = { ok: false; status: number; error: string };
export type Db = SupabaseClient;
type A = { ctx: { tenantId: string; userId: string | null }; db: SupabaseClient };

const fail = (status: number, error: string): Fail => ({ ok: false, status, error });
const OPEN: DecisionStatus[] = ["pending", "approved", "executing"];
/** All columns, so a list still loads before migration 017 adds executing_at. toRow picks the fields that may leave the server. */
const COLS = "*";
const MAX_LIST = 100;
const isUniqueViolation = (e: { code?: string; message?: string } | null) => !!e && (e.code === "23505" || /duplicate key|unique/i.test(e.message ?? ""));
const NEEDS_UPDATE = "This needs a database update first. Run supabase/migrations/017_demo_reduce.sql in the Supabase SQL Editor, then try again.";
const NEEDS_TABLE = "Approvals need a database update first. Run supabase/migrations/008_decisions.sql in the Supabase SQL Editor, then try again.";
const MSG_FAILED = "Could not complete the change. Check Ads Manager before trying again.";
const MSG_NOT_RECORDED = "The change was attempted but the result could not be recorded. Check Ads Manager before trying again.";

/** Key-sorted copy so the same data always serialises the same way. Drops undefined like JSON does. */
function canonical(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(canonical);
  if (v && typeof v === "object") {
    const o = v as Record<string, unknown>;
    return Object.fromEntries(Object.keys(o).filter((k) => o[k] !== undefined).sort().map((k) => [k, canonical(o[k])]));
  }
  return v;
}

/** Canonical (key-sorted) JSON, then SHA-256 hex. Same payload always gives the same hash. */
export function hashPayload(payload: ProposalPayload): string {
  return createHash("sha256").update(JSON.stringify(canonical(payload))).digest("hex");
}

/**
 * Builds the payload from a freshly computed verdict. Refuses (fail) if the ad does not qualify for that kind of change
 * or the data is older than MAX_PROPOSAL_AGE_MS. `dataAt` is when the metrics were computed (defaults to now).
 */
export function buildPayload(
  ad: AdAction, kind: ProposalKind, ctx: { currency: string; windowDays: number; now: Date; dataAt?: Date },
): { ok: true; payload: ProposalPayload; hash: string } | Fail {
  if (kind === "reduce" ? !isReduceCandidate(ad) : ad.verdict !== kind) {
    return fail(409, `This ad is no longer recommended for ${{ pause: "pausing", scale: "scaling", reduce: "a budget cut" }[kind]}. Refresh the list.`);
  }
  const dataAt = ctx.dataAt ?? ctx.now;
  if (Number.isNaN(dataAt.getTime()) || ctx.now.getTime() - dataAt.getTime() > MAX_PROPOSAL_AGE_MS) {
    return fail(409, "The numbers for this ad are too old to propose a change. Refresh the data and try again.");
  }
  const payload: ProposalPayload = {
    kind,
    ad_id: ad.ad_id,
    ad_name: ad.name,
    verdict: ad.verdict as ProposalPayload["verdict"],
    confidence: ad.confidence,
    reasons: [...ad.reasons],
    ...(kind === "scale" ? { percent: MAX_SCALE_PERCENT } : kind === "reduce" ? { percent: REDUCE_PERCENT } : {}),
    window_days: ctx.windowDays,
    data_timestamp: dataAt.toISOString(),
    currency: ctx.currency,
    recent: {
      spend: ad.recent.spend, impressions: ad.recent.impressions,
      results: ad.recent.results, cost_per_result: ad.recent.cost_per_result,
    },
  };
  return { ok: true, payload, hash: hashPayload(payload) };
}

type Raw = Record<string, any>;
/** Only the fields the contract exposes (never tenant_id, user ids or idempotency keys). */
function toRow(r: Raw): DecisionRow {
  return {
    id: r.id, client_id: r.client_id, kind: r.kind, ad_id: r.ad_id, ad_name: r.ad_name ?? null,
    payload: r.payload, payload_hash: r.payload_hash, status: r.status, expires_at: r.expires_at, created_at: r.created_at,
    approved_at: r.approved_at ?? null, rejected_at: r.rejected_at ?? null, reject_reason: r.reject_reason ?? null,
    executed_at: r.executed_at ?? null, executing_at: r.executing_at ?? null, result: r.result ?? null, error: r.error ?? null, policy_version: r.policy_version,
  };
}

async function loadOne(svc: Db, clientId: string, id: string): Promise<Raw | null> {
  const { data } = await svc.from("decisions").select(COLS).eq("id", id).eq("client_id", clientId).maybeSingle();
  return (data as Raw | null) ?? null;
}

/** Creates a pending decision (expires_at = now + DECISION_TTL_MS). If a pending/approved one already exists for the same ad+kind, returns it with created:false. */
export async function createDecision(
  svc: Db,
  input: { tenantId: string; clientId: string; userId: string | null; payload: ProposalPayload; hash: string; now: Date },
): Promise<{ ok: true; decision: DecisionRow; created: boolean } | Fail> {
  const { payload } = input;
  const findOpen = async () => {
    const { data, error } = await svc.from("decisions").select(COLS).eq("client_id", input.clientId).eq("ad_id", payload.ad_id).eq("kind", payload.kind).in("status", OPEN).limit(1);
    // Checked on the read: for a write to a missing table PostgREST answers 404 with an empty body, which says nothing.
    if (isNotMigrated(error)) return "missing" as const;
    return ((data ?? []) as Raw[])[0] ?? null;
  };
  const existing = await findOpen();
  if (existing === "missing") return fail(409, NEEDS_TABLE);
  if (existing) return { ok: true, decision: toRow(existing), created: false };

  const { data, error } = await svc.from("decisions").insert({
    tenant_id: input.tenantId, client_id: input.clientId, created_by: input.userId, created_at: input.now.toISOString(),
    kind: payload.kind, ad_id: payload.ad_id, ad_name: payload.ad_name, payload, payload_hash: input.hash,
    status: "pending", expires_at: new Date(input.now.getTime() + DECISION_TTL_MS).toISOString(),
    idempotency_key: `${payload.kind}:${payload.ad_id}:${input.hash.slice(0, 16)}`,
    policy_version: POLICY_VERSION, confidence: payload.confidence,
  }).select(COLS).single();
  if (isUniqueViolation(error)) {
    const again = await findOpen();   // lost a race with another request: return the winner
    if (again && again !== "missing") return { ok: true, decision: toRow(again), created: false };
    return fail(409, "This change was already proposed. Refresh the list.");
  }
  if ((error as { code?: string } | null)?.code === "23514") return fail(409, NEEDS_UPDATE);   // the check constraint does not know this kind yet
  if (error || !data) return fail(502, "Could not save the proposal. Try again in a moment.");
  return { ok: true, decision: toRow(data as Raw), created: true };
}

/** Lists decisions for a client (newest first, max 100). First marks pending/approved rows past expires_at as expired. */
export async function listDecisions(svc: Db, clientId: string, opts: { statuses?: DecisionStatus[]; now: Date }): Promise<DecisionRow[]> {
  await svc.from("decisions").update({ status: "expired" }).eq("client_id", clientId).in("status", ["pending", "approved"]).lte("expires_at", opts.now.toISOString());
  let q = svc.from("decisions").select(COLS).eq("client_id", clientId);
  if (opts.statuses && opts.statuses.length > 0) q = q.in("status", opts.statuses);
  const { data } = await q.order("created_at", { ascending: false }).limit(MAX_LIST);
  return ((data ?? []) as Raw[]).map(toRow);
}

/** Moves a row to expired if it is still open and not executing. Best effort: the guard trigger keeps final rows final. */
async function markExpired(svc: Db, clientId: string, id: string, from: DecisionStatus) {
  await svc.from("decisions").update({ status: "expired" }).eq("id", id).eq("client_id", clientId).eq("status", from);
}

const EXPIRED = "This proposal has expired. Create a new one from the current numbers.";

/** pending -> approved. Fails 404 unknown, 409 if not pending, 410 if expired, 409 if payload_hash (from the browser) differs from the stored hash or the stored payload no longer hashes to it. */
export async function approveDecision(
  svc: Db, input: { clientId: string; id: string; userId: string | null; payloadHash: string; now: Date },
): Promise<{ ok: true; decision: DecisionRow } | Fail> {
  const row = await loadOne(svc, input.clientId, input.id);
  if (!row) return fail(404, "Proposal not found.");
  if (row.status === "expired") return fail(410, EXPIRED);
  if (row.status !== "pending") return fail(409, `This proposal is already ${row.status}.`);
  if (Date.parse(row.expires_at) <= input.now.getTime()) {
    await markExpired(svc, input.clientId, input.id, "pending");
    return fail(410, EXPIRED);
  }
  if (hashPayload(row.payload as ProposalPayload) !== row.payload_hash) return fail(409, "This proposal does not match what was recorded, so it cannot be approved.");
  if (input.payloadHash !== row.payload_hash) return fail(409, "This proposal changed since you opened it. Refresh and review it again.");
  const { data, error } = await svc.from("decisions")
    .update({ status: "approved", approved_by: input.userId, approved_at: input.now.toISOString() })
    .eq("id", input.id).eq("client_id", input.clientId).eq("status", "pending").select(COLS);
  const rows = (data ?? []) as Raw[];
  if (error) return fail(502, "Could not record the approval. Try again in a moment.");
  if (rows.length !== 1) return fail(409, "This proposal was just changed by someone else. Refresh the list.");
  return { ok: true, decision: toRow(rows[0]) };
}

/** pending|approved -> rejected. 409 if already terminal/executing. */
export async function rejectDecision(
  svc: Db, input: { clientId: string; id: string; userId: string | null; reason: string | null; now: Date },
): Promise<{ ok: true; decision: DecisionRow } | Fail> {
  const row = await loadOne(svc, input.clientId, input.id);
  if (!row) return fail(404, "Proposal not found.");
  if (row.status !== "pending" && row.status !== "approved") return fail(409, `This proposal is already ${row.status}.`);
  const reason = input.reason?.trim().slice(0, 500) || null;
  const { data, error } = await svc.from("decisions")
    .update({ status: "rejected", rejected_by: input.userId, rejected_at: input.now.toISOString(), reject_reason: reason })
    .eq("id", input.id).eq("client_id", input.clientId).in("status", ["pending", "approved"]).select(COLS);
  const rows = (data ?? []) as Raw[];
  if (error) return fail(502, "Could not record the rejection. Try again in a moment.");
  if (rows.length !== 1) return fail(409, "This proposal was just changed by someone else. Refresh the list.");
  return { ok: true, decision: toRow(rows[0]) };
}

/** Writes the final status of an executing row. Tries twice; returns null if it could not be recorded. */
async function settle(svc: Db, clientId: string, id: string, patch: Record<string, unknown>): Promise<DecisionRow | null> {
  for (let i = 0; i < 2; i++) {
    const { data, error } = await svc.from("decisions").update(patch).eq("id", id).eq("client_id", clientId).eq("status", "executing").select(COLS);
    const rows = (data ?? []) as Raw[];
    if (!error && rows.length === 1) return toRow(rows[0]);
  }
  console.error("decisions: could not record final status");
  return null;
}

/**
 * approved -> executing -> executed|failed|blocked. Re-checks status, expiry and hash, claims the row atomically (only one caller can move approved->executing),
 * then calls applyAction({ad_id, action: kind}) which recomputes the verdict itself. 200 -> executed (result = response body);
 * 409 from applyAction (verdict changed, cooldown, in progress, writes off) -> blocked; anything else -> failed. Never leaves a row in executing without a result.
 */
export async function executeDecision(
  a: A, client: ClientRow, input: { id: string; now: Date },
): Promise<{ ok: true; decision: DecisionRow } | Fail> {
  const svc = createServiceClient();   // service role: only used after the owner check in the route
  const row = await loadOne(svc, client.id, input.id);
  if (!row) return fail(404, "Proposal not found.");
  if (row.status === "expired") return fail(410, EXPIRED);
  if (row.status === "executing") {
    return fail(409, needsMetaCheck(row as DecisionRow, input.now)
      ? "This change started but never reported back. Check Meta Ads Manager, then mark it as done or not done."
      : "This change is already running. Refresh in a minute.");
  }
  if (row.status === "executed") return fail(409, "This change was already applied.");
  if (row.status !== "approved") return fail(409, row.status === "pending" ? "Approve this proposal before running it." : `This proposal is ${row.status} and cannot be run.`);
  if (Date.parse(row.expires_at) <= input.now.getTime()) {
    await markExpired(svc, client.id, input.id, "approved");
    return fail(410, EXPIRED);
  }
  if (hashPayload(row.payload as ProposalPayload) !== row.payload_hash) {
    await svc.from("decisions").update({ status: "blocked", error: "The proposal no longer matches what was approved." })
      .eq("id", input.id).eq("client_id", client.id).eq("status", "approved");
    return fail(409, "This proposal no longer matches what was approved, so it was not run.");
  }

  const claimed = await svc.from("decisions").update({ status: "executing" })
    .eq("id", input.id).eq("client_id", client.id).eq("status", "approved").select("id");
  if (claimed.error || ((claimed.data ?? []) as Raw[]).length !== 1) return fail(409, "This proposal was just picked up by another request. Refresh the list.");

  const nowIso = input.now.toISOString();
  let patch: Record<string, unknown>;
  try {
    const r = await applyAction(a, client, { ad_id: row.ad_id, action: row.kind });
    const body = (r.body ?? {}) as Record<string, unknown>;
    const msg = typeof body.error === "string" ? body.error : MSG_FAILED;
    if (r.status === 200) patch = { status: "executed", executed_at: nowIso, result: body, error: null };
    else if (r.status === 409) patch = { status: "blocked", executed_at: nowIso, error: msg };
    else patch = { status: "failed", executed_at: nowIso, error: msg };
  } catch {
    patch = { status: "failed", executed_at: nowIso, error: MSG_FAILED };
  }
  const done = await settle(svc, client.id, input.id, patch);
  if (!done) return fail(500, MSG_NOT_RECORDED);
  return { ok: true, decision: done };
}

/**
 * The owner looked in Meta and says what happened to a change that got stuck: executing -> executed | failed. Nothing is sent
 * to Meta and nothing is tried again. Refused until the change has been running for STUCK_AFTER_MS.
 */
export async function resolveStuckDecision(
  svc: Db, input: { clientId: string; id: string; userId: string | null; outcome: "done" | "not_done"; now: Date },
): Promise<{ ok: true; decision: DecisionRow } | Fail> {
  const row = await loadOne(svc, input.clientId, input.id);
  if (!row) return fail(404, "Proposal not found.");
  if (row.status !== "executing") return fail(409, `This proposal is already ${row.status}.`);
  if (!needsMetaCheck(row as DecisionRow, input.now)) return fail(409, "This change is still running. Wait 15 minutes from its start before settling it by hand.");
  const done = input.outcome === "done";
  const { data, error } = await svc.from("decisions").update({
    status: done ? "executed" : "failed", executed_at: input.now.toISOString(), resolved_by: input.userId,
    result: done ? { note: "Marked as done by the owner after checking Meta." } : null,
    error: done ? null : "Marked as not done by the owner after checking Meta.",
  }).eq("id", input.id).eq("client_id", input.clientId).eq("status", "executing").select(COLS);
  if (isNotMigrated(error)) return fail(409, NEEDS_UPDATE);
  if (error) return fail(502, "Could not save this. Try again in a moment.");
  const rows = (data ?? []) as Raw[];
  if (rows.length !== 1) return fail(409, "This proposal was just changed by someone else. Refresh the list.");

  // The change log may hold the same open question. Settle it too, so cooldowns and Resume follow what really happened.
  const log = await svc.from("action_log").update({ status: done ? "ok" : "error", error: done ? null : "The owner checked Meta: this change did not happen." })
    .eq("client_id", input.clientId).eq("ad_id", row.ad_id).eq("action", row.kind).in("status", ["pending", "unknown"])
    .gte("created_at", row.executing_at ?? row.approved_at ?? row.created_at);
  if (log.error) console.error("action_log could not be settled");
  return { ok: true, decision: toRow(rows[0]) };
}
