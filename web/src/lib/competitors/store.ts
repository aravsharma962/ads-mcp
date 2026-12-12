import type { SupabaseClient } from "@supabase/supabase-js";
import type { Analysis, CompetitorRow, CompetitorView, Fact, ObservationRow, ObservationSource, ObservationView } from "./types";

export const MAX_COMPETITORS = 25;
export const ANALYSES_PER_DAY = 20;
const LIST_CAP = 2000;

type Db = SupabaseClient;
export type StoreResult<T> = { ok: true; value: T } | { ok: false; status: 409 | 500; error: string };
const fail500 = (): { ok: false; status: 500; error: string } => ({ ok: false, status: 500, error: "Could not save. Try again." });

export function observationView(r: ObservationRow): ObservationView {
  return {
    id: r.id, observed_at: r.observed_at, source: r.source, url: r.url, facts: r.facts ?? [], hypotheses: r.hypotheses ?? [],
    recommended_tests: r.recommended_tests ?? [], unknowns: r.unknowns ?? [], limitations: r.limitations ? r.limitations.split("\n") : [],
    ai_status: r.ai_status, raw_excerpt: r.raw_excerpt,
  };
}

/** Rows where deleted_at is set are filtered here, so the same code works on any client. */
export async function listCompetitors(db: Db, tenantId: string, clientId: string): Promise<CompetitorRow[]> {
  const { data } = await db.from("competitors").select("*").eq("tenant_id", tenantId).eq("client_id", clientId).order("created_at", { ascending: false }).limit(LIST_CAP);
  return ((data ?? []) as CompetitorRow[]).filter((r) => !r.deleted_at);
}

export async function getCompetitor(db: Db, tenantId: string, clientId: string, id: string): Promise<CompetitorRow | null> {
  const { data } = await db.from("competitors").select("*").eq("id", id).eq("tenant_id", tenantId).eq("client_id", clientId).maybeSingle();
  const row = data as CompetitorRow | null;
  return row && !row.deleted_at ? row : null;
}

export async function competitorViews(db: Db, tenantId: string, clientId: string): Promise<CompetitorView[]> {
  const rows = await listCompetitors(db, tenantId, clientId);
  const { data } = await db.from("competitor_observations").select("competitor_id, observed_at").eq("tenant_id", tenantId).eq("client_id", clientId).limit(LIST_CAP);
  const stats = new Map<string, { n: number; last: string | null }>();
  for (const o of (data ?? []) as { competitor_id: string; observed_at: string }[]) {
    const s = stats.get(o.competitor_id) ?? { n: 0, last: null };
    s.n++;
    if (!s.last || o.observed_at > s.last) s.last = o.observed_at;
    stats.set(o.competitor_id, s);
  }
  return rows.map((r) => ({ id: r.id, name: r.name, url: r.url, notes: r.notes, created_at: r.created_at, observation_count: stats.get(r.id)?.n ?? 0, last_observed_at: stats.get(r.id)?.last ?? null }));
}

export async function insertCompetitor(db: Db, who: { tenantId: string; clientId: string; userId: string | null }, input: { name: string; url: string; notes: string | null }): Promise<StoreResult<CompetitorRow>> {
  const { data, error } = await db.from("competitors").insert({
    tenant_id: who.tenantId, client_id: who.clientId, name: input.name, url: input.url, notes: input.notes, created_by: who.userId, created_at: new Date().toISOString(),
  }).select("*").single();
  if (error) return (error as { code?: string }).code === "23505" ? { ok: false, status: 409, error: "You already track this address." } : fail500();
  return { ok: true, value: data as CompetitorRow };
}

export async function softDeleteCompetitor(db: Db, tenantId: string, clientId: string, id: string): Promise<boolean> {
  const { error } = await db.from("competitors").update({ deleted_at: new Date().toISOString() }).eq("id", id).eq("tenant_id", tenantId).eq("client_id", clientId);
  return !error;
}

type NewObservation = {
  competitorId: string; source: ObservationSource; url: string | null; observed_at: string; facts: Fact[]; hypotheses: Analysis["hypotheses"];
  recommended_tests: Analysis["recommended_tests"]; unknowns: string[]; limitations: string[]; ai_status: ObservationRow["ai_status"]; raw_excerpt: string | null;
};

export async function insertObservation(db: Db, who: { tenantId: string; clientId: string; userId: string | null }, o: NewObservation): Promise<StoreResult<ObservationRow>> {
  const { data, error } = await db.from("competitor_observations").insert({
    tenant_id: who.tenantId, client_id: who.clientId, competitor_id: o.competitorId, observed_at: o.observed_at, source: o.source, url: o.url,
    facts: o.facts, hypotheses: o.hypotheses, recommended_tests: o.recommended_tests, unknowns: o.unknowns, limitations: o.limitations.join("\n"),
    ai_status: o.ai_status, raw_excerpt: o.raw_excerpt ? o.raw_excerpt.slice(0, 4000) : null, created_by: who.userId, created_at: new Date().toISOString(),
  }).select("*").single();
  if (error || !data) return fail500();
  return { ok: true, value: data as ObservationRow };
}

export async function listObservations(db: Db, tenantId: string, clientId: string, competitorId: string, limit = 20): Promise<ObservationRow[]> {
  const { data } = await db.from("competitor_observations").select("*").eq("tenant_id", tenantId).eq("client_id", clientId).eq("competitor_id", competitorId).order("observed_at", { ascending: false }).limit(limit);
  return (data ?? []) as ObservationRow[];
}

/** Page analyses saved since 00:00 UTC today for this client (the daily limit counts rows, so it holds across servers). */
export async function countAnalysesToday(db: Db, tenantId: string, clientId: string, now = new Date()): Promise<number> {
  const start = new Date(now); start.setUTCHours(0, 0, 0, 0);
  const { data } = await db.from("competitor_observations").select("id, source").eq("tenant_id", tenantId).eq("client_id", clientId).gte("created_at", start.toISOString()).limit(LIST_CAP);
  return ((data ?? []) as { source: string }[]).filter((r) => r.source === "landing_page").length;
}
