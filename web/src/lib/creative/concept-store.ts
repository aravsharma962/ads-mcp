import type { SupabaseClient } from "@supabase/supabase-js";
import { dbError, isMissing, type Result } from "./http";
import type { ConceptFields, ConceptRow, ConceptView, Language, LinkRow } from "./concept-types";
import type { PolicyFlag } from "./policy";

/** Writes use the service role passed in by the route after its role check. Every query filters by tenant and client. */
type Db = SupabaseClient;
type Who = { tenantId: string; clientId: string; userId: string | null };
const MAX = 300;

export const conceptView = (r: ConceptRow): ConceptView => ({
  id: r.id, set_id: r.set_id, source: r.source, language: r.language, angle: r.angle, audience: r.audience, hook: r.hook, primary_text: r.primary_text,
  headline: r.headline, cta: r.cta, image_idea: r.image_idea, reel_script: r.reel_script, policy_flags: r.policy_flags ?? [], created_at: r.created_at,
});

/** null = the table does not exist yet. */
export async function listConcepts(db: Db, tenantId: string, clientId: string): Promise<Result<ConceptRow[] | null>> {
  const { data, error } = await db.from("creative_concepts").select("*").eq("tenant_id", tenantId).eq("client_id", clientId).order("created_at", { ascending: false }).limit(MAX);
  if (error) return isMissing(error) ? { ok: true, value: null } : dbError(error);
  return { ok: true, value: ((data ?? []) as ConceptRow[]).filter((r) => !r.archived_at) };
}

export async function getConcept(db: Db, tenantId: string, clientId: string, id: string): Promise<Result<ConceptRow | null>> {
  const { data, error } = await db.from("creative_concepts").select("*").eq("id", id).eq("tenant_id", tenantId).eq("client_id", clientId).maybeSingle();
  if (error) return dbError(error);
  const row = data as ConceptRow | null;
  return { ok: true, value: row && !row.archived_at ? row : null };
}

export async function insertConcepts(svc: Db, who: Who, source: "ai" | "manual", language: Language, items: (ConceptFields & { policy_flags: PolicyFlag[] })[]): Promise<Result<ConceptRow[]>> {
  const set_id = crypto.randomUUID(), now = new Date().toISOString();
  const { data, error } = await svc.from("creative_concepts").insert(items.map((c) => ({
    ...c, tenant_id: who.tenantId, client_id: who.clientId, set_id, source, language, created_by: who.userId, created_at: now, archived_at: null,
  }))).select("*");
  if (error || !data) return dbError(error);
  return { ok: true, value: data as ConceptRow[] };
}

export async function archiveConcept(svc: Db, tenantId: string, clientId: string, id: string): Promise<Result<true>> {
  const { error } = await svc.from("creative_concepts").update({ archived_at: new Date().toISOString() }).eq("id", id).eq("tenant_id", tenantId).eq("client_id", clientId);
  return error ? dbError(error) : { ok: true, value: true };
}

export async function listLinks(db: Db, tenantId: string, clientId: string): Promise<Result<LinkRow[] | null>> {
  const { data, error } = await db.from("creative_concept_ads").select("ad_id, concept_id").eq("tenant_id", tenantId).eq("client_id", clientId).limit(1000);
  if (error) return isMissing(error) ? { ok: true, value: null } : dbError(error);
  return { ok: true, value: ((data ?? []) as LinkRow[]).map((l) => ({ ad_id: l.ad_id, concept_id: l.concept_id })) };
}

/** Links an ad to a concept (moving it if it had another one), or removes the link when conceptId is null. */
export async function setLink(svc: Db, who: Who, adId: string, conceptId: string | null): Promise<Result<true>> {
  const { error } = conceptId
    ? await svc.from("creative_concept_ads").upsert({ tenant_id: who.tenantId, client_id: who.clientId, ad_id: adId, concept_id: conceptId, created_by: who.userId }, { onConflict: "client_id,ad_id" })
    : await svc.from("creative_concept_ads").delete().eq("tenant_id", who.tenantId).eq("client_id", who.clientId).eq("ad_id", adId);
  return error ? dbError(error) : { ok: true, value: true };
}
