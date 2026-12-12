import type { SupabaseClient } from "@supabase/supabase-js";
import type { ProfileHistoryItem, ProfileInput, ProfileRow } from "./types";

const COLS = "id, tenant_id, client_id, version, objective, kpi_target, currency, monthly_budget, margin_pct, capacity_per_month, offers, exclusions, tone, assets_notes, attribution_notes, approval_owner, created_by, created_at";
const MAX_ATTEMPTS = 3;

/** Latest version of one client's profile. Filters on tenant AND client, so a wrong pairing returns null. */
export async function getLatestProfile(db: SupabaseClient, tenantId: string, clientId: string): Promise<ProfileRow | null> {
  const { data } = await db.from("business_profiles").select(COLS)
    .eq("tenant_id", tenantId).eq("client_id", clientId).order("version", { ascending: false }).limit(1).maybeSingle();
  return (data as ProfileRow | null) ?? null;
}

export async function getProfileHistory(db: SupabaseClient, tenantId: string, clientId: string, limit = 50): Promise<ProfileHistoryItem[]> {
  const { data } = await db.from("business_profiles").select("version, created_at, created_by, objective")
    .eq("tenant_id", tenantId).eq("client_id", clientId).order("version", { ascending: false }).limit(limit);
  return ((data ?? []) as ProfileHistoryItem[]).map((r) => ({ version: r.version, created_at: r.created_at, created_by: r.created_by, objective: r.objective }));
}

const canon = (v: unknown): string => JSON.stringify(v, (_k, x) => (x && typeof x === "object" && !Array.isArray(x) ? Object.fromEntries(Object.entries(x).sort(([a], [b]) => (a < b ? -1 : 1))) : x));
const num = (v: unknown) => (v === null || v === undefined ? null : Number(v));

/** The part of a profile a person edits, in one comparable shape. */
function content(r: Pick<ProfileRow, "objective" | "kpi_target" | "currency" | "monthly_budget" | "margin_pct" | "capacity_per_month" | "offers" | "exclusions" | "tone" | "assets_notes" | "attribution_notes" | "approval_owner">) {
  return canon({
    objective: r.objective, kpi_target: r.kpi_target ?? {}, currency: r.currency, monthly_budget: num(r.monthly_budget), margin_pct: num(r.margin_pct),
    capacity_per_month: num(r.capacity_per_month), offers: r.offers ?? [], exclusions: r.exclusions ?? null, tone: r.tone ?? null,
    assets_notes: r.assets_notes ?? null, attribution_notes: r.attribution_notes ?? null, approval_owner: r.approval_owner ?? null,
  });
}

export type SaveResult = { ok: true; created: boolean; profile: ProfileRow } | { ok: false; error: string };

/**
 * Appends a new version. Service-role client only; the caller has already checked the role and the client.
 * Saving identical content again is a no-op (double clicks do not create versions). Old versions never change.
 */
export async function saveProfile(
  svc: SupabaseClient,
  a: { tenantId: string; clientId: string; userId: string; defaultCurrency: string; input: ProfileInput },
): Promise<SaveResult> {
  const next = { ...a.input, currency: a.input.currency ?? a.defaultCurrency };
  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
    const latest = await getLatestProfile(svc, a.tenantId, a.clientId);
    if (latest && content(latest) === content({ ...next, approval_owner: next.approval_owner })) return { ok: true, created: false, profile: latest };
    const row = { ...next, tenant_id: a.tenantId, client_id: a.clientId, version: (latest?.version ?? 0) + 1, created_by: a.userId };
    const { data, error } = await svc.from("business_profiles").insert(row).select(COLS).single();
    if (!error && data) return { ok: true, created: true, profile: data as ProfileRow };
    if (error?.code !== "23505") return { ok: false, error: "Could not save the profile. Try again." };
  }
  return { ok: false, error: "Another change was saved at the same time. Reload the page and try again." };
}
